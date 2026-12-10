/**
 * Сервіс парсингу — оркеструє завантаження сторінок, витягування даних і пагінацію.
 *
 * Підтримує два режими роботи:
 *   1. Один URL  — через поля task.url + task.options.method/body
 *   2. Кілька URL — через масив task.requests[], де кожен запит має власний
 *      URL, HTTP-метод, тіло та опціонально свої селектори.
 *
 * Загальна логіка виконання:
 *   - Для кожного запиту зі списку запускається цикл пагінації
 *   - Кожна сторінка обробляється з автоматичними повторами при помилці
 *   - При невдачі ротується проксі (якщо увімкнено)
 *   - Між сторінками та між запитами витримується налаштована затримка
 *   - Усі зібрані записи зберігаються в БД одним пакетом
 */
const crypto = require("crypto");
const axios = require("axios");
const { resolveJsonPath, pathToKey, applyJsonFormat } = require('../../utils/json-utils');

const cancelledTasks = new Set(); // taskId → зупинити між сторінками
const activeRuns = new Set(); // taskId задач, що виконуються зараз у цьому процесі
const PAGE_LOG_MAX = 50;

// Lazy-load to avoid circular dependency
const getSubTaskService = () => require("../subtask/subtask.service");
const parseEvents = require("../../utils/parse-events");

// Emit a typed event to all SSE clients watching this task
const emit = (taskId, event) => parseEvents.emit(String(taskId), event);
const { buildOrderRows } = require("./order-details");
const { scanSequential, scanParallel, scanList } = require("./order-scan");

/**
 * Відслідковування змін моніторованих полів
 * @param {Object} task - Task doc з конфігом моніторування
 * @param {Object} newResult - Новий результат парсингу
 * @param {Object} oldResult - Попередній результат (якщо існує)
 * @returns {Array} Масив змін полів
 */
const trackFieldChanges = (task, newData, oldData) => {
  if (!oldData || !newData) return [];

  const fieldsMap = task.selectors?.fields || {};
  // Mongoose stores Map fields as Map instances; Object.keys(Map) always returns []
  const fieldNames = fieldsMap instanceof Map
    ? [...fieldsMap.keys()]
    : Object.keys(fieldsMap);
  if (!fieldNames.length) return [];

  const getField = (name) => fieldsMap instanceof Map ? fieldsMap.get(name) : fieldsMap[name];
  const monitoredFields = fieldNames.filter((name) => getField(name)?.monitor === true);
  const trackedFields = monitoredFields.length ? monitoredFields : fieldNames;

  const normalizeVal = (v) => {
    if (v == null) return v;
    if (typeof v === "string") return v.replace(/\s+/g, " ").trim();
    return v;
  };

  const now = new Date();
  const changes = [];

  for (const fieldName of trackedFields) {
    const newValue = normalizeVal(newData[fieldName]);
    const oldValue = normalizeVal(oldData[fieldName]);

    // Пропускаємо поля, яких немає в жодному з результатів
    if (newValue === undefined && oldValue === undefined) continue;

    if (JSON.stringify(newValue) !== JSON.stringify(oldValue)) {
      changes.push({ fieldName, oldValue, newValue, changedAt: now });
    }
  }

  return changes;
};

// Return a lean preview of a data object (first N key-value pairs, values truncated)
const subst = (tpl, item) =>
  tpl.replace(/\{\{([^}]+)\}\}/g, (_, k) => String(item[k.trim()] ?? ''));

/**
 * Фільтри частини значення у шаблоні: {{Поле|фільтр:арг|фільтр:арг}}
 *   after:X  — частина після першого входження X  ("01.00188222" |after:. → "00188222")
 *   chars:N  — перші N символів                  ("00188222"    |chars:5 → "00188")
 *   words:N  — перші N слів                      ("Підшипник 6203 SKF" |words:2 → "Підшипник 6203")
 */
const applyTplFilters = (value, filters) => {
  let v = String(value ?? '').replace(/\s+/g, ' ').trim();
  for (const f of filters) {
    const i = f.indexOf(':');
    const name = (i === -1 ? f : f.slice(0, i)).trim();
    const arg = i === -1 ? '' : f.slice(i + 1);
    if (name === 'after') { const p = v.indexOf(arg); if (arg && p !== -1) v = v.slice(p + arg.length); }
    else if (name === 'chars') { const n = parseInt(arg, 10); if (n > 0) v = v.slice(0, n); }
    else if (name === 'words') { const n = parseInt(arg, 10); if (n > 0) v = v.split(' ').slice(0, n).join(' '); }
  }
  return v.trim();
};
const tplVar = (expr, item) => {
  const [name, ...filters] = expr.split('|');
  return applyTplFilters(item[name.trim()], filters);
};
const tplVarNames = (tpl) => [...tpl.matchAll(/\{\{([^}]+)\}\}/g)].map(m => m[1].split('|')[0].trim());

// Підстановка для URL: значення (з фільтрами) кодуються — пробіли, &, #, * у назвах товарів
const substEncoded = (tpl, item) =>
  tpl.replace(/\{\{([^}]+)\}\}/g, (_, expr) => encodeURIComponent(tplVar(expr, item)));

// Час перевірки для valuePath "@now" (за Києвом, "2026-11-24 12:10:04")
const nowKyiv = () => new Date().toLocaleString('sv-SE', { timeZone: 'Europe/Kyiv' });

const normalizeMatch = (v) => (v == null ? '' : String(v).replace(/\s+/g, ' ').trim());

/**
 * Розбирає jsonFields follow-поля у режимі «вибір запису за збігом».
 * Шлях має вигляд `[поле_JSON={{поле запису}}].шлях.до.значення`, наприклад
 *   `[product_link={{Посилання на товар}}].quantity`
 * → шукаємо в JSON-масиві запис, у якого product_link дорівнює rec["Посилання на товар"],
 *   і беремо з нього quantity. Порожній `key` — значення пишеться в саме поле (fieldName),
 *   непорожній — у колонку `${fieldName}_${key}`.
 * Повертає масив правил або null, якщо хоч один шлях не такого формату.
 */
const MATCH_PATH_RE = /^\[([^=\]]+)=(.+?)\]\.?(.+)$/;
const parseMatchFields = (jsonFields) => {
  if (!Array.isArray(jsonFields) || !jsonFields.length) return null;
  const rules = [];
  for (const jf of jsonFields) {
    const m = MATCH_PATH_RE.exec(String(jf?.path || '').trim());
    if (!m) return null;
    rules.push({
      matchPath: m[1].trim(),
      valueTpl: m[2].trim(),
      valuePath: m[3].trim(),
      target: (fieldName) => (jf.key ? `${fieldName}_${jf.key}` : fieldName),
    });
  }
  return rules;
};

// Оцінює одне правило над значенням поля
const _testOperator = (strVal, op, ruleVal) => {
  switch (op) {
    case 'contains':     return strVal.includes(ruleVal);
    case 'not_contains': return !strVal.includes(ruleVal);
    case 'equals':       return strVal === ruleVal;
    case 'not_equals':   return strVal !== ruleVal;
    case 'starts_with':  return strVal.startsWith(ruleVal);
    case 'ends_with':    return strVal.endsWith(ruleVal);
    case 'regex':        try { return new RegExp(ruleVal, 'i').test(strVal); } catch { return false; }
    case 'empty':        return strVal.trim() === '';
    case 'not_empty':    return strVal.trim() !== '';
    case 'gt':           return parseFloat(strVal.replace(/[^\d.-]/g, '')) > parseFloat(ruleVal);
    case 'lt':           return parseFloat(strVal.replace(/[^\d.-]/g, '')) < parseFloat(ruleVal);
    default:             return false;
  }
};

// Застосовує правила до запису. Повертає null якщо запис треба пропустити.
// Копія об'єкту створюється лише коли реально спрацьовує set_field.
const _applyRules = (record, rules) => {
  if (!rules?.length) return record;
  let result = null; // lazy — копіюємо тільки при першій зміні
  for (const rule of rules) {
    if (!rule.field || !rule.operator) continue;
    const src    = result ?? record;
    const strVal = src[rule.field] == null ? '' : String(src[rule.field]);
    if (!_testOperator(strVal, rule.operator, rule.value || '')) continue;
    if (rule.action === 'skip') return null;
    if (rule.action === 'set_field' && rule.targetField) {
      if (!result) result = { ...record };
      result[rule.targetField] = rule.targetValue ?? '';
    }
  }
  return result ?? record;
};


const dataPreview = (obj, n = 4) => {
  if (!obj || typeof obj !== "object") return {};
  return Object.fromEntries(
    Object.entries(obj)
      .slice(0, n)
      .map(([k, v]) => [k, typeof v === "string" ? v.slice(0, 80) : v]),
  );
};

const normalizeHeaders = (rawHeaders) => {
  if (!rawHeaders) return {};
  if (rawHeaders instanceof Map) return Object.fromEntries(rawHeaders);
  if (typeof rawHeaders === "object") return rawHeaders;
  return {};
};

const sendNotification = async (task, runId, items, source = "parser") => {
  if (!task.notification?.enabled || !task.notification?.url || !items?.length)
    return;

  const payload = {
    taskId: String(task._id),
    runId,
    source,
    event: "new_content",
    timestamp: new Date().toISOString(),
    items: items.map((r) => ({
      url: r.url,
      detailUrl: r.detailUrl ?? null,
      page: r.page,
      seq: r.seq,
      data: r.data,
      fieldChanges: r.fieldChanges ?? [],
      status: r.status,
    })),
  };

  const method = String(task.notification.method ?? "POST").toLowerCase();
  const config = {
    method,
    url: task.notification.url,
    headers: {
      "Content-Type": "application/json",
      ...normalizeHeaders(task.notification.headers),
    },
    timeout: 15000,
  };

  if (method === "get") {
    config.params = payload;
  } else {
    config.data = payload;
  }

  try {
    await axios(config);
    logger.info("Notification sent", {
      taskId: task._id,
      url: task.notification.url,
      itemCount: items.length,
      source,
    });
  } catch (err) {
    logger.warn("Notification failed", {
      taskId: task._id,
      url: task.notification.url,
      error: err.message,
    });
  }
};

// Sleep що перевіряє скасування кожні 200ms
const cancellableSleep = async (taskId, min, max) => {
  const ms = Math.floor(Math.random() * (max - min + 1)) + min;
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (cancelledTasks.has(String(taskId))) return;
    await new Promise((r) =>
      setTimeout(r, Math.min(200, deadline - Date.now())),
    );
  }
};
/**
 * «Пульс» довгого прогону: поки він іде, раз на хвилину оновлює stats.lastActivity.
 * Обхід замовлень робить запит раз на кілька хвилин (пауза до 10 хв, очікування ліміту
 * сайту — ще довше), і без пульсу watchdog через 30 хв вважав задачу завислою та
 * скидав статус у «очікує», хоча обхід тривав. Повертає функцію зупинки.
 */
const startActivityHeartbeat = (taskId, everyMs = 60_000) => {
  const timer = setInterval(() => {
    taskRepo.update(taskId, { "stats.lastActivity": new Date() }).catch(() => {});
  }, everyMs);
  timer.unref?.();
  return () => clearInterval(timer);
};
/**
 * Стан паралельних потоків для монітора: подія lanes:state з повним знімком (≤ раз на 0,5 с).
 * Паузи передаються як «лишилось мс» на момент відправки — годинник браузера може не збігатися з серверним.
 */
const createLaneTracker = (taskId, runId, laneProxies) => {
  const lanes = laneProxies.map((p, i) => ({
    lane: i, proxy: `${p.host}:${p.port}`, state: "wait", id: null, probes: 0, found: 0, until: null, error: null,
  }));
  let accepted = null;
  let lastSent = 0;
  let timer = null;
  const send = () => {
    lastSent = Date.now();
    emit(taskId, {
      type: "lanes:state",
      runId,
      accepted,
      lanes: lanes.map(({ until, ...l }) => ({ ...l, leftMs: until ? Math.max(0, until - lastSent) : null })),
    });
  };
  const push = () => {
    if (Date.now() - lastSent >= 500) return send();
    if (!timer) timer = setTimeout(() => { timer = null; send(); }, 500);
  };
  return {
    set(i, patch) {
      Object.assign(lanes[i], patch);
      if (patch.ms != null) { lanes[i].until = Date.now() + patch.ms; delete lanes[i].ms; }
      else if (patch.state) lanes[i].until = null;
      push();
    },
    bump(i, found) { lanes[i].probes++; if (found) lanes[i].found++; push(); },
    accept(id) { accepted = id; push(); },
    finish() {
      clearTimeout(timer);
      timer = null;
      for (const l of lanes) if (l.state !== "dead") Object.assign(l, { state: "done", until: null });
      send();
    },
  };
};

