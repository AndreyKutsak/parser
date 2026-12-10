/**
 * Попередній запит (сесія / CSRF-токен) перед основними запитами задачі.
 *
 * Навіщо: частина сайтів приймає основний запит лише в межах сесії, відкритої звичайним
 * переходом на сторінку, — з одноразовими значеннями з її HTML. Напр. форми на Laravel Livewire
 * (service-market.com.ua/ua/tracking): POST /livewire/update вимагає cookie сесії, CSRF-токен
 * `_token` цієї ж сесії і підписаний «знімок» компонента з атрибута `wire:snapshot`; без них — 419.
 *
 * Як працює:
 *   1. GET на `preRequest.url` тим самим рушієм і проксі, що й основні запити;
 *   2. cookies зі Set-Cookie додаються до cookies задачі;
 *   3. змінні `preRequest.vars` витягуються з HTML (CSS-селектор + атрибут/текст або regex)
 *      і підставляються як `{{pre.назва}}` в URL, заголовки й тіло основних запитів.
 *
 * Конфіг: { enabled?, url, vars: [{ name, selector?, attr?, regex? }] }
 */
const cheerio = require('cheerio');

// Імена змінних — літери будь-якої мови (як і назви полів задач), цифри, _ і -
const PRE_VAR_RE = /\{\{\s*pre\.([\p{L}\p{N}_-]+)\s*\}\}/gu;

const isPreRequestActive = (cfg) => !!(cfg && cfg.url && cfg.enabled !== false);

/** Set-Cookie (рядок або масив) → "k=v; k2=v2". */
const setCookieToHeader = (setCookie) =>
  (Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [])
    .map((c) => String(c).split(';')[0].trim())
    .filter((p) => p.includes('='))
    .join('; ');

/** Зливає Cookie-рядки; однакові імена — перемагає пізніший рядок. */
const mergeCookieStrings = (...strings) => {
  const jar = new Map();
  for (const s of strings) {
    for (const part of String(s || '').split(';')) {
      const p = part.trim();
      const eq = p.indexOf('=');
      if (eq > 0) jar.set(p.slice(0, eq).trim(), p.slice(eq + 1).trim());
    }
  }
  return [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
};

/**
 * Витягує змінні з HTML сторінки. Кидає помилку, якщо якоїсь змінної немає —
 * основний запит без неї все одно не пройде, а так одразу видно, що змінилось на сайті.
 *
 * @param {string}     html  - сирий текст відповіді (по ньому шукає regex без селектора)
 * @param {Array<{name:string, selector?:string, attr?:string, regex?:string}>} vars
 * @param {CheerioAPI} [$]   - уже розібраний документ (інакше розбирається з html)
 * @returns {Record<string,string>}
 */
const extractPreVars = (html, vars = [], $ = null) => {
  if (!$) $ = cheerio.load(html || '');
  const out = {};
  for (const v of vars) {
    if (!v?.name) continue;
    let value = null;
    let where;
    if (v.selector) {
      where = `селектором "${v.selector}"${v.attr ? ` (атрибут ${v.attr})` : ''}`;
      const el = $(v.selector).first();
      if (el.length) value = v.attr ? (el.attr(v.attr) ?? null) : el.text().trim();
      // regex разом із селектором — уточнює значення елемента
      if (value != null && v.regex) {
        const m = String(value).match(new RegExp(v.regex));
        value = m ? (m[1] ?? m[0]) : null;
      }
    } else if (v.regex) {
      where = `regex /${v.regex}/`;
      const m = String(html || '').match(new RegExp(v.regex));
      value = m ? (m[1] ?? m[0]) : null;
    } else {
      throw new Error(`Попередній запит: для змінної "${v.name}" не задано ні селектор, ні regex`);
    }
    if (value == null || value === '') {
      throw new Error(`Попередній запит: змінну "${v.name}" не знайдено за ${where}`);
    }
    out[v.name] = value;
  }
  return out;
};

const hasPreVars = (s) => typeof s === 'string' && /\{\{\s*pre\./.test(s);

/** Підставляє {{pre.x}}; encode — як кодувати значення для конкретного місця. */
const substPre = (str, vars, encode = (x) => x) =>
  String(str).replace(PRE_VAR_RE, (whole, name) =>
    Object.prototype.hasOwnProperty.call(vars, name) ? encode(String(vars[name])) : whole,
  );

const deepSubst = (val, vars) => {
  if (typeof val === 'string') return substPre(val, vars);
  if (Array.isArray(val)) return val.map((x) => deepSubst(x, vars));
  if (val && typeof val === 'object') {
    return Object.fromEntries(Object.entries(val).map(([k, x]) => [k, deepSubst(x, vars)]));
  }
  return val;
};

// Тіло-рядок JSON: значення вставляється всередину лапок, тож екрануємо як JSON-рядок
// (знімок Livewire сам є JSON із лапками). Тіло-об'єкт — підставляємо в листки як є,
// JSON.stringify в рушії заекранує сам.
const jsonEscape = (s) => JSON.stringify(s).slice(1, -1);

const substBody = (body, vars) => {
  if (!body?.data) return body;
  const { format = 'json', data } = body;
  if (typeof data !== 'string') return { ...body, data: deepSubst(data, vars) };
  if (!hasPreVars(data)) return body;
  const encode = format === 'form' ? encodeURIComponent : format === 'raw' ? (x) => x : jsonEscape;
  return { ...body, data: substPre(data, vars, encode) };
};

/**
 * Застосовує змінні попереднього запиту до нормалізованого запиту { url, body, headers, ... }.
 * Решта {{поле}} (шаблони з полів записів) лишаються недоторканими.
 */
const applyPreVars = (req, vars) => {
  if (!req || !vars || !Object.keys(vars).length) return req;
  const headers = req.headers
    ? Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, substPre(v, vars)]))
    : req.headers;
  return {
    ...req,
    url: req.url ? substPre(req.url, vars, encodeURIComponent) : req.url,
    headers,
    body: substBody(req.body, vars),
  };
};