const staticEngine = require("./engines/static.engine");
const dynamicEngine = require("./engines/dynamic.engine");
const { extractAll, extractRecord, getNextPageUrl } = require("./selector.service");
const { isPreRequestActive, runPreRequest, applyPreVars, mergeCookieStrings } = require("./pre-request");
const orderCounter = require("./order-counter.service");
const proxyManager = require("../proxy/proxy.manager");
const resultRepo = require("../../db/repositories/result.repository");
const taskRepo = require("../../db/repositories/task.repository");
const Run = require("../../db/models/run.model");
const { sleep, formatDuration, chunk, resolveUrl } = require("../../utils/helpers");
const logger = require("../../utils/logger");

class ParserService {
  /**
   * Запускає повний цикл парсингу для заданої задачі.
   *
   * @param {object} task                    - Документ задачі з Mongoose (plain object)
   * @param {string} task._id                - Ідентифікатор задачі
   * @param {string} task.name               - Назва задачі
   * @param {string} [task.url]              - Єдиний URL (якщо requests[] порожній)
   * @param {string} task.engine             - Рушій: 'static' | 'dynamic'
   * @param {Array}  [task.requests]         - Список запитів із власними URL/методами
   * @param {object} [task.selectors]        - Загальні селектори (резервні)
   * @param {object} [task.pagination]       - Налаштування пагінації
   * @param {object} [task.options]          - Загальні HTTP-параметри
   * @param {object} [task.proxy]            - Налаштування проксі
   * @param {object} [task.stats]            - Поточна статистика (для накопичення)
   * @returns {Promise<{ runId: string, totalRecords: number, duration: number, pages: number }>}
   */
  /**
   * Запуск задачі. Одна й та сама задача не виконується двічі паралельно: напр. BullMQ
   * повторює «завислий» після рестарту worker-а job, поки користувач уже запустив новий —
   * два прогони дублювали б записи (а в режимі обходу ще й гналися б за lastOrderId).
   */
  async run(task) {
    const key = String(task._id);
    if (activeRuns.has(key)) {
      logger.warn("Задача вже виконується — повторний запуск пропущено", { taskId: task._id, taskName: task.name });
      return { runId: null, skipped: true, totalRecords: 0, duration: 0, pages: 0 };
    }
    activeRuns.add(key);
    // Задачі замовлень ідуть годинами з паузами між запитами — тримаємо «пульс»,
    // щоб watchdog не скинув статус. Для звичайних задач він і далі ловить зависання.
    const orderMode = !!(task.options?.orderCount?.enabled && task.options?.orderCount?.url);
    const stopHeartbeat = orderMode ? startActivityHeartbeat(task._id) : () => {};
    try {
      return await this._run(task);
    } finally {
      stopHeartbeat();
      activeRuns.delete(key);
    }
  }

  async _run(task) {
    const runId = crypto.randomUUID();
    const startTime = Date.now();
    let totalRecords = 0;
    let pagesVisited = 0;
    let lastActivityAt = Date.now();
    let runCancelled = false; // скасування вже помічене в цьому запуску
    const pageLog = []; // лог кожної сторінки
    // Кеш і лічильники follow-полів у режимі «вибір за збігом» (спільні для всіх сторінок прогону)
    const matchCache = new Map();
    const matchStats = { requests: 0, cacheHits: 0, notFound: 0 };
    // Колонки з датою перевірки (правила `[…].@now`) — оновлюються і в незмінених записах
    const nowKeys = [];
    {
      const fm = task.selectors?.fields;
      const entries = fm instanceof Map ? [...fm.entries()] : Object.entries(fm || {});
      for (const [fieldName, cfg] of entries) {
        for (const r of parseMatchFields(cfg?.jsonFields) || []) {
          if (r.valuePath === '@now') nowKeys.push(r.target(fieldName));
        }
      }
    }

    logger.info("Запуск парсингу", {
      taskId: task._id,
      taskName: task.name,
      runId,
    });

    await Run.create({
      taskId: task._id,
      runId,
      status: "running",
      startedAt: new Date(),
    });
    await taskRepo.updateStatus(task._id, "running", {
      "schedule.lastRun": new Date(),
      "stats.lastActivity": new Date(),
    });
    emit(task._id, {
      type: "run:start",
      runId,
      taskName: task.name,
      maxPages: task.pagination?.maxPages ?? 10,
      paginationEnabled: task.pagination?.enabled ?? false,
    });

    // Inject site-auth cookies if configured
    if (task.siteAuth) {
      try {
        const siteAuthService = require('../site-auth/site-auth.service');
        const authCookies = await siteAuthService.getCookies(task.siteAuth);
        if (authCookies) {
          const existing = task.options?.cookies;
          task = {
            ...task,
            options: {
              ...task.options,
              cookies: existing ? `${authCookies}; ${existing}` : authCookies,
            },
          };
          logger.debug('Injected site-auth cookies', { taskId: task._id, authId: task.siteAuth });
        }
      } catch (err) {
        logger.warn('Failed to load site-auth cookies', { taskId: task._id, error: err.message });
      }
    }

    try {
      // Визначаємо проксі для першого запиту
      let proxy = null;
      if (task.proxy?.enabled) {
        if (!task.proxy.rotate) {
          proxy = task.proxy.proxyId ? await proxyManager.getById(task.proxy.proxyId) : null;
          if (!proxy) {
            // Закріплений проксі видалено — беремо з пулу, а не йдемо мовчки з IP сервера (його блокують).
            logger.warn("Закріплений проксі не знайдено — беру з пулу", { taskId: task._id, proxyId: task.proxy.proxyId });
            proxy = await proxyManager.getNextProxy(task.proxy.pool || "all");
          }
        } else {
          proxy = await proxyManager.getNextProxy(task.proxy.pool || "all");
        }
        if (!proxy) {
          throw new Error("Проксі увімкнено, але немає жодного активного (закріплений видалено або пул порожній) — додайте проксі або оберіть інший");
        }
      }

      const engine = task.engine === "dynamic" ? dynamicEngine : staticEngine;
      const pagination = task.pagination ?? {};
      const maxPages = pagination.maxPages ?? 10;
      const delay = task.options?.delay ?? 1000;
      const retries = task.options?.retries ?? 3;

      // Попередній запит (сесія / CSRF): cookies сесії → до cookies задачі, змінні → {{pre.назва}}.
      // Виконується до поділу на звичайні/шаблонні запити, щоб {{pre.*}} не вважались шаблоном полів.
      let preVars = null;
      let preCookies = null;
      // Cookies задачі до попереднього запиту — основа для окремих сесій кожного проксі
      const baseCookies = task.options?.cookies ?? null;
      if (isPreRequestActive(task.options?.preRequest)) {
        const preCfg = task.options.preRequest;
        emit(task._id, { type: "page:start", runId, url: preCfg.url, method: "GET", page: 0 });
        const orderModeEarly = !!(task.options?.orderCount?.enabled && task.options?.orderCount?.url);
        let pre;
        try {
          pre = await runPreRequest(
            preCfg,
            staticEngine,
            this._buildFetchOptions(task, { method: "GET", headers: {}, body: null }, proxy),
          );
        } catch (err) {
          // Режим замовлень: сесію для кожного проксі бере сам probe — блок першого
          // проксі (403) не валить прогін, наступні запити підуть через інші проксі
          if (!(orderModeEarly && task.proxy?.rotate && /HTTP 4\d\d/.test(String(err?.message)))) throw err;
          logger.warn("Попередній запит не вдався — сесію візьмемо через інший проксі", {
            taskId: task._id, proxy: proxy ? `${proxy.host}:${proxy.port}` : null, error: err.message,
          });
          pre = { status: 0, vars: null, cookies: baseCookies };
        }
        emit(task._id, { type: "page:fetch", runId, url: preCfg.url, page: 0, status: pre.status });
        logger.info("Попередній запит виконано", {
          taskId: task._id,
          url: preCfg.url,
          vars: Object.keys(pre.vars || {}),
        });
        preVars = pre.vars;
        preCookies = pre.cookies;
        task = { ...task, options: { ...task.options, cookies: pre.cookies } };
      }

      // Проксі на запит: fixed — той самий; rotate — наступний із пулу щоразу.
      const nextProxy = async () => {
        if (!task.proxy?.enabled) return null;
        if (task.proxy.rotate) return proxyManager.getNextProxy(task.proxy.pool || "all");
        return proxy;
      };

      // Режим «підрахунок замовлень за день» — повністю окремий від звичайного парсингу:
      // замість списку запитів виконує бінарний пошук меж дня (див. order-counter.service).
      const orderCfg = task.options?.orderCount;
      const orderCountEnabled = !!(orderCfg && orderCfg.enabled && orderCfg.url);

      // Нормалізуємо список запитів (один або кілька URL). У режимі підрахунку — порожньо.
      const requestList = orderCountEnabled
        ? []
        : this._buildRequestList(task).map((r) =>
            preVars
              ? applyPreVars(
                  { ...r, cookies: r.cookies ? mergeCookieStrings(r.cookies, preCookies) : r.cookies },
                  preVars,
                )
              : r,
          );

      // Розділяємо звичайні запити та шаблонні (містять {{field}} у URL або тілі)
      // Без прапора g — інакше .test() зрушує lastIndex і ламає повторні виклики
      const isTemplate = (r) =>
        /\{\{[^}]+\}\}/.test(r.url) ||
        !!(r.body?.data && /\{\{[^}]+\}\}/.test(String(r.body.data)));
      const baseRequests = requestList.filter((r) => !isTemplate(r));
      const templateRequests = requestList.filter(isTemplate);

      // Налаштування рекурсивного обходу
      const crawlEnabled = task.options?.crawl?.enabled || false;
      const crawlSel = task.options?.crawl?.selector || "a[href]";
      const crawlUrlTemplate = task.options?.crawl?.urlTemplate || null;
      const crawlJsonPath = task.options?.crawl?.jsonPath || null;
      logger.info("[CRAWL CONFIG]", {
        crawlEnabled,
        crawlUrlTemplate,
        crawlJsonPath,
        crawlSel,
        sameOrigin: task.options?.crawl?.sameOrigin,
      });
      const crawlMaxDepth = task.options?.crawl?.maxDepth ?? 3;
      const crawlSameOrigin = task.options?.crawl?.sameOrigin !== false;
      const crawlMaxRequests = task.options?.crawl?.maxRequests ?? 0; // 0 = без ліміту
      // Hard cap on the crawlVisited Set to prevent unbounded memory growth on large sites.
      const crawlMaxVisited = parseInt(process.env.CRAWL_MAX_VISITED) || 50_000;
      let crawlDone = 0; // окремий лічильник crawl-запитів

      // Pre-compute task-level selectors — shared across all requests and pages
      const taskFieldsMap = this._resolveFields(task.selectors?.fields);
      const taskDetailFieldsMap = this._resolveFields(task.selectors?.detailFields);