/**
 * Виконує попередній запит.
 *
 * @param {object} cfg          - { url, vars }
 * @param {object} engine       - рушій з fetchPage (статичний)
 * @param {object} fetchOptions - параметри як для основних запитів (проксі, заголовки, cookies, таймаут)
 * @returns {Promise<{ cookies: string, vars: Record<string,string>, status: number }>}
 */
// Тимчасові збої (5xx/429 сайту чи проксі, обрив з'єднання) — повторюємо, а не валимо весь прогін
const isTransient = (err) => {
  const st = err?.response?.status;
  if (st) return st >= 500 || st === 429;
  const code = String(err?.code || '');
  return ['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EAI_AGAIN', 'EPIPE', 'ECONNABORTED'].includes(code) ||
    /socket|timeout|network|tls|aborted/i.test(String(err?.message || ''));
};

const runPreRequest = async (cfg, engine, fetchOptions = {}, { retries = 3, retryDelayMs = 5000 } = {}) => {
  try {
    let res;
    for (let attempt = 0; ; attempt++) {
      try {
        res = await engine.fetchPage(cfg.url, {
          ...fetchOptions,
          method: 'GET',
          body: null,
          jsonPath: null,
          jsonHtmlField: null,
        });
        if (res.status >= 500 || res.status === 429) {
          throw Object.assign(new Error(`Попередній запит: сайт повернув HTTP ${res.status} (${cfg.url})`), { response: { status: res.status } });
        }
        break;
      } catch (e) {
        if (attempt >= retries || !isTransient(e)) throw e;
        await new Promise((r) => setTimeout(r, retryDelayMs * (attempt + 1)));
      }
    }
    const { $, rawBody, status, setCookie } = res;
    if (status >= 400) {
      const cf = /just a moment|cf-chl|challenge-platform/i.test(String(rawBody || ''));
      throw new Error(`Попередній запит: сайт повернув HTTP ${status}${cf ? ' — перевірка Cloudflare «Just a moment...»' : ''} (${cfg.url})`);
    }
    const vars = extractPreVars(rawBody ?? $.html(), cfg.vars || [], $);
    return {
      status,
      vars,
      cookies: mergeCookieStrings(fetchOptions.cookies, setCookieToHeader(setCookie)),
    };
  } catch (err) {
    err.isPreRequest = true; // щоб API відрізняло збій попереднього запиту від основного
    throw err;
  }
};

module.exports = {
  isPreRequestActive,
  runPreRequest,
  extractPreVars,
  applyPreVars,
  mergeCookieStrings,
  setCookieToHeader,
};