      // ── Цикл по звичайних запитах ────────────────────────────────────────
      const REQUEST_CONCURRENCY = parseInt(process.env.REQUEST_CONCURRENCY) || 3;
      const runBaseRequest = async (req) => {
        // Проксі на кожен запит, якщо увімкнено proxy.perRequest (інакше — спільний на весь прогін)
        let reqProxy = task.proxy?.perRequest ? await nextProxy() : proxy;
        const fetchOptions = this._buildFetchOptions(task, req, reqProxy);

        // Вибираємо селектори: власні для запиту або загальні задачі
        const itemSelector = req.selectors?.item || task.selectors?.item;
        const fields = req.selectors?.fields
          ? this._resolveFields(req.selectors.fields)
          : taskFieldsMap;

        // Стан рекурсивного обходу для цього запиту
        const crawlVisited = new Set([req.url]);
        const crawlQueue = []; // { url, depth }
        let crawlBaseOrigin = null;
        if (crawlEnabled) {
          try {
            crawlBaseOrigin = new URL(req.url).origin;
          } catch {}
        }

        let currentPage = pagination.startPage ?? 1;
        // For url-pattern, always derive the starting URL from the pattern using startPage
        // so the page counter and URL stay in sync. Using req.url directly can cause
        // duplicate pages if the task URL contains a different page number than startPage.
        let currentUrl = req.url;
        if (pagination.enabled && pagination.type === "url-pattern") {
          const pat = pagination.urlPattern || pagination.selector;
          if (pat?.includes("{page}"))
            currentUrl = pat.replace("{page}", currentPage);
        }

        // ── Цикл пагінації для поточного запиту ──────────────────────────
        while (currentUrl && pagesVisited < maxPages) {
          // Перевіряємо скасування на початку кожної ітерації
          if (runCancelled || cancelledTasks.has(String(task._id))) {
            cancelledTasks.delete(String(task._id));
            // Прапорець запуску — щоб інші потоки списку запитів теж зупинились (глобальний уже видалено)
            runCancelled = true;
            logger.info("Парсинг зупинено вручну", { taskId: task._id });
            currentUrl = null;
            break;
          }

          let pageRecords = [];
          let detailUrls = []; // parallel to pageRecords — detail URL per item (null if none)
          let lastError = null;
          const pageStart = Date.now();

          emit(task._id, {
            type: "page:start",
            runId,
            url: currentUrl,
            method: req.method,
            page: currentPage,
          });

          // ── Цикл повторних спроб ────────────────────────────────────────
          for (let attempt = 1; attempt <= retries; attempt++) {
            try {
              let fetchResult;
              try {
                fetchResult = await engine.fetchPage(currentUrl, fetchOptions);
              } catch (fetchErr) {
                // Позначаємо, що це саме помилка запиту (мережа/проксі),
                // щоб нижче не карати проксі за помилки в селекторах/парсингу.
                fetchErr.isFetchError = true;
                throw fetchErr;
              }
              let { $, status, rawJsonItems } = fetchResult;
              emit(task._id, {
                type: "page:fetch",
                runId,
                url: currentUrl,
                page: currentPage,
                status,
              });

              if (status === 404) {
                logger.warn("Сторінку не знайдено, пагінація зупинена", {
                  url: currentUrl,
                  status,
                });
                if (pageLog.length < PAGE_LOG_MAX) pageLog.push({
                  url: currentUrl,
                  page: currentPage,
                  method: req.method,
                  records: 0,
                  durationMs: Date.now() - pageStart,
                  status: "skipped",
                  error: "HTTP 404",
                });
                currentUrl = null;
                break;
              }

              // Прямий JSON-режим: немає itemSelector, але є rawJsonItems з engine
              if (rawJsonItems && !itemSelector) {
                pageRecords = this._extractJsonRecords(rawJsonItems, fields);
              } else {
                pageRecords = extractAll($, itemSelector, fields, currentUrl);
              }
              detailUrls = new Array(pageRecords.length).fill(null); // reset each attempt

              // ── Crawl: збираємо посилання для рекурсивного обходу ──────
              if (
                crawlEnabled &&
                !crawlUrlTemplate &&
                (crawlMaxDepth === 0 || 0 < crawlMaxDepth)
              ) {
                $(crawlSel).each((_, el) => {
                  if (crawlVisited.size >= crawlMaxVisited) return false; // jQuery .each exit
                  const href = $(el).attr("href");
                  if (!href) return;
                  try {
                    const abs = resolveUrl(href, currentUrl);
                    if (!abs || crawlVisited.has(abs)) return;
                    if (
                      crawlSameOrigin &&
                      crawlBaseOrigin &&
                      new URL(abs).origin !== crawlBaseOrigin
                    )
                      return;
                    crawlVisited.add(abs);
                    crawlQueue.push({ url: abs, depth: 1 });
                  } catch {}
                });
                if (crawlVisited.size >= crawlMaxVisited) {
                  logger.warn('crawlVisited limit reached, stopping link collection', { taskId: task._id, limit: crawlMaxVisited });
                }
              }

              // ── Деталі: заходимо в кожне посилання ─────────────────────
              const linkSelector = task.selectors?.linkSelector;
              if (linkSelector) {
                const detailFields = taskDetailFieldsMap;
                const items$ = $(itemSelector).toArray();

                // Збираємо всі посилання спочатку
                const detailItems = [];
                for (let li = 0; li < items$.length; li++) {
                  const href =
                    $(linkSelector, items$[li]).first().attr("href") ||
                    ($(items$[li]).is(linkSelector)
                      ? $(items$[li]).attr("href")
                      : null);
                  if (!href) continue;
                  detailItems.push({
                    li,
                    detailUrl: resolveUrl(href, currentUrl),
                  });
                }

                // Паралельне завантаження деталей пакетами
                const detailConcurrency = task.options?.detailConcurrency ?? 3;
                const batches = chunk(detailItems, detailConcurrency);

                for (let bi = 0; bi < batches.length; bi++) {
                  const batch = batches[bi];
                  if (cancelledTasks.has(String(task._id))) break;

                  await Promise.all(
                    batch.map(async ({ li, detailUrl }) => {
                      detailUrls[li] = detailUrl;

                      // Register sub-task (idempotent upsert)
                      if (task.subTasks?.enabled) {
                        getSubTaskService()
                          .createOrUpdate(task, detailUrl)
                          .catch((e) =>
                            logger.warn("SubTask upsert failed", {
                              url: detailUrl,
                              error: e.message,
                            }),
                          );
                      }

                      if (detailFields.size === 0) return;

                      const detailStart = Date.now();
                      emit(task._id, {
                        type: "detail:start",
                        runId,
                        url: detailUrl,
                        itemIndex: li,
                      });
                      try {
                        const { $: d$, status: dStatus } =
                          await engine.fetchPage(detailUrl, fetchOptions);
                        const dr = extractRecord(
                          d$,
                          d$("body"),
                          detailFields,
                          detailUrl,
                        );
                        if (pageRecords[li]) Object.assign(pageRecords[li], dr);
                        emit(task._id, {
                          type: "detail:done",
                          runId,
                          url: detailUrl,
                          itemIndex: li,
                          status: dStatus ?? 200,
                          duration: Date.now() - detailStart,
                          preview: dataPreview(dr),
                        });
                      } catch (e) {
                        emit(task._id, {
                          type: "detail:error",
                          runId,
                          url: detailUrl,
                          itemIndex: li,
                          error: e.message,
                        });
                        logger.warn("Помилка деталей", {
                          url: detailUrl,
                          error: e.message,
                        });
                      }
                    }),
                  );

                  // Затримка між пакетами (не між кожним елементом)
                  if (bi < batches.length - 1) {
                    await cancellableSleep(task._id, delay, delay * 2);
                  }
                }
              }

              // ── Follow-fields: рекурсивно проходимо посилання та merge-уємо дані ──
              // Runs AFTER detail pages so detail field values are available in subst()
              const hasFollowFields = [...fields.values()].some(
                (cfg) =>
                  cfg.type === 'лінк на іншу сторінку' &&
                  cfg.follow !== false &&
                  (cfg.urlTemplate || (cfg.subSelectors && Object.keys(cfg.subSelectors).length > 0)),
              );
              logger.debug('[FOLLOW] hasFollowFields=%s records=%d fieldTypes=%j', hasFollowFields, pageRecords.length,
                [...fields.entries()].map(([k, v]) => ({ k, type: v.type, follow: v.follow, hasSub: !!v.subSelectors && Object.keys(v.subSelectors || {}).length > 0 })));
              if (hasFollowFields && pageRecords.length) {
                const hasMatchFollow = [...fields.values()].some(
                  (cfg) => cfg.type === 'лінк на іншу сторінку' && cfg.follow !== false && cfg.urlTemplate && parseMatchFields(cfg.jsonFields),
                );
                // Пошукові підказки (режим збігу): строго по одному запиту, без паралельних пачок —
                // щоб не навантажувати чужий сервер (і щоб кожен наступний товар міг узятися з кешу
                // попередньої відповіді). Пауза — лише після реального запиту (не після кешу):
                // options.followDelay (за замовчуванням 1000 мс) з випадковим розкидом до ×2.
                // options.delay тут не використовується — він задано під важкі сторінки (напр. 15 с).
                const followConcurrency = hasMatchFollow ? 1 : (task.options?.detailConcurrency ?? 3);
                const followBatches = chunk(
                  pageRecords.map((rec, idx) => ({ rec, idx })),
                  followConcurrency,
                );
                const followBatchDelay = hasMatchFollow ? (task.options?.followDelay > 0 ? task.options.followDelay : 1000) : delay;
                let requestsBefore = matchStats.requests;
                for (let fbi = 0; fbi < followBatches.length; fbi++) {
                  if (cancelledTasks.has(String(task._id))) break;
                  if (hasMatchFollow && fbi > 0 && matchStats.requests > requestsBefore) {
                    await cancellableSleep(task._id, followBatchDelay, followBatchDelay * 2);
                  }
                  requestsBefore = matchStats.requests;
                  await Promise.all(
                    followBatches[fbi].map(({ rec, idx }) =>
                      this._followFields(rec, fields, currentUrl, {
                        engine,
                        staticEngine,
                        fetchOptions,
                        taskId: task._id,
                        followDelay: task.options?.followDelay ?? 0,
                        matchCache,
                        matchStats,
                        runId,
                        idx,
                        emit,
                      }),
                    ),
                  );
                  if (!hasMatchFollow && fbi < followBatches.length - 1) {
                    await cancellableSleep(task._id, followBatchDelay, followBatchDelay * 2);
                  }
                }
              }

              // ── Crawl: URL-шаблон з полів кожного запису ───────────────
              // Runs AFTER detail pages so {{detailField}} values are available
              if (crawlEnabled && crawlUrlTemplate && pageRecords.length) {
                logger.info("[CRAWL TEMPLATE] generating URLs from records", {
                  count: pageRecords.length,
                  template: crawlUrlTemplate,
                  sampleKeys: Object.keys(pageRecords[0] || {}),
                });
                for (let ci = 0; ci < pageRecords.length; ci++) {
                  const rec = pageRecords[ci];
                  const built = subst(crawlUrlTemplate, rec);
                  const hasPlaceholder = /\{\{/.test(built);
                  if (ci < 3)
                    logger.info("[CRAWL TEMPLATE] subst result", {
                      ci,
                      built,
                      hasPlaceholder,
                    });
                  if (built && !crawlVisited.has(built) && !hasPlaceholder) {
                    crawlVisited.add(built);
                    crawlQueue.push({ url: built, depth: 1, parentData: rec });
                  }
                }
                logger.info("[CRAWL TEMPLATE] queue after generation", {
                  queueLen: crawlQueue.length,
                });
              }

              logger.info("Сторінку оброблено", {
                url: currentUrl,
                method: req.method,
                page: currentPage,
                records: pageRecords.length,
              });

              if (pageLog.length < PAGE_LOG_MAX) pageLog.push({
                url: currentUrl,
                page: currentPage,
                method: req.method,
                records: pageRecords.length,
                durationMs: Date.now() - pageStart,
                status: "ok",
              });
              emit(task._id, {
                type: "page:done",
                runId,
                url: currentUrl,
                page: currentPage,
                records: pageRecords.length,
                duration: Date.now() - pageStart,
              });

              // Визначаємо URL наступної сторінки (після цього $ більше не потрібен)
              if (pagination.enabled) {
                const nextUrl = getNextPageUrl(
                  $,
                  { ...pagination, currentPage },
                  currentUrl,
                );
                if (!nextUrl) {
                  logger.debug("Пагінація: наступна сторінка не знайдена", {
                    type: pagination.type,
                    selector: pagination.selector,
                    currentPage,
                  });
                  emit(task._id, {
                    type: "page:pagination",
                    runId,
                    reason: "no-next",
                    currentPage,
                  });
                  currentUrl = null;
                } else if (nextUrl === currentUrl) {
                  logger.debug(
                    "Пагінація: наступний URL збігається з поточним",
                    { nextUrl, currentPage },
                  );
                  emit(task._id, {
                    type: "page:pagination",
                    runId,
                    reason: "same-url",
                    nextUrl,
                    currentPage,
                  });
                  currentUrl = null;
                } else {
                  logger.debug("Пагінація: перехід на наступну сторінку", {
                    nextUrl,
                    currentPage,
                  });
                  emit(task._id, {
                    type: "page:pagination",
                    runId,
                    reason: "next",
                    nextUrl,
                    currentPage,
                  });
                  currentUrl = nextUrl;
                }
              } else {
                currentUrl = null;
              }

              // Звільняємо DOM-дерево — більше не потрібне після визначення пагінації
              $ = null; // eslint-disable-line no-unused-vars

              lastError = null;
              break; // успіх — виходимо з циклу повторів
            } catch (err) {
              lastError = err;
              logger.warn(`Спроба ${attempt} не вдалась`, {
                url: currentUrl,
                error: err.message,
              });

              // Помічаємо проксі як несправний лише якщо впав саме запит
              // (мережа/проксі), а не парсинг/селектори на вже отриманій сторінці
              if (reqProxy && task.proxy?.rotate && err.isFetchError) {
                await proxyManager.recordFailure(reqProxy._id);
                reqProxy = await proxyManager.getNextProxy(task.proxy.pool || "all");
                fetchOptions.proxy = reqProxy;
              }

              if (attempt < retries) {
                await sleep(delay * attempt, delay * attempt * 2);
              }
            }
          }

          if (lastError && !pageRecords.length) {
            // Усі спроби вичерпано — фіксуємо помилку і переходимо до наступного запиту
            emit(task._id, {
              type: "page:error",
              runId,
              url: currentUrl,
              page: currentPage,
              error: lastError.message,
            });
            if (pageLog.length < PAGE_LOG_MAX) pageLog.push({
              url: currentUrl,
              page: currentPage,
              method: req.method,
              records: 0,
              durationMs: Date.now() - pageStart,
              status: "error",
              error: lastError.message,
            });
            break;
          }

          // Фільтруємо/трансформуємо записи за правилами задачі
          const taskRules = task.rules ?? [];
          if (taskRules.length) {
            const beforeCount = pageRecords.length;
            const filtered = [];
            const filteredUrls = [];
            for (let ri = 0; ri < pageRecords.length; ri++) {
              const kept = _applyRules(pageRecords[ri], taskRules);
              if (kept !== null) { filtered.push(kept); filteredUrls.push(detailUrls[ri]); }
            }
            if (filtered.length !== beforeCount) {
              logger.debug('[RULES] filtered records', { before: beforeCount, after: filtered.length });
            }
            pageRecords = filtered;
            detailUrls  = filteredUrls;
          }

          // Зберігаємо результати сторінки одразу в БД
          const pageResults = pageRecords.map((data, i) => ({
            taskId: task._id,
            runId,
            url: req.url,
            detailUrl: detailUrls[i] ?? null,
            page: currentPage,
            seq: i,
            status: "ok",
            data,
          }));

          // Відслідковування змін полів між запусками — batch-запити замість N окремих
          const keyField = task.selectors?.keyField || null;
          {
            const taskIdStr = String(task._id);
            const runIdStr = String(runId);

            const detailUrlItems = pageResults.filter((r) => r.detailUrl);
            const keyFieldItems = !detailUrlItems.length && keyField
              ? pageResults.filter((r) => r.data?.[keyField] != null)
              : pageResults.filter((r) => !r.detailUrl && keyField && r.data?.[keyField] != null);
            const seqItems = pageResults.filter(
              (r) => !r.detailUrl && (!keyField || r.data?.[keyField] == null),
            );

            const [oldByDetailUrl, oldByKeyValue, oldBySeq] = await Promise.all([
              detailUrlItems.length
                ? resultRepo.findLatestByUrlBatch(taskIdStr, detailUrlItems.map((r) => r.detailUrl), runIdStr)
                : Promise.resolve(new Map()),
              keyFieldItems.length
                ? resultRepo.findLatestByKeyFieldBatch(taskIdStr, keyField, keyFieldItems.map((r) => r.data[keyField]), runIdStr)
                : Promise.resolve(new Map()),
              seqItems.length
                ? resultRepo.findLatestBySeqBatch(taskIdStr, runIdStr, currentPage, seqItems.map((r) => r.seq))
                : Promise.resolve(new Map()),
            ]);

            const touchUpdates = []; // незмінені записи: лише оновити дату перевірки (@now)
            for (const result of pageResults) {
              let oldResult = null;
              if (result.detailUrl) {
                oldResult = oldByDetailUrl.get(result.detailUrl) ?? null;
              } else if (keyField && result.data?.[keyField] != null) {
                oldResult = oldByKeyValue.get(String(result.data[keyField])) ?? null;
              } else {
                oldResult = oldBySeq.get(result.seq) ?? null;
              }

              if (oldResult) {
                const changes = trackFieldChanges(task, result.data, oldResult.data);
                if (changes.length > 0) {
                  result.fieldChanges = changes;
                  result._hasChanges = true;
                } else {
                  result._skip = true; // нічого не змінилось — не зберігаємо
                  // Але дату перевірки (@now) оновлюємо в останньому збереженому записі
                  const set = {};
                  for (const k of nowKeys) if (result.data?.[k] != null) set[k] = result.data[k];
                  if (oldResult._id && Object.keys(set).length) touchUpdates.push({ _id: oldResult._id, set });
                }
              }
            }
            if (touchUpdates.length) {
              await resultRepo.setDataFields(touchUpdates).catch((e) =>
                logger.warn("Не вдалося оновити дату перевірки", { taskId: task._id, error: e.message }));
            }
          }

          // Зберігаємо лише нові (перший запуск) або змінені записи
          const resultsToSave = pageResults.filter((r) => !r._skip);
          resultsToSave.forEach((r) => {
            delete r._hasChanges;
            delete r._skip;
          });

          if (resultsToSave.length) {
            await resultRepo.insertMany(resultsToSave);
            await sendNotification(task, runId, resultsToSave, "page");
          }

          totalRecords += resultsToSave.length;
          pagesVisited++;
          currentPage += (pagination.type === "url-pattern" ? (pagination.pageStep ?? 1) : 1);
          // Оновлюємо Run кожні 10 сторінок, щоб не навантажувати MongoDB
          if (pagesVisited % 10 === 0) {
            Run.findOneAndUpdate({ runId }, { totalRecords, totalPages: pagesVisited }).catch(() => {});
          }
          // lastActivity — окремий таймер (раз на хвилину), а не за кількістю сторінок:
          // під навантаженням задача може обробляти <10 сторінок за 30 хв watchdog-порогу
          // і хибно позначатись як "зависла", хоча реально й далі парситься.
          if (Date.now() - lastActivityAt >= 60_000) {
            lastActivityAt = Date.now();
            taskRepo.update(task._id, { 'stats.lastActivity': new Date() }).catch(() => {});
          }

          // Ввічлива затримка між сторінками (переривається при скасуванні)
          if (currentUrl && pagesVisited < maxPages) {
            await cancellableSleep(task._id, delay, delay * 2);
          }
        }

        // ── Crawl: рекурсивний обхід знайдених посилань ─────────────────
        if (crawlEnabled && crawlQueue.length > 0) {
          const crawlLimit = crawlMaxRequests > 0 ? crawlMaxRequests : Infinity;
          while (crawlQueue.length > 0 && crawlDone < crawlLimit) {
            if (cancelledTasks.has(String(task._id))) break;
            const { url: crawlUrl, depth, parentData } = crawlQueue.shift();
            try {
              // Параметри запиту: якщо є crawl.jsonPath — перекриває глобальний
              const crawlFetchOpts = this._buildFetchOptions(
                crawlJsonPath
                  ? {
                      ...task,
                      options: { ...task.options, jsonPath: crawlJsonPath },
                    }
                  : task,
                { ...req, url: crawlUrl, body: null, method: "GET" },
                reqProxy,
              );
              const { $ } = await engine.fetchPage(crawlUrl, crawlFetchOpts);
              // JSON crawl: auto-extract all fields from virtual HTML spans
              const records = crawlJsonPath
                ? $("#json-root .json-item")
                    .toArray()
                    .map((el) => {
                      const rec = {};
                      $(el)
                        .find("span[class]")
                        .each((_, span) => {
                          const cls = $(span).attr("class");
                          if (cls) rec[cls] = $(span).text();
                        });
                      return rec;
                    })
                : extractAll($, itemSelector, fields, crawlUrl);
              logger.info("[CRAWL URL]", {
                crawlUrl,
                extracted: records.length,
                jsonMode: !!crawlJsonPath,
                sample: records[0] || null,
              });

              const canGoDeeper = crawlMaxDepth === 0 || depth < crawlMaxDepth;

              if (canGoDeeper) {
                if (crawlUrlTemplate) {
                  // Режим шаблону: для кожного запису генеруємо URL наступного рівня
                  // Поля беруться з поточного запису АБО з parentData (підзадача)
                  for (const rec of records) {
                    const merged = { ...(parentData ?? {}), ...rec };
                    const built = subst(crawlUrlTemplate, merged);
                    if (
                      built &&
                      !crawlVisited.has(built) &&
                      !/\{\{/.test(built)
                    ) {
                      crawlVisited.add(built);
                      crawlQueue.push({
                        url: built,
                        depth: depth + 1,
                        parentData: merged,
                      });
                    }
                  }
                } else {
                  // Режим селектора: збираємо href зі сторінки
                  $(crawlSel).each((_, el) => {
                    if (crawlVisited.size >= crawlMaxVisited) return false;
                    const href = $(el).attr("href");
                    if (!href) return;
                    try {
                      const abs = resolveUrl(href, crawlUrl);
                      if (!abs || crawlVisited.has(abs)) return;
                      if (
                        crawlSameOrigin &&
                        crawlBaseOrigin &&
                        new URL(abs).origin !== crawlBaseOrigin
                      )
                        return;
                      crawlVisited.add(abs);
                      crawlQueue.push({
                        url: abs,
                        depth: depth + 1,
                        parentData: null,
                      });
                    } catch {}
                  });
                }
              }

              const toSave = records.map((data, i) => ({
                taskId: task._id,
                runId,
                url: crawlUrl,
                page: 1,
                seq: i,
                status: "ok",
                data,
              }));
              if (toSave.length) {
                await resultRepo.insertMany(toSave);
                await sendNotification(task, runId, toSave, "crawl");
                totalRecords += toSave.length;
              }
              crawlDone++;
              if (crawlDone % 10 === 0) {
                Run.findOneAndUpdate({ runId }, { totalRecords }).catch(() => {});
              }
              if (Date.now() - lastActivityAt >= 60_000) {
                lastActivityAt = Date.now();
                taskRepo.update(task._id, { 'stats.lastActivity': new Date() }).catch(() => {});
              }
              emit(task._id, {
                type: "page:fetch",
                runId,
                url: crawlUrl,
                page: crawlDone,
                status: 200,
              });
            } catch (err) {
              crawlDone++;
              emit(task._id, {
                type: "page:error",
                runId,
                url: crawlUrl,
                page: crawlDone,
                error: err.message,
              });
            }
            if (crawlQueue.length > 0 && crawlDone < crawlLimit) {
              await cancellableSleep(task._id, delay, delay * 2);
            }
          }
        }

      };

      // options.requestConcurrency задано — стільки потоків, і кожен робить паузу delay…2×delay
      // між своїми запитами (для сайтів з лімітом частоти, напр. 5 запитів/хв з IP).
      // Не задано — як раніше: REQUEST_CONCURRENCY потоків без пауз між запитами списку.
      const ownConcurrency = parseInt(task.options?.requestConcurrency) || 0;
      const workerCount = ownConcurrency || REQUEST_CONCURRENCY;
      const reqQueue = [...baseRequests];
      await Promise.all(
        Array.from({ length: Math.min(workerCount, Math.max(1, reqQueue.length)) }, async () => {
          let first = true;
          while (reqQueue.length > 0) {
            if (ownConcurrency && !first) await cancellableSleep(task._id, delay, delay * 2);
            first = false;
            if (runCancelled || cancelledTasks.has(String(task._id))) {
              runCancelled = true;
              break;
            }
            const req = reqQueue.shift();
            if (req) await runBaseRequest(req);
          }
        })
      );

      // ── Шаблонні запити: підставляємо поля зі зібраних результатів ────────
      if (templateRequests.length) {
        // Завантажуємо збережені результати з БД — не тримаємо їх у пам'яті весь run
        const savedResults = await resultRepo.findAllByRun(String(task._id), runId);

        if (savedResults.length) {
        const substitute = (str, item) =>
          String(str).replace(/\{\{([^}]+)\}\}/g, (_, k) =>
            String(item[k.trim()] ?? ""),
          );

        for (const tmplReq of templateRequests) {
          for (const result of savedResults) {
            if (runCancelled || cancelledTasks.has(String(task._id))) break;
            const itemData = result.data ?? {};
            const expandedUrl = substitute(tmplReq.url, itemData);
            const expandedBody = tmplReq.body?.data
              ? {
                  format: tmplReq.body.format,
                  data: substitute(
                    typeof tmplReq.body.data === "string"
                      ? tmplReq.body.data
                      : JSON.stringify(tmplReq.body.data),
                    itemData,
                  ),
                }
              : null;
            const expandedReq = {
              ...tmplReq,
              url: expandedUrl,
              body: expandedBody,
            };
            const fetchOpts = this._buildFetchOptions(task, expandedReq, proxy);
            const itemSelector =
              tmplReq.selectors?.item || task.selectors?.item;
            const fields = this._resolveFields(
              tmplReq.selectors?.fields ?? task.selectors?.fields,
            );

            try {
              const { $ } = await engine.fetchPage(expandedUrl, fetchOpts);
              const records = extractAll($, itemSelector, fields, expandedUrl);
              const toSave = records.map((data, i) => ({
                taskId: task._id,
                runId,
                url: expandedUrl,
                page: 1,
                seq: i,
                status: "ok",
                data,
              }));
              if (toSave.length) {
                await resultRepo.insertMany(toSave);
                await sendNotification(task, runId, toSave, "template");
                totalRecords += toSave.length;
                pagesVisited++;
              }
              emit(task._id, {
                type: "subtask:request",
                method: tmplReq.method ?? "GET",
                url: expandedUrl,
                duration: 0,
                status: "ok",
              });
            } catch (err) {
              emit(task._id, {
                type: "subtask:request",
                method: tmplReq.method ?? "GET",
                url: expandedUrl,
                duration: 0,
                error: err.message,
              });
            }

            await cancellableSleep(task._id, delay, delay * 2);
          }
        }
        } // end if (savedResults.length)
      } // end if (templateRequests.length)

      // ── Послідовний обхід замовлень (без пошуку меж доби) ─────────────────
      // Від orderCount.lastOrderId вгору, поки замовлення існують. Кожне знайдене одразу
      // зберігається, а lastOrderId оновлюється — наступний запуск продовжить з нього.
      if (orderCountEnabled && orderCfg.mode === "sequential") {
        const startAfter = parseInt(orderCfg.lastOrderId);
        if (!Number.isFinite(startAfter)) {
          throw new Error("Обхід замовлень: вкажіть номер замовлення, після якого почати");
        }
        const probeState = { preVars, cookies: task.options?.cookies ?? null };
        const probeCtx = { runId, probeState, nextProxy, delay, emit, sessionProxy: proxy, baseCookies };
        const scanCfg = { ...orderCfg, collectDetails: true };
        const { probes, laneProxies, tracker } = await this._buildLanes(task, scanCfg, probeCtx);
        emit(task._id, { type: "page:start", runId, url: orderCfg.url, method: orderCfg.method || "GET", page: 1 });
        logger.info("Обхід замовлень: старт", {
          taskId: task._id, runId, startAfter, lanes: probes.length,
          ...(tracker ? { proxies: laneProxies.map((p) => `${p.host}:${p.port}`) } : {}),
        });

        let seq = 0;
        const savedDocs = [];
        const scan = await (probes.length > 1 ? scanParallel : scanSequential)({
          probe: probes[0],
          probes,
          startAfter,
          maxMisses: orderCfg.nudgeSpan ?? 8,
          maxProbes: orderCfg.maxProbes ?? 400,
          isCancelled: () => cancelledTasks.has(String(task._id)),
          onOrder: async (id, r) => {
            const rows = buildOrderRows({ Дата: r.date, Номер: id }, r.details || {}, orderCfg.itemFields);
            const checkedAt = nowKyiv();
            const docs = rows.map((row) => ({
              taskId: task._id, runId, url: orderCfg.url, page: 1, seq: seq++, status: "ok",
              data: { ...row, "Перевірено": checkedAt },
            }));
            await resultRepo.insertMany(docs);
            await taskRepo.update(task._id, { "options.orderCount.lastOrderId": String(id) });
            savedDocs.push(...docs);
            totalRecords += docs.length;
            tracker?.accept(id);
          },
          onProbe: ({ id, found, probes, saved, lane }) => {
            logger.info("Обхід замовлень", { taskId: task._id, runId, id, found, probes, saved, ...(lane != null ? { lane } : {}) });
            emit(task._id, { type: "page:fetch", runId, url: `${orderCfg.url}#order=${id}`, page: 1, status: found ? 200 : 404 });
          },
        }).finally(() => tracker?.finish());
        pagesVisited = Math.max(pagesVisited, scan.probes);

        const reasonText = {
          end: "дійшли до останнього існуючого замовлення",
          error: `помилка запиту — ${scan.error}`,
          "probe-limit": "досягнуто межі запитів на прогін",
          cancelled: "зупинено вручну",
        }[scan.stopReason];
        logger.info("Обхід замовлень завершено", {
          taskId: task._id, runId, saved: scan.saved, probes: scan.probes,
          lastOrderId: scan.lastSavedId, stop: reasonText,
        });
        // Помилка до першого ж збереженого замовлення — прогін невдалий; інакше зібране вже збережено
        if (scan.stopReason === "error" && scan.saved === 0) throw new Error(`Обхід замовлень: ${scan.error}`);
        if (savedDocs.length) await sendNotification(task, runId, savedDocs, "order-count");
        emit(task._id, {
          type: "page:done", runId, url: orderCfg.url, page: 1, records: savedDocs.length,
          ...(scan.stopReason === "error" ? { error: `Зупинено на помилці: ${scan.error}. Наступний запуск продовжить з ${scan.lastSavedId}` } : {}),
        });
      }

      // ── Режим підрахунку замовлень за день ───────────────────────────────
      if (orderCountEnabled && orderCfg.mode !== "sequential") {
        const tzNow = new Date(
          new Date().toLocaleString("en-US", { timeZone: "Europe/Kyiv" }),
        );
        const dateSpecs =
          Array.isArray(orderCfg.dates) && orderCfg.dates.length
            ? orderCfg.dates
            : ["today"];
        const dayKeys = dateSpecs
          .map((s) => orderCounter.resolveDateSpec(s, tzNow))
          .filter((k) => k != null);
        if (!dayKeys.length) {
          throw new Error("Підрахунок замовлень: не задано жодної коректної дати");
        }
        if (!Number.isFinite(parseInt(orderCfg.anchorId))) {
          throw new Error("Підрахунок замовлень: не задано стартовий номер (anchorId)");
        }

        const probeState = { preVars, cookies: task.options?.cookies ?? null };
        const rangeCtx = { runId, probeState, nextProxy, delay, emit, sessionProxy: proxy, baseCookies };
        // Пошук меж доби — бінарний, по суті послідовний, тому одним потоком
        const probe = this._buildOrderProbe(task, orderCfg, rangeCtx);

        emit(task._id, {
          type: "page:start",
          runId,
          url: orderCfg.url,
          method: orderCfg.method || "GET",
          page: 1,
        });

        // Інформація про замовлення, вже отримана під час пошуку меж — щоб не питати ці номери вдруге
        const detailsById = new Map();
        const probeCapture = async (id) => {
          const r = await probe(id);
          if (r?.found) detailsById.set(id, { date: r.date, details: r.details || {} });
          return r;
        };

        const counted = await orderCounter.countOrdersPerDay({
          probe: probeCapture,
          dates: dayKeys,
          anchorId: parseInt(orderCfg.anchorId),
          minId: orderCfg.minId ? parseInt(orderCfg.minId) : 1,
          nudgeSpan: orderCfg.nudgeSpan ?? 8,
          maxProbes: orderCfg.maxProbes ?? 400,
          onProbe: ({ id, found, probes }) => {
            if (cancelledTasks.has(String(task._id))) {
              const e = new Error("Зупинено вручну");
              e.isProbeLimit = true; // завершуємо як частковий результат, а не як помилку
              throw e;
            }
            if (probes % 5 === 0) {
              emit(task._id, {
                type: "page:fetch",
                runId,
                url: `${orderCfg.url}#probe=${id}`,
                page: 1,
                status: found ? 200 : 404,
              });
            }
          },
        });

        logger.info("Межі доби знайдено", {
          taskId: task._id,
          runId,
          probes: counted.probes,
          days: counted.records.map((r) => `${r.date}: ${r.count} (${r.firstOrderId}–${r.lastOrderId})`),
        });

        // Режим «інформація про кожне замовлення»: проходимо всі номери доби
        let detailRows = null;
        let detailError = null;
        if (orderCfg.collectDetails) {
          detailRows = [];
          let missing = 0;
          let ordersFound = 0;
          const allIds = [];
          for (const rec of counted.records) {
            if (!rec.firstOrderId) continue;
            for (let id = rec.firstOrderId; id <= rec.lastOrderId; id++) allIds.push(id);
          }
          const total = allIds.length;
          // Номери, вже перевірені під час пошуку меж, удруге не питаємо
          const probed = new Set(allIds.filter((id) => detailsById.has(id)));
          const todo = allIds.filter((id) => !probed.has(id));
          const logProgress = (id, done) => {
            if (done % 10 === 0 || done === todo.length) {
              logger.info("Інформація про замовлення", { taskId: task._id, runId, done: probed.size, total });
              emit(task._id, { type: "page:fetch", runId, url: `${orderCfg.url}#order=${id}`, page: 1, status: 200 });
            }
          };

          const lanesSet = todo.length ? await this._buildLanes(task, orderCfg, rangeCtx) : null;
          if (lanesSet?.tracker) {
            // Паралельно по проксі: спільна черга номерів, кожен номер — один раз
            const res = await scanList({
              probes: lanesSet.probes,
              ids: todo,
              isCancelled: () => cancelledTasks.has(String(task._id)),
              onProbe: ({ id, done }) => logProgress(id, done),
            }).finally(() => lanesSet.tracker.finish());
            for (const [id, r] of res.results) {
              probed.add(id);
              if (r?.found) detailsById.set(id, { date: r.date, details: r.details || {} });
            }
            if (res.stopReason === "cancelled") detailError = "Зупинено вручну";
            else if (res.stopReason === "error") detailError = res.error;
          } else {
            let done = 0;
            for (const id of todo) {
              if (cancelledTasks.has(String(task._id))) { detailError = "Зупинено вручну"; break; }
              try {
                await probeCapture(id);
              } catch (err) {
                // Не губимо вже зібране — зберігаємо частковий результат
                detailError = `Номер ${id}: ${err.message}`;
                break;
              }
              probed.add(id);
              logProgress(id, ++done);
            }
          }

          for (const id of allIds) {
            if (!probed.has(id)) continue; // не встигли перевірити (помилка / зупинка)
            const got = detailsById.get(id);
            if (!got) { missing++; continue; }
            ordersFound++;
            detailRows.push(...buildOrderRows({ Дата: got.date, Номер: id }, got.details, orderCfg.itemFields));
          }
          logger.info("Інформацію про замовлення зібрано", { taskId: task._id, runId, orders: ordersFound, rows: detailRows.length, missing, error: detailError });
        }

        const checkedAt = nowKyiv();
        const toSave = detailRows
          ? detailRows.map((row, i) => ({
              taskId: task._id,
              runId,
              url: orderCfg.url,
              page: 1,
              seq: i,
              status: "ok",
              data: { ...row, "Перевірено": checkedAt },
            }))
          : counted.records.map((rec, i) => ({
          taskId: task._id,
          runId,
          url: orderCfg.url,
          page: 1,
          seq: i,
          status: "ok",
          data: {
            Дата: rec.date,
            "Кількість замовлень": rec.count,
            "Перший номер": rec.firstOrderId,
            "Останній номер": rec.lastOrderId,
            "Перевірено": checkedAt,
            ...(rec.note ? { Примітка: rec.note } : {}),
          },
        }));

        if (toSave.length) {
          await resultRepo.insertMany(toSave);
          await sendNotification(task, runId, toSave, "order-count");
          totalRecords += toSave.length;
        }
        pagesVisited = Math.max(pagesVisited, counted.probes);

        logger.info("Підрахунок замовлень завершено", {
          taskId: task._id,
          runId,
          days: counted.records.length,
          probes: counted.probes,
          maxOrderId: counted.maxOrderId,
          partial: counted.partial,
        });
        emit(task._id, {
          type: "page:done",
          runId,
          url: orderCfg.url,
          page: 1,
          records: toSave.length,
          ...(counted.partial || detailError
            ? { error: [counted.partial ? counted.error : null, detailError ? `Інформацію зібрано частково — ${detailError}` : null].filter(Boolean).join("; ") }
            : {}),
        });
      }

      const duration = Date.now() - startTime;
      const now = new Date();
      const stats = {
        totalRuns: (task.stats?.totalRuns ?? 0) + 1,
        successRuns: (task.stats?.successRuns ?? 0) + 1,
        failedRuns: task.stats?.failedRuns ?? 0,
        totalRecords: (task.stats?.totalRecords ?? 0) + totalRecords,
        lastDuration: duration,
        lastRun: now,
        lastError: null,
      };

      const hasMatchStats = matchStats.requests + matchStats.cacheHits + matchStats.notFound > 0;
      await Promise.all([
        taskRepo.updateStatus(task._id, "idle", { stats }),
        Run.findOneAndUpdate(
          { runId },
          {
            status: "completed",
            pages: pageLog,
            totalRecords,
            totalPages: pagesVisited,
            duration,
            finishedAt: now,
            ...(hasMatchStats ? { matchStats } : {}),
          },
        ),
      ]);

      logger.info("Парсинг завершено", {
        taskId: task._id,
        runId,
        totalRecords,
        duration: formatDuration(duration),
        ...(hasMatchStats ? { matchStats } : {}),
      });
      emit(task._id, {
        type: "run:complete",
        runId,
        totalRecords,
        pages: pagesVisited,
        duration,
      });

      // Скасування, помічене в циклах з break без видалення, не має зупинити наступний запуск
      cancelledTasks.delete(String(task._id));
      return { runId, totalRecords, duration, pages: pagesVisited };
    } catch (err) {
      // If a cancel was requested but the task threw before the cancellation check
      // ran inside the pagination loop, the taskId would stay in the Set forever
      // and cause the next run of this task to be immediately cancelled.
      cancelledTasks.delete(String(task._id));

      const duration = Date.now() - startTime;
      logger.error("Парсинг завершився з помилкою", {
        taskId: task._id,
        runId,
        error: err.message,
      });
      emit(task._id, { type: "run:error", runId, error: err.message });

      await Promise.all([
        taskRepo.updateStatus(task._id, "error", {
          "stats.totalRuns": (task.stats?.totalRuns ?? 0) + 1,
          "stats.failedRuns": (task.stats?.failedRuns ?? 0) + 1,
          "stats.lastError": err.message,
          "stats.lastDuration": duration,
          "stats.lastRun": new Date(),
        }),
        Run.findOneAndUpdate(
          { runId },
          {
            status: "error",
            pages: pageLog,
            duration,
            finishedAt: new Date(),
            error: err.message,
          },
        ),
      ]);

      throw err;
    }
  }

  /**
   * Будує нормалізований список запитів із конфігурації задачі.
   *
   * Якщо task.requests[] непорожній — використовує його.
   * Інакше обгортає єдиний task.url у список із одного елемента
   * (зворотна сумісність зі старим форматом).
   *
   * @param {object} task - Документ задачі
   * @returns {Array<{ url, method, body, headers, cookies, selectors }>}
   */
  _buildRequestList(task) {
    if (task.requests?.length) {
      return task.requests.map((r) => ({
        url: r.url,
        method: r.method ?? "GET",
        body: r.body?.data
          ? { format: r.body.format ?? "json", data: r.body.data }
          : null,
        headers:
          r.headers instanceof Map
            ? Object.fromEntries(r.headers)
            : (r.headers ?? {}),
        cookies: r.cookies ?? null,
        selectors: r.selectors ?? null,
      }));
    }

    // Режим одного URL — зворотна сумісність
    return [
      {
        url: task.url,
        method: task.options?.method ?? "GET",
        body: task.options?.body?.data
          ? {
              format: task.options.body.format ?? "json",
              data: task.options.body.data,
            }
          : null,
        headers: {},
        cookies: null,
        selectors: null,
      },
    ];
  }

  /**
   * Формує об'єкт fetchOptions для рушія, об'єднуючи загальні параметри задачі
   * з перевизначеннями конкретного запиту.
   *
   * Пріоритет: параметри запиту > параметри задачі > значення за замовчуванням.
   *
   * @param {object} task  - Документ задачі
   * @param {object} req   - Нормалізований запит із _buildRequestList
   * @param {object} proxy - Поточний об'єкт проксі або null
   * @returns {object} Об'єкт параметрів для engine.fetchPage()
   */
  _buildFetchOptions(task, req, proxy) {
    const taskHeaders = task.options?.headers
      ? task.options.headers instanceof Map
        ? Object.fromEntries(task.options.headers)
        : typeof task.options.headers === "object"
          ? task.options.headers
          : {}
      : {};

    const mergedHeaders = {
      ...taskHeaders,
      ...req.headers,
      ...(task.options?.ajaxHeader
        ? { "X-Requested-With": "XMLHttpRequest" }
        : {}),
    };
    return {
      timeout: proxy
        ? (task.options?.timeout ?? 60000)
        : (task.options?.timeout ?? 30000),
      headers: mergedHeaders,
      cookies: req.cookies ?? task.options?.cookies ?? null,
      antiBot: task.options?.antiBot ?? true,
      method: req.method,
      body: req.body,
      proxy,
      jsonHtmlField: task.options?.jsonHtmlField ?? null,
      jsonPath: task.options?.jsonPath ?? null,
    };
  }

  /**
   * Проксі для паралельних потоків за task.proxy.parallel: лише при ротації й увімкненому
   * parallel; proxyIds — вибрані (порожньо — усі активні з пулу); maxLanes — не більше N.
   * Менше двох — паралельність не має сенсу, повертає [].
   */
  async _resolveLaneProxies(task) {
    const par = task.proxy?.parallel;
    if (!task.proxy?.enabled || !task.proxy?.rotate || !par?.enabled) return [];
    let list = await proxyManager.getActiveProxies(task.proxy.pool || "all");
    const ids = (par.proxyIds || []).map(String);
    if (ids.length) list = list.filter((p) => ids.includes(String(p._id)));
    const max = parseInt(par.maxLanes);
    if (max > 0) list = list.slice(0, max);
    return list.length > 1 ? list : [];
  }

  /**
   * Probe-функції по потоках: потік на кожен проксі (свій проксі, своя сесія, своя пауза).
   * Перша спроба номера — через проксі потоку; повтори (блок, ліміт) — ротацією з пулу.
   * Старти рознесені на «середня пауза / кількість потоків» — без залпу запитів.
   * Без паралельності — один probe як раніше (tracker = null).
   *
   * @returns {Promise<{ probes: Function[], laneProxies: object[], tracker: object|null }>}
   */
  async _buildLanes(task, cfg, ctx) {
    const laneProxies = await this._resolveLaneProxies(task);
    if (!laneProxies.length) {
      return { probes: [this._buildOrderProbe(task, cfg, ctx)], laneProxies: [], tracker: null };
    }
    const par = task.proxy.parallel;
    // Пауза на один проксі — з налаштувань паралельності, інакше з режиму
    const laneCfg = Number(par.pauseMin) > 0
      ? { ...cfg, pauseMin: Number(par.pauseMin), pauseMax: Math.max(Number(par.pauseMin), Number(par.pauseMax) || 0) }
      : cfg;
    const avgPauseMs = Number(laneCfg.pauseMin) > 0
      ? ((Number(laneCfg.pauseMin) + Math.max(Number(laneCfg.pauseMin), Number(laneCfg.pauseMax) || 0)) / 2) * 1000
      : ctx.delay;
    const gapMs = Math.floor(avgPauseMs / laneProxies.length);
    const tracker = createLaneTracker(task._id, ctx.runId, laneProxies);

    const probes = laneProxies.map((laneProxy, i) => {
      let firstTry = true;
      const laneNext = async () => {
        if (firstTry) { firstTry = false; return laneProxy; }
        return ctx.nextProxy();
      };
      const p = this._buildOrderProbe(task, laneCfg, {
        ...ctx,
        nextProxy: laneNext,
        onState: (state, { ms } = {}) => tracker.set(i, ms != null ? { state, ms } : { state }),
      });
      let started = false;
      return async (id) => {
        if (!started) {
          started = true;
          if (i) {
            tracker.set(i, { state: "pause", ms: gapMs * i, id: null });
            await cancellableSleep(task._id, gapMs * i, gapMs * i);
          }
        }
        firstTry = true;
        tracker.set(i, { state: "request", id, error: null });
        try {
          const r = await p(id);
          tracker.bump(i, !!r?.found);
          return r;
        } catch (err) {
          tracker.set(i, { state: "dead", error: err.message });
          throw err;
        }
      };
    });
    return { probes, laneProxies, tracker };
  }

  /**
   * Будує функцію probe(orderId) для режиму підрахунку замовлень — універсальну для будь-якого
   * сайту. Інкапсулює: підстановку {{orderId}} та {{pre.*}} в URL/тіло/заголовки, запит статичним
   * рушієм із проксі (ротація на запит), обробку ліміту частоти (чекати N с + оновити токен сесії +
   * змінити проксі), і витяг дати з HTML (селектор+regex) або JSON (шлях), а також ознаки «знайдено».
   *
   * @param {object}   task
   * @param {object}   cfg        - task.options.orderCount
   * @param {object}   ctx        - { runId, probeState, nextProxy, delay, emit }
   * @returns {(orderId:number)=>Promise<{found:boolean, date:string|null}>}
   */
  _buildOrderProbe(task, cfg, ctx) {
    const idVar = cfg.orderIdVar || "orderId";
    const idToken = `{{${idVar}}}`;
    const { probeState } = ctx;
    const preActive = isPreRequestActive(task.options?.preRequest);

    // Окрема сесія (cookies + токен {{pre.*}}) на кожен проксі: ліміт частоти сайт рахує
    // на сесію, тож спільна сесія через різні IP не давала виграшу від ротації.
    // Сесія з початку прогону належить проксі, через який її отримано (ctx.sessionProxy).
    const proxyKey = (p) => (p ? String(p._id ?? `${p.host}:${p.port}`) : "direct");
    // Стартова сесія — лише якщо її справді отримано (інакше getSession візьме нову)
    const sessions = new Map(probeState.preVars ? [[proxyKey(ctx.sessionProxy), probeState]] : []);
    const getSession = async (reqProxy) => {
      if (!preActive) return probeState;
      const key = proxyKey(reqProxy);
      let s = sessions.get(key);
      if (!s) {
        s = { preVars: null, cookies: ctx.baseCookies ?? null };
        await refresh(s, reqProxy); // кидає помилку, якщо сайт не дав сесію — не кешуємо
        sessions.set(key, s);
      }
      return s;
    };
    const dropSession = (reqProxy) => {
      const key = proxyKey(reqProxy);
      if (sessions.get(key) !== probeState) sessions.delete(key);
      else { probeState.preVars = null; probeState.cookies = ctx.baseCookies ?? null; sessions.delete(key); }
    };

    const buildReq = (orderId, session) => {
      const sub = (s) => String(s).split(idToken).join(String(orderId));
      let bodyData = null;
      if (cfg.body?.data != null) {
        bodyData =
          typeof cfg.body.data === "string"
            ? sub(cfg.body.data)
            : JSON.parse(sub(JSON.stringify(cfg.body.data)));
      }
      let req = {
        url: sub(cfg.url),
        method: cfg.method || "GET",
        headers: cfg.headers
          ? cfg.headers instanceof Map
            ? Object.fromEntries(cfg.headers)
            : { ...cfg.headers }
          : {},
        body: bodyData != null ? { format: cfg.body?.format || "json", data: bodyData } : null,
        cookies: session.cookies,
        selectors: null,
      };
      // Підстановка {{pre.*}} зі сторінки сесії (напр. CSRF-токен і снапшот Livewire)
      if (session.preVars) req = applyPreVars(req, session.preVars);
      return req;
    };

    // Нова сесія/токен для проксі (на старті сесії або після ліміту частоти).
    // Починаємо з cookies задачі, а не попередньої сесії — інакше сайт продовжить стару.
    const refresh = async (session, reqProxy) => {
      if (!preActive) return;
      const pre = await runPreRequest(
        task.options.preRequest,
        staticEngine,
        this._buildFetchOptions(task, { method: "GET", headers: {}, body: null, cookies: ctx.baseCookies ?? "" }, reqProxy),
      );
      session.preVars = pre.vars;
      session.cookies = pre.cookies;
    };

    // Блокування (HTTP 403, перевірка Cloudflare «Just a moment...») — це НЕ «замовлення
    // не існує»: пробуємо інший проксі, а якщо блокують усі — зупиняємо прогін помилкою,
    // щоб послідовний обхід не перескочив номери і продовжив з останнього збереженого.
    const maxBlocked = cfg.blockRetries ?? 6;
    const blockedError = (status, text) =>
      new Error(
        /just a moment|cf-chl|challenge-platform/i.test(String(text || ""))
          ? `сайт блокує запити (HTTP ${status}, перевірка Cloudflare «Just a moment...») на всіх спробуваних проксі`
          : `сайт відмовляє в доступі (HTTP ${status}) на всіх спробуваних проксі`,
      );

    // Ввічлива пауза між запитами (міжзапитний інтервал). Перший запит — без паузи.
    // Пауза: orderCount.pauseMin…pauseMax секунд (випадково) або options.delay
    const pauseMinMs = Number(cfg.pauseMin) > 0 ? Number(cfg.pauseMin) * 1000 : null;
    const pauseMaxMs = pauseMinMs != null ? Math.max(pauseMinMs, (Number(cfg.pauseMax) || 0) * 1000) : null;
    let firstProbe = true;
    // ctx.onState(state, { ms }) — для монітора паралельних потоків: pause | limit | request
    const onState = typeof ctx.onState === "function" ? ctx.onState : () => {};
    const spacing = async () => {
      if (firstProbe) { firstProbe = false; return; }
      const lo = pauseMinMs != null ? pauseMinMs : ctx.delay;
      const hi = pauseMinMs != null ? pauseMaxMs : ctx.delay;
      const ms = Math.floor(Math.random() * (hi - lo + 1)) + lo;
      if (ms > 0) onState("pause", { ms });
      await cancellableSleep(task._id, ms, ms);
    };

    const rateRe = cfg.rateLimitPattern ? new RegExp(cfg.rateLimitPattern) : null;
    const notFoundRe = cfg.notFoundPattern ? new RegExp(cfg.notFoundPattern) : null;
    const dateRe = cfg.dateRegex ? new RegExp(cfg.dateRegex) : null;
    const maxRateRetries = cfg.rateLimitRetries ?? 5;
    const detailFields = this._resolveFields(task.selectors?.fields);

    const extractDate = ($, rawBody) => {
      if (cfg.dateJsonPath) {
        let json = null;
        try { json = JSON.parse(rawBody); } catch { return null; }
        let v = resolveJsonPath(json, cfg.dateJsonPath);
        if (Array.isArray(v)) v = v[0];
        return v != null ? String(v) : null;
      }
      let raw;
      if (cfg.dateSelector) {
        const el = $(cfg.dateSelector).first();
        if (!el.length) return null;
        raw = cfg.dateAttr ? el.attr(cfg.dateAttr) : el.text();
      } else {
        raw = $("body").text();
      }
      return raw != null ? String(raw) : null;
    };

    // Транзиентні збої проксі/мережі (обрив сокета, скидання з'єднання, таймаут,
    // 5xx шлюзу проксі) — не валимо весь прогін, а кілька разів повторюємо probe
    // з наростаючою паузою. Критично для нестабільних (зокрема безкоштовних) проксі.
    const maxTransient = cfg.transientRetries ?? 4;
    const isTransientNetErr = (err) => {
      const code = String(err?.code || "");
      const msg = String(err?.message || "").toLowerCase();
      return (
        ["ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "EAI_AGAIN", "EPIPE",
         "ECONNABORTED", "ERR_SOCKET_CONNECTION_TIMEOUT"].includes(code) ||
        /socket disconnected|socket hang up|timeout|network socket|tls connection|aborted|econnreset|proxy/.test(msg)
      );
    };
    const backoff = (n) => new Promise((r) => setTimeout(r, Math.min(2000 * n, 10000)));

    return async (orderId) => {
      await spacing();
      let transient = 0;
      let blocked = 0;
      let lastBlock = null;
      for (let attempt = 0; attempt <= maxRateRetries; attempt++) {
        onState("request", {});
        const reqProxy = await ctx.nextProxy();
        let session;
        try {
          session = await getSession(reqProxy);
        } catch (err) {
          // Сайт не дав сесію через цей проксі (403/блок) — пробуємо наступний
          const st = Number((String(err?.message || "").match(/HTTP (\d{3})/) || [])[1]);
          if (st >= 400 && st < 500 && blocked < maxBlocked) {
            blocked++;
            lastBlock = { status: st, text: err.message };
            ctx.emit(task._id, { type: "page:fetch", runId: ctx.runId, url: `${cfg.url}#blocked=${blocked}`, page: 1, status: st });
            await backoff(1);
            attempt--;
            continue;
          }
          if (st >= 400 && st < 500) throw blockedError(st, lastBlock?.text || err.message);
          throw err;
        }
        const req = buildReq(orderId, session);
        const fetchOptions = {
          ...this._buildFetchOptions(task, req, reqProxy),
          jsonHtmlField: cfg.jsonHtmlField || null, // розгорнути HTML із JSON (Livewire)
          jsonPath: null,
        };
        let $, rawBody, status;
        try {
          ({ $, rawBody, status } = await staticEngine.fetchPage(req.url, fetchOptions));
        } catch (err) {
          // Мережевий збій проксі — ретрай (не витрачаючи бюджет ретраїв ліміту частоти)
          if (transient < maxTransient && isTransientNetErr(err)) {
            transient++;
            ctx.emit(task._id, { type: "page:fetch", runId: ctx.runId, url: `${cfg.url}#retry=${transient}`, page: 1, status: 0 });
            await backoff(transient);
            attempt--;
            continue;
          }
          throw err;
        }
        const text = rawBody != null ? rawBody : $("body").text();

        // Сесія/токен прострочені (Laravel 419) — нова сесія для цього проксі й повтор
        if (status === 419 && preActive) {
          dropSession(reqProxy);
          continue;
        }
        // Блок сайту/Cloudflare — інший проксі (з новою сесією); всі блокують — помилка
        if (status === 401 || status === 403) {
          dropSession(reqProxy);
          lastBlock = { status, text };
          if (blocked >= maxBlocked) throw blockedError(status, text);
          blocked++;
          ctx.emit(task._id, { type: "page:fetch", runId: ctx.runId, url: `${cfg.url}#blocked=${blocked}`, page: 1, status });
          await backoff(1);
          attempt--;
          continue;
        }

        // Ліміт частоти: чекаємо вказану кількість секунд, оновлюємо токен і повторюємо
        if (rateRe) {
          const rm = text.match(rateRe);
          if (rm) {
            if (attempt >= maxRateRetries) {
              throw new Error(
                `Підрахунок замовлень: сайт тримає ліміт частоти після ${maxRateRetries} спроб — збільште затримку або додайте проксі`,
              );
            }
            const secs = parseInt(rm[1], 10);
            const waitMs = Math.min(
              (Number.isFinite(secs) ? secs : Math.ceil(ctx.delay / 1000) || 5) * 1000 + 500,
              120000,
            );
            ctx.emit(task._id, {
              type: "page:fetch",
              runId: ctx.runId,
              url: `${cfg.url}#rate-limit`,
              page: 1,
              status: 429,
            });
            onState("limit", { ms: waitMs });
            await new Promise((r) => setTimeout(r, waitMs));
            await refresh(session, reqProxy).catch(() => dropSession(reqProxy));
            continue;
          }
        }

        if (status >= 500) {
          // 5xx часто дає сам проксі (502/503/504) — повторюємо як транзиентний збій
          if (transient < maxTransient) {
            transient++;
            ctx.emit(task._id, { type: "page:fetch", runId: ctx.runId, url: `${cfg.url}#retry=${transient}`, page: 1, status });
            await backoff(transient);
            attempt--;
            continue;
          }
          throw new Error(`Підрахунок замовлень: сайт повернув HTTP ${status} після ${maxTransient} спроб`);
        }
        if (notFoundRe && notFoundRe.test(text)) return { found: false, date: null };

        let dateStr = extractDate($, rawBody);
        if (dateStr && dateRe) {
          const m = dateStr.match(dateRe);
          dateStr = m ? (m[1] ?? m[0]) : null;
        }
        const key = orderCounter.dmyToKey(dateStr);
        const found = key != null;
        // Інформація про замовлення — поля задачі (selectors.fields) з HTML відповіді
        let details;
        if (found && cfg.collectDetails && detailFields.size) {
          details = extractRecord($, $.root(), detailFields, req.url);
        }
        return { found, date: found ? dateStr : null, ...(details ? { details } : {}) };
      }
      return { found: false, date: null };
    };
  }

  /**
   * Рекурсивно проходить поля типу "лінк на іншу сторінку" з follow:true,
   * отримує сторінку/API і merge-ує результат у rec.
   *
   * Два режими на кожному рівні:
   *   - є subSelectors → extractRecord / JSON-path у конкретні поля
   *   - немає subSelectors + є urlTemplate → зберігаємо весь JSON як `${fieldName}_data`
   *
   * @param {object}             rec       - Запис, що мутується
   * @param {Map<string,object>} fieldsMap - Поля для аналізу
   * @param {string}             baseUrl   - Базовий URL для resolveUrl
   * @param {object}             ctx       - { engine, fetchOptions, taskId, runId, idx, emit }
   * @param {number}             [depth=0] - Глибина рекурсії (макс. 5)
   */
  async _followFields(rec, fieldsMap, baseUrl, ctx, depth = 0) {
    if (depth > 4) return;

    const followEntries = [...fieldsMap.entries()].filter(
      ([, cfg]) =>
        cfg.type === 'лінк на іншу сторінку' &&
        cfg.follow !== false &&
        (cfg.urlTemplate || (cfg.subSelectors && Object.keys(cfg.subSelectors).length > 0)),
    );

    for (const [fieldName, cfg] of followEntries) {
      const subFieldsMap = this._resolveFields(cfg.subSelectors);
      const hasSubFields = subFieldsMap.size > 0;

      // Двофазна логіка:
      // Фаза 1 (якщо є subSelectors): йдемо за href → витягуємо sub-поля (напр. goods_id)
      // Фаза 2 (якщо є urlTemplate):  підставляємо тепер заповнені значення → API запит
      // Якщо лише urlTemplate без subSelectors: відразу підставляємо поточні значення rec

      if (hasSubFields) {
        // Фаза 1: follow href → extract sub-fields
        const hrefUrl = rec[fieldName];
        if (!hrefUrl || typeof hrefUrl !== 'string') continue;
        const pageUrl = resolveUrl(hrefUrl, baseUrl);
        try {
          ctx.emit(ctx.taskId, { type: 'follow:start', runId: ctx.runId, url: pageUrl, field: fieldName, index: ctx.idx });
          // Чекаємо поки перший sub-елемент з'явиться у DOM (важливо для веб-компонентів)
          const firstSubSelector = [...subFieldsMap.values()][0]?.selector || null;
          const phase1Opts = firstSubSelector
            ? { ...ctx.fetchOptions, waitFor: firstSubSelector }
            : ctx.fetchOptions;
          const { $: f$ } = await ctx.engine.fetchPage(pageUrl, phase1Opts);
          const subData = extractRecord(f$, f$('body'), subFieldsMap, pageUrl);
          logger.debug('[FOLLOW FIELD] phase1 subData', { fieldName, subData });
          Object.assign(rec, subData);
          ctx.emit(ctx.taskId, { type: 'follow:done', runId: ctx.runId, url: pageUrl, field: fieldName, index: ctx.idx, preview: dataPreview(subData) });
        } catch (e) {
          rec[`${fieldName}_error`] = e.message;
          ctx.emit(ctx.taskId, { type: 'follow:error', runId: ctx.runId, url: pageUrl, field: fieldName, index: ctx.idx, error: e.message });
          logger.warn('[FOLLOW FIELD] фаза 1 помилка', { taskId: ctx.taskId, fieldName, url: pageUrl, error: e.message });
          continue;
        }

        // Затримка між фазами (налаштовується через options.followDelay)
        if (cfg.urlTemplate && ctx.followDelay > 0) {
          await cancellableSleep(ctx.taskId, ctx.followDelay, ctx.followDelay * 1.5);
        }

        // Фаза 2: якщо є urlTemplate — тепер підставляємо (goods_id вже в rec)
        if (cfg.urlTemplate) {
          // Перевіряємо що всі {{vars}} заповнені непорожніми значеннями
          const templateVars = [...cfg.urlTemplate.matchAll(/\{\{([^}]+)\}\}/g)].map(m => m[1].trim());
          const emptyVars = templateVars.filter(v => rec[v] == null || rec[v] === '');
          if (emptyVars.length > 0) {
            logger.warn('[FOLLOW FIELD] urlTemplate vars пусті, пропускаємо API запит', { fieldName, emptyVars });
            continue;
          }
          const apiRaw = subst(cfg.urlTemplate, rec);
          if (!apiRaw || /\{\{/.test(apiRaw)) {
            logger.warn('[FOLLOW FIELD] urlTemplate не вдалося заповнити', { fieldName, template: cfg.urlTemplate });
            continue;
          }
          const apiUrl = resolveUrl(apiRaw, baseUrl);
          try {
            ctx.emit(ctx.taskId, { type: 'follow:start', runId: ctx.runId, url: apiUrl, field: `${fieldName}→api`, index: ctx.idx });
            const apiEngine = ctx.staticEngine ?? ctx.engine;
            const { $: a$ } = await apiEngine.fetchPage(apiUrl, ctx.fetchOptions);
            let apiData;
            let jsonObj = null;
            try { jsonObj = JSON.parse(a$('body').text()); } catch { /* not JSON */ }
            if (jsonObj) {
              const jFields = Array.isArray(cfg.jsonFields) && cfg.jsonFields.length ? cfg.jsonFields : null;
              if (jFields) {
                // Нова конфігурація jsonFields: [{path, key, format, separator}]
                apiData = {};
                for (const jf of jFields) {
                  const colKey = jf.key || pathToKey(jf.path);
                  const rawVal = resolveJsonPath(jsonObj, jf.path);
                  apiData[`${fieldName}_${colKey}`] = applyJsonFormat(rawVal, jf.format, jf.separator, jf.template);
                  // Зберігаємо сирий масив об'єктів для переформатування при експорті
                  if (Array.isArray(rawVal) && rawVal.some(v => v !== null && typeof v === 'object')) {
                    apiData[`${fieldName}_${colKey}__raw`] = JSON.stringify(rawVal);
                  }
                }
              } else if (cfg.subJsonPath) {
                // Зворотна сумісність: рядок "data.models[].name|..."
                apiData = {};
                for (const p of cfg.subJsonPath.split('|').map(s => s.trim()).filter(Boolean)) {
                  apiData[`${fieldName}_${pathToKey(p)}`] = resolveJsonPath(jsonObj, p);
                }
              } else {
                apiData = { [`${fieldName}_data`]: jsonObj };
              }
            } else {
              apiData = { [`${fieldName}_data`]: a$('body').text() };
            }
            Object.assign(rec, apiData);
            ctx.emit(ctx.taskId, { type: 'follow:done', runId: ctx.runId, url: apiUrl, field: `${fieldName}→api`, index: ctx.idx, preview: dataPreview(apiData) });
          } catch (e) {
            rec[`${fieldName}_api_error`] = e.message;
            ctx.emit(ctx.taskId, { type: 'follow:error', runId: ctx.runId, url: apiUrl, field: `${fieldName}→api`, index: ctx.idx, error: e.message });
            logger.warn('[FOLLOW FIELD] фаза 2 (API) помилка', { taskId: ctx.taskId, fieldName, url: apiUrl, error: e.message });
          }
        }

        // Рекурсія в sub-поля (якщо вони теж мають follow)
        await this._followFields(rec, subFieldsMap, rec[fieldName] ? resolveUrl(rec[fieldName], baseUrl) : baseUrl, ctx, depth + 1);

      } else if (parseMatchFields(cfg.jsonFields)) {
        // JSON-пошук з вибором запису за збігом поля (напр. підказки пошуку магазину)
        await this._followMatchLookup(rec, fieldName, cfg, baseUrl, ctx);
      } else {
        // Лише urlTemplate без subSelectors — підставляємо поточні значення rec
        const rawUrl = subst(cfg.urlTemplate, rec);
        if (!rawUrl || typeof rawUrl !== 'string' || /\{\{/.test(rawUrl)) continue;
        const targetUrl = resolveUrl(rawUrl, baseUrl);
        try {
          ctx.emit(ctx.taskId, { type: 'follow:start', runId: ctx.runId, url: targetUrl, field: fieldName, index: ctx.idx });
          const { $: f$ } = await ctx.engine.fetchPage(targetUrl, ctx.fetchOptions);
          let jsonObj = null;
          try { jsonObj = JSON.parse(f$('body').text()); } catch { /* not JSON */ }
          let apiData;
          if (jsonObj && cfg.subJsonPath) {
            const nested = resolveJsonPath(jsonObj, cfg.subJsonPath);
            apiData = { [`${fieldName}_data`]: Array.isArray(nested) ? nested[0] : nested };
          } else {
            apiData = { [`${fieldName}_data`]: jsonObj ?? f$('body').text() };
          }
          Object.assign(rec, apiData);
          ctx.emit(ctx.taskId, { type: 'follow:done', runId: ctx.runId, url: targetUrl, field: fieldName, index: ctx.idx, preview: dataPreview(apiData) });
        } catch (e) {
          rec[`${fieldName}_error`] = e.message;
          ctx.emit(ctx.taskId, { type: 'follow:error', runId: ctx.runId, url: targetUrl, field: fieldName, index: ctx.idx, error: e.message });
          logger.warn('[FOLLOW FIELD] помилка', { taskId: ctx.taskId, fieldName, url: targetUrl, error: e.message });
        }
      }
    }
  }

  /**
   * Follow-поле у режимі «вибір запису за збігом»: запит за urlTemplate повертає JSON-масив
   * (напр. підказки пошуку), з нього береться запис, у якого поле збігається зі значенням з rec,
   * і значення з нього записуються в rec (див. parseMatchFields).
   *
   * urlTemplate може містити кілька URL через « || » — пробуються по черзі, доки не знайдеться збіг.
   * Значення {{поле}} у URL кодуються (encodeURIComponent).
   * Якщо збігу немає — rec не змінюється (в записі лишається значення зі списку).
   */
  async _followMatchLookup(rec, fieldName, cfg, baseUrl, ctx) {
    const matchFields = parseMatchFields(cfg.jsonFields);
    const templates = String(cfg.urlTemplate || '').split('||').map(s => s.trim()).filter(Boolean);
    const apiEngine = ctx.staticEngine ?? ctx.engine;
    // Кеш на час прогону: кожна відповідь (до 10 товарів) кладеться сюди повністю,
    // тож товари, які вже прийшли «сусідами» в попередніх відповідях, не потребують запиту.
    const cache = ctx.matchCache ?? new Map();
    const stats = ctx.matchStats ?? {};
    const cacheKey = (path, val) => `${fieldName}\u0000${path}\u0000${val}`;

    const resolveFromCache = () => {
      const found = {};
      for (const mf of matchFields) {
        const expected = normalizeMatch(subst(mf.valueTpl, rec));
        const item = expected && cache.get(cacheKey(mf.matchPath, expected));
        if (!item) return null;
        found[mf.target(fieldName)] = mf.valuePath === '@now' ? nowKyiv() : resolveJsonPath(item, mf.valuePath);
      }
      return found;
    };

    const cached = resolveFromCache();
    if (cached) {
      stats.cacheHits = (stats.cacheHits || 0) + 1;
      Object.assign(rec, cached);
      return;
    }

    const pause = ctx.followDelay > 0 ? ctx.followDelay : 1000;
    let attempts = 0;
    for (const tpl of templates) {
      if (tplVarNames(tpl).some(v => rec[v] == null || rec[v] === '')) continue;
      const targetUrl = resolveUrl(substEncoded(tpl, rec), baseUrl);
      // Запасний URL (|| …) — теж не впритул до попереднього запиту
      if (attempts++ > 0) await cancellableSleep(ctx.taskId, pause, pause * 2);
      try {
        ctx.emit(ctx.taskId, { type: 'follow:start', runId: ctx.runId, url: targetUrl, field: fieldName, index: ctx.idx });
        stats.requests = (stats.requests || 0) + 1;
        const { rawJsonItems } = await apiEngine.fetchPage(targetUrl, { ...ctx.fetchOptions, jsonPath: '.' });
        const items = Array.isArray(rawJsonItems) ? rawJsonItems : [];
        for (const it of items) {
          for (const mf of matchFields) {
            const v = normalizeMatch(resolveJsonPath(it, mf.matchPath));
            if (v) cache.set(cacheKey(mf.matchPath, v), it);
          }
        }

        const found = resolveFromCache();
        if (found) {
          Object.assign(rec, found);
          ctx.emit(ctx.taskId, { type: 'follow:done', runId: ctx.runId, url: targetUrl, field: fieldName, index: ctx.idx, preview: dataPreview(found) });
          return;
        }
        ctx.emit(ctx.taskId, { type: 'follow:done', runId: ctx.runId, url: targetUrl, field: fieldName, index: ctx.idx, preview: { match: 'не знайдено', items: items.length } });
      } catch (e) {
        ctx.emit(ctx.taskId, { type: 'follow:error', runId: ctx.runId, url: targetUrl, field: fieldName, index: ctx.idx, error: e.message });
        logger.warn('[FOLLOW MATCH] помилка', { taskId: ctx.taskId, fieldName, url: targetUrl, error: e.message });
      }
    }
    stats.notFound = (stats.notFound || 0) + 1;
  }

  /**
   * Прямий JSON-режим: витягує записи з масиву JSON-об'єктів без HTML bridge.
   * Поле field.selector трактується як JSON-шлях (підтримує [] нотацію).
   * Якщо selector порожній — використовується ім'я поля як ключ у JSON-об'єкті.
   */
  _extractJsonRecords(items, fields) {
    const records = [];
    for (const item of items) {
      const record = {};
      for (const [name, field] of fields.entries()) {
        const path = field.selector || name; // selector = JSON шлях або ім'я поля
        const raw = resolveJsonPath(item, path);
        if (raw == null) {
          record[name] = '';
          continue;
        }
        if (Array.isArray(raw)) {
          const sep = field.attr || ', '; // attr перевикористовується як роздільник у JSON-режимі
          record[name] = raw
            .map(v => (v !== null && typeof v === 'object') ? JSON.stringify(v) : String(v ?? ''))
            .join(sep);
        } else {
          record[name] = typeof raw === 'object' ? JSON.stringify(raw) : String(raw);
        }
        if (field.transform) {
          const { applyTransform } = require('../../utils/helpers');
          record[name] = applyTransform(record[name], field.transform) ?? '';
        }
      }
      const hasData = Object.values(record).some(v => v !== '');
      if (hasData) records.push(record);
    }
    return records;
  }

  /**
   * Конвертує карту полів із Mongoose (Map або plain object) у стандартний Map.
   *
   * @param {Map|object|null|undefined} fields - Вхідна карта полів
   * @returns {Map<string, object>}
   */
  _resolveFields(fields) {
    if (!fields) return new Map();
    if (fields instanceof Map) return fields;
    return new Map(Object.entries(fields));
  }
}

const instance = new ParserService();
instance.cancel = (taskId) => cancelledTasks.add(String(taskId));
module.exports = instance;
