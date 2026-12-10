/**
 * Web Parser Pro — Frontend Application
 * Single-page app powered by vanilla JS
 */

// ── Domain Profiles (localStorage) ───────────────────────────────────────
const DomainProfiles = (() => {
  const KEY = "parser_domain_profiles";
  const load = () => {
    try {
      return JSON.parse(localStorage.getItem(KEY) || "{}");
    } catch {
      return {};
    }
  };
  const save = (profiles) =>
    localStorage.setItem(KEY, JSON.stringify(profiles));

  const getHost = (url) => {
    try {
      return new URL(url).hostname;
    } catch {
      return null;
    }
  };

  const remember = (url, { selectors, pagination, engine, schedule }) => {
    const host = getHost(url);
    if (!host) return;
    const profiles = load();
    profiles[host] = {
      selectors,
      pagination,
      engine,
      schedule,
      savedAt: Date.now(),
    };
    save(profiles);
  };

  const get = (url) => {
    const host = getHost(url);
    return host ? load()[host] : null;
  };

  const list = () => load();

  return { remember, get, list, getHost };
})();

// ── UI helpers ────────────────────────────────────────────────────────────
const UI = (() => {
  let toastTimer = {};

  const toast = (msg, type = "info", duration = 4000) => {
    const container = document.getElementById("toast-container");
    const el = document.createElement("div");
    const icon =
      { success: "✓", error: "✗", warning: "⚠", info: "ℹ" }[type] || "•";
    el.className = `toast ${type}`;
    el.innerHTML = `<span>${icon}</span><span>${msg}</span>`;
    container.appendChild(el);
    setTimeout(() => el.remove(), duration);
  };

  const show = (id) => document.getElementById(id)?.classList.remove("hidden");
  const hide = (id) => document.getElementById(id)?.classList.add("hidden");
  const setHtml = (id, html) => {
    const el = document.getElementById(id);
    if (el) el.innerHTML = html;
  };

  const loading = (btn, state) => {
    if (state) {
      btn.dataset.original = btn.innerHTML;
      btn.innerHTML = '<span class="spinner"></span> Завантаження...';
      btn.disabled = true;
    } else {
      if (btn.dataset.original) btn.innerHTML = btn.dataset.original;
      btn.disabled = false;
    }
  };

  const confirm = (msg) => window.confirm(msg);

  const fmtDate = (d) => (d ? new Date(d).toLocaleString("uk-UA") : "—");
  const fmtDur = (ms) =>
    !ms
      ? "—"
      : ms < 1000
        ? `${ms}ms`
        : ms < 60000
          ? `${(ms / 1000).toFixed(1)}s`
          : `${(ms / 60000).toFixed(1)}m`;
  const statusLabels = {
    idle: "очікує",
    running: "виконується",
    completed: "завершено",
    error: "помилка",
    scheduled: "заплановано",
    active: "активний",
    inactive: "неактивний",
    banned: "заблоковано",
    unchecked: "не перевірено",
  };
  const badge = (status) =>
    `<span class="badge badge-${status}">${statusLabels[status] || status}</span>`;

  return {
    toast,
    show,
    hide,
    setHtml,
    loading,
    confirm,
    fmtDate,
    fmtDur,
    badge,
  };
})();

// ── State ─────────────────────────────────────────────────────────────────
const state = {
  currentPage: "dashboard",
  tasks: [],
  proxies: [],
  selectedTaskId: null,
  taskPage: 1,
  proxyPage: 1,
  editingTask: null,
  fields: [], // list-level field rows
  detailFields: [], // detail-page field rows
  requests: [], // multi-request list
  rules: [], // processing rules
  currentTask: null, // task loaded on results page
  results: [],
  exportFieldConfig: null,
  currentSubTask: { taskId: null, subTaskId: null }, // for history export
};

// ── Navigation ────────────────────────────────────────────────────────────
const navigate = (page) => {
  state.currentPage = page;

  document.querySelectorAll(".nav-item").forEach((el) => {
    el.classList.toggle("active", el.dataset.page === page);
  });

  document.querySelectorAll(".page").forEach((el) => {
    el.classList.toggle("hidden", el.id !== `page-${page}`);
  });

  const loaders = {
    dashboard: loadDashboard,
    tasks: loadTasks,
    proxies: loadProxies,
    results: loadResults,
    monitor: loadMonitor,
    errors: loadErrors,
    "site-auths": loadSiteAuths,
    api: loadApiPage,
  };
  loaders[page]?.();
};

// ── Auth ──────────────────────────────────────────────────────────────────
const Auth = (() => {
  const init = async () => {
    const token = API.getToken();
    if (!token) {
      showLogin();
      return;
    }

    try {
      const { user } = await API.auth.me();
      document.getElementById("user-name").textContent = user.username;
      UI.hide("login-screen");
    } catch {
      API.clearToken();
      showLogin();
    }
  };

  const showLogin = () => UI.show("login-screen");

  const login = async (e) => {
    e.preventDefault();
    const btn = e.submitter;
    UI.loading(btn, true);
    try {
      const email = document.getElementById("login-email").value;
      const password = document.getElementById("login-password").value;
      const { token, user } = await API.auth.login({ email, password });
      API.setToken(token);
      document.getElementById("user-name").textContent = user.username;
      UI.hide("login-screen");
      navigate("dashboard");
      UI.toast(`З поверненням, ${user.username}!`, "success");
    } catch (err) {
      UI.toast(err.message, "error");
    } finally {
      UI.loading(btn, false);
    }
  };

  const register = async (e) => {
    e.preventDefault();
    const btn = e.submitter;
    UI.loading(btn, true);
    try {
      const username = document.getElementById("reg-username").value;
      const email = document.getElementById("reg-email").value;
      const password = document.getElementById("reg-password").value;
      const { token, user } = await API.auth.register({
        username,
        email,
        password,
      });
      API.setToken(token);
      document.getElementById("user-name").textContent = user.username;
      UI.hide("login-screen");
      navigate("dashboard");
      UI.toast(`Акаунт створено! Вітаємо, ${user.username}`, "success");
    } catch (err) {
      UI.toast(err.message, "error");
    } finally {
      UI.loading(btn, false);
    }
  };

  const logout = () => {
    API.clearToken();
    showLogin();
    UI.toast("Вихід виконано", "info");
  };

  return { init, login, register, logout };
})();

// ── Dashboard ─────────────────────────────────────────────────────────────
const loadDashboard = async () => {
  try {
    const [tasksData, proxyStats, queueData] = await Promise.allSettled([
      API.tasks.list({ limit: 100 }),
      API.proxies.stats(),
      API.tasks.queueStats(),
    ]);

    const tasks = tasksData.value?.items || [];
    const proxy = proxyStats.value || {};
    const queue = queueData.value?.queue || {};

    const running = tasks.filter((t) => t.status === "running").length;
    const scheduled = tasks.filter((t) => t.schedule?.enabled).length;
    const totalRecs = tasks.reduce(
      (s, t) => s + (t.stats?.totalRecords || 0),
      0,
    );

    UI.setHtml("stat-total-tasks", tasks.length);
    UI.setHtml("stat-running", running);
    UI.setHtml("stat-scheduled", scheduled);
    UI.setHtml("stat-total-records", totalRecs.toLocaleString());
    UI.setHtml("stat-proxies", proxy.byStatus?.active || 0);
    UI.setHtml("stat-queue", queue.active || 0);

    // Recent tasks table
    const rows = tasks
      .slice(0, 10)
      .map(
        (t) => `
      <tr>
        <td><strong>${escHtml(t.name)}</strong></td>
        <td>${UI.badge(t.status)}</td>
        <td>${(t.stats?.totalRecords || 0).toLocaleString()}</td>
        ${
          // Під час виконання — старт поточного прогону і скільки він уже триває,
          // а не дані попереднього (stats.* оновлюються лише в кінці прогону)
          t.status === "running" && t.schedule?.lastRun
            ? `<td>${UI.fmtDate(t.schedule.lastRun)}</td>
        <td>${UI.fmtDur(Date.now() - new Date(t.schedule.lastRun).getTime())}</td>`
            : `<td>${UI.fmtDate(t.stats?.lastRun || t.schedule?.lastRun || t.updatedAt)}</td>
        <td>${UI.fmtDur(t.stats?.lastDuration)}</td>`
        }
        <td>
          ${
            t.status === "running"
              ? `<button class="btn btn-sm btn-danger" onclick="stopTask('${t._id}')">■ Стоп</button>
                 <button class="btn btn-sm btn-ghost" onclick="openMonitor('${t._id}','${t.name.replace(/'/g, "\\'")}')">◉ Монітор</button>`
              : `<button class="btn btn-sm btn-primary" onclick="runTask('${t._id}')">▶ Запустити</button>`
          }
          <button class="btn btn-sm btn-ghost" onclick="showRunLog('${t._id}')">Лог</button>
        </td>
      </tr>
    `,
      )
      .join("");

    UI.setHtml(
      "dashboard-tasks",
      rows ||
        '<tr><td colspan="6" style="text-align:center;color:#94a3b8">Задач ще немає</td></tr>',
    );
  } catch (err) {
    UI.toast("Помилка завантаження дашборду: " + err.message, "error");
  }
};

// ── Monitor ───────────────────────────────────────────────────────────────

let _monitorRefreshTimer = null;
let _monitorCountdownTimer = null;

/** Format seconds as "2г 15хв 30с" */
const fmtCountdown = (sec) => {
  if (sec <= 0)
    return '<span style="color:var(--warning)">Очікує запуску…</span>';
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const parts = [];
  if (h) parts.push(`${h}г`);
  if (m || h) parts.push(`${m}хв`);
  parts.push(`${s}с`);
  return parts.join(" ");
};

const renderMonitorTask = (t, extra = "") => `
  <div class="flex-gap" style="padding:10px 16px;border-bottom:1px solid var(--border);align-items:center;gap:12px">
    <div style="flex:1;min-width:0">
      <div style="font-weight:500;font-size:13px">${escHtml(t.name)}</div>
      <div style="font-size:11px;color:var(--text-2);margin-top:2px">${escHtml((t.url || "").slice(0, 60))}</div>
    </div>
    ${extra}
    <div style="display:flex;gap:6px;flex-shrink:0">
      ${
        t.status === "running"
          ? `<button class="btn btn-xs btn-ghost" onclick="openMonitor('${t._id}','${escHtml(t.name.replace(/'/g, "\\'"))}')">◉ Монітор</button>
           <button class="btn btn-xs btn-danger" onclick="stopTask('${t._id}')">■ Стоп</button>`
          : t.status === "paused"
            ? `<button class="btn btn-xs btn-primary" onclick="resumeTask('${t._id}')">▶ Продовжити</button>
             <button class="btn btn-xs btn-danger" onclick="stopTask('${t._id}')">■ Стоп</button>`
            : `<button class="btn btn-xs btn-primary" onclick="runTask('${t._id}')">▶ Запустити</button>`
      }
    </div>
  </div>`;

const loadMonitor = async () => {
  clearInterval(_monitorRefreshTimer);
  clearInterval(_monitorCountdownTimer);

  try {
    const data = await API.monitor.get();
    const { runningTasks, pausedTasks, scheduledTasks, activeSubtasks, memory, system } = data;

    // Process memory
    const fmtMB = (bytes) => (bytes ? (bytes / 1024 / 1024).toFixed(0) : "—");
    if (system) {
      const usedPct = (
        ((system.totalMem - system.freeMem) / system.totalMem) *
        100
      ).toFixed(0);
      UI.setHtml(
        "monitor-system-mem",
        `Хост: ${fmtMB(system.totalMem - system.freeMem)} / ${fmtMB(system.totalMem)} МБ (${usedPct}%)`,
      );
    }
    UI.setHtml(
      "monitor-memory",
      memory?.length
        ? memory
            .map((m) => {
              const limit = m.restartLimitBytes || m.heapLimitBytes;
              const pct = limit ? Math.min(100, Math.round((m.rss / limit) * 100)) : null;
              const barColor =
                pct == null ? "var(--border)" : pct >= 90 ? "var(--danger)" : pct >= 70 ? "var(--warning)" : "var(--success)";
              return `
            <div style="padding:10px 16px;border-bottom:1px solid var(--border)">
              <div class="flex-gap" style="align-items:center;gap:8px;margin-bottom:6px">
                <div style="font-weight:500;font-size:13px">${escHtml(m.name)}</div>
                <div style="font-size:11px;color:var(--text-2)">pid ${m.pid}</div>
                <div style="margin-left:auto;font-size:12px;font-weight:600">
                  ${fmtMB(m.rss)} МБ${limit ? ` / ${fmtMB(limit)} МБ` : ""}
                </div>
              </div>
              <div style="height:6px;border-radius:3px;background:var(--bg-2,#eee);overflow:hidden">
                <div style="height:100%;width:${pct ?? 0}%;background:${barColor}"></div>
              </div>
              <div style="font-size:11px;color:var(--text-2);margin-top:4px">
                heap: ${fmtMB(m.heapUsed)} / ${fmtMB(m.heapTotal)} МБ
              </div>
            </div>`;
            })
            .join("")
        : '<div class="empty-state" style="padding:16px">Немає даних</div>',
    );

    // Running
    UI.setHtml("monitor-running-count", runningTasks.length);
    UI.setHtml(
      "monitor-running",
      runningTasks.length
        ? runningTasks
            .map((t) =>
              renderMonitorTask(
                t,
                `<span class="badge badge-warning" style="flex-shrink:0">▶ виконується</span>`,
              ),
            )
            .join("")
        : '<div class="empty-state" style="padding:16px">Немає активних задач</div>',
    );

    // Paused
    UI.setHtml("monitor-paused-count", pausedTasks.length);
    UI.setHtml(
      "monitor-paused",
      pausedTasks.length
        ? pausedTasks
            .map((t) =>
              renderMonitorTask(
                t,
                `<span class="badge badge-idle" style="flex-shrink:0">⏸ пауза</span>`,
              ),
            )
            .join("")
        : '<div class="empty-state" style="padding:16px">Немає призупинених</div>',
    );

    // Scheduled — render with countdown placeholders
    UI.setHtml("monitor-scheduled-count", scheduledTasks.length);
    UI.setHtml(
      "monitor-scheduled",
      scheduledTasks.length
        ? scheduledTasks
            .map((t) => {
              const nextRunTs = t.schedule?.nextRun
                ? new Date(t.schedule.nextRun).getTime()
                : null;
              return `
            <div class="flex-gap" style="padding:10px 16px;border-bottom:1px solid var(--border);align-items:center;gap:12px">
              <div style="flex:1;min-width:0">
                <div style="font-weight:500;font-size:13px">${escHtml(t.name)}</div>
                <div style="font-size:11px;color:var(--text-2);margin-top:2px">
                  cron: <span class="code">${escHtml(t.schedule?.cron || "")}</span>
                </div>
              </div>
              <div style="text-align:right;flex-shrink:0;font-size:12px">
                <div style="color:var(--text-2)">Запуск через</div>
                <div class="monitor-countdown" data-next="${nextRunTs || 0}" style="font-weight:600;color:var(--primary)">—</div>
              </div>
              <button class="btn btn-xs btn-primary" onclick="runTask('${t._id}')">▶ Зараз</button>
            </div>`;
            })
            .join("")
        : '<div class="empty-state" style="padding:16px">Немає запланованих задач</div>',
    );

    // Active subtasks
    UI.setHtml("monitor-subtasks-count", activeSubtasks.length);
    UI.setHtml(
      "monitor-subtasks",
      activeSubtasks.length
        ? activeSubtasks
            .map((st) => {
              const nextRunTs = st.schedule?.nextRun
                ? new Date(st.schedule.nextRun).getTime()
                : null;
              const statusCls =
                st.status === "running"
                  ? "warning"
                  : st.status === "error"
                    ? "danger"
                    : "success";
              return `
            <div class="flex-gap" style="padding:10px 16px;border-bottom:1px solid var(--border);align-items:center;gap:12px">
              <div style="flex:1;min-width:0">
                <div style="font-size:12px;word-break:break-all">${escHtml((st.url || "").slice(0, 80))}</div>
                <div style="font-size:11px;color:var(--text-2);margin-top:2px">
                  Запусків: ${st.totalRuns} · Змін: ${st.changedRuns}
                </div>
              </div>
              <span class="badge badge-${statusCls}" style="flex-shrink:0">${st.status}</span>
              <div style="text-align:right;flex-shrink:0;font-size:12px;min-width:90px">
                <div style="color:var(--text-2)">Запуск через</div>
                <div class="monitor-countdown" data-next="${nextRunTs || 0}" style="font-weight:600;color:var(--primary)">—</div>
              </div>
              <button class="btn btn-xs btn-ghost" onclick="runSubTaskNow('${st.parentTaskId}','${st._id}',this)">▶</button>
            </div>`;
            })
            .join("")
        : '<div class="empty-state" style="padding:16px">Немає активних підзадач</div>',
    );

    // Live countdown ticker
    const tickCountdowns = () => {
      const now = Date.now();
      document
        .querySelectorAll("#page-monitor .monitor-countdown")
        .forEach((el) => {
          const next = parseInt(el.dataset.next);
          if (!next) {
            el.innerHTML = "—";
            return;
          }
          el.innerHTML = fmtCountdown(
            Math.max(0, Math.round((next - now) / 1000)),
          );
        });
    };
    tickCountdowns();
    _monitorCountdownTimer = setInterval(tickCountdowns, 1000);

    // Auto-refresh data every 15s
    _monitorRefreshTimer = setInterval(() => {
      if (
        document.getElementById("page-monitor")?.classList.contains("hidden")
      ) {
        clearInterval(_monitorRefreshTimer);
        clearInterval(_monitorCountdownTimer);
        return;
      }
      loadMonitor();
    }, 15000);
  } catch (err) {
    UI.toast("Помилка завантаження монітора: " + err.message, "error");
  }
};

// ── Server errors ─────────────────────────────────────────────────────────

let _errorsRefreshTimer = null;
const _openErrorGroups = new Set();

const fmtAgo = (d) => {
  const sec = Math.max(0, Math.round((Date.now() - new Date(d).getTime()) / 1000));
  if (sec < 60) return `${sec}с тому`;
  if (sec < 3600) return `${Math.floor(sec / 60)}хв тому`;
  if (sec < 86400) return `${Math.floor(sec / 3600)}г тому`;
  return `${Math.floor(sec / 86400)}д тому`;
};

/** Короткий опис з meta: що саме впало (taskId, шлях запиту, текст помилки). */
const errorContext = (meta) => {
  if (!meta) return "";
  const parts = [];
  if (meta.url) parts.push(meta.url);
  if (meta.ip) parts.push(`IP ${meta.ip}`);
  if (meta.engine) parts.push(meta.engine);
  if (meta.proxy) parts.push(`проксі ${meta.proxy}`);
  if (meta.method && meta.path) parts.push(`${meta.method} ${meta.path}`);
  if (meta.status) parts.push(`HTTP ${meta.status}`);
  if (meta.taskId) parts.push(`task ${meta.taskId}`);
  const err = meta.error || meta.reason || meta.message;
  if (err) parts.push(String(err).split("\n")[0]);
  return parts.join(" · ");
};

const updateErrorsBadge = (summary) => {
  const el = document.getElementById("nav-errors-badge");
  if (!el || !summary) return;
  el.textContent = summary.h24 > 999 ? "999+" : summary.h24;
  const k = summary.byKind || {};
  el.title =
    `Подій за 24 години: ${summary.h24}\n` +
    `сервер: ${k.server?.h24 ?? 0} · сайти: ${k.site?.h24 ?? 0} · наш API: ${k.api?.h24 ?? 0}`;
  el.classList.toggle("hidden", !summary.h24);
};

/** Оновлює бейдж у меню раз на хвилину (лише коли користувач залогінений). */
const startErrorsBadge = () => {
  const tick = () => {
    if (!API.getToken()) return;
    API.errors.summary().then((d) => updateErrorsBadge(d.summary)).catch(() => {});
  };
  tick();
  setInterval(tick, 60000);
};

let _errorsDomain = "";

const ERROR_KIND_BADGES = {
  server: '<span class="badge badge-error" style="flex-shrink:0">сервер</span>',
  site: '<span class="badge badge-warning" style="flex-shrink:0">сайт</span>',
  api: '<span class="badge badge-running" style="flex-shrink:0">наш API</span>',
};

/** Колір чипа коду: 403/429 — блокування (червоний), 5xx/мережа — жовтий, решта 4xx — сірий. */
const errorCodeChip = (code, count) => {
  const c = String(code || "?");
  const cls = c === "403" || c === "429" ? "badge-error" : /^4/.test(c) ? "badge-idle" : "badge-warning";
  return `<span class="badge ${cls}" style="margin:2px">${escHtml(c)} × ${count.toLocaleString()}</span>`;
};

const setErrorsKind = (kind) => {
  const sel = document.getElementById("errors-kind");
  if (sel) sel.value = kind;
  _errorsDomain = "";
  loadErrors();
};

const setErrorsDomain = (domain) => {
  _errorsDomain = domain;
  const sel = document.getElementById("errors-kind");
  if (sel && domain) sel.value = "site";
  loadErrors();
  document.getElementById("errors-list")?.scrollIntoView({ behavior: "smooth", block: "start" });
};

const loadErrorSites = async (period) => {
  try {
    const { sites } = await API.errors.sites({ period });
    UI.setHtml("errors-sites-count", sites.length);
    UI.setHtml(
      "errors-sites",
      sites.length
        ? `<div style="overflow-x:auto"><table style="width:100%;border-collapse:collapse;font-size:13px">
            <thead><tr style="text-align:left;color:var(--text-2);font-size:12px">
              <th style="padding:8px 16px">Сайт</th><th style="padding:8px">Помилок</th>
              <th style="padding:8px">Коди</th><th style="padding:8px 16px">Остання</th>
            </tr></thead>
            <tbody>${sites
              .map((s) => {
                const blocked = s.codes.some((c) => c.code === "403" || c.code === "429");
                return `<tr style="border-top:1px solid var(--border);cursor:pointer" onclick="setErrorsDomain('${escHtml(s.domain).replace(/'/g, "\\'")}')" title="Показати помилки цього сайту">
                  <td style="padding:8px 16px;font-weight:500;word-break:break-all">${blocked ? "⛔ " : ""}${escHtml(s.domain)}</td>
                  <td style="padding:8px;font-weight:600">${s.total.toLocaleString()}</td>
                  <td style="padding:8px">${s.codes.map((c) => errorCodeChip(c.code, c.count)).join("")}</td>
                  <td style="padding:8px 16px;white-space:nowrap" title="${UI.fmtDate(s.lastAt)}">${fmtAgo(s.lastAt)}</td>
                </tr>`;
              })
              .join("")}</tbody></table></div>`
        : '<div class="empty-state" style="padding:16px">Сайти не повертали помилок за цей період</div>',
    );
  } catch (err) {
    UI.setHtml("errors-sites", `<div class="empty-state" style="padding:16px;color:var(--danger)">${escHtml(err.message)}</div>`);
  }
};

const loadErrors = async () => {
  clearInterval(_errorsRefreshTimer);
  const period = document.getElementById("errors-period")?.value || "24h";
  const kind = document.getElementById("errors-kind")?.value || "";
  const proc = document.getElementById("errors-process")?.value || "";
  const q = document.getElementById("errors-search")?.value.trim() || "";

  loadErrorSites(period);

  UI.setHtml(
    "errors-domain-filter",
    _errorsDomain
      ? `<span class="badge badge-warning">сайт: ${escHtml(_errorsDomain)}
           <a href="#" style="margin-left:4px;color:inherit" onclick="event.preventDefault(); setErrorsDomain('')">✕</a></span>`
      : "",
  );

  try {
    const params = { period };
    if (kind) params.kind = kind;
    if (proc) params.process = proc;
    if (q) params.q = q;
    if (_errorsDomain) params.domain = _errorsDomain;
    const { summary, processes, groups } = await API.errors.list(params);

    UI.setHtml("errors-stat-server", summary.byKind.server.h24.toLocaleString());
    UI.setHtml("errors-stat-site", summary.byKind.site.h24.toLocaleString());
    UI.setHtml("errors-stat-api", summary.byKind.api.h24.toLocaleString());
    UI.setHtml("errors-stat-d7", summary.d7.toLocaleString());
    updateErrorsBadge(summary);

    const sel = document.getElementById("errors-process");
    if (sel) {
      sel.innerHTML =
        '<option value="">Усі процеси</option>' +
        processes.map((p) => `<option value="${escHtml(p)}">${escHtml(p)}</option>`).join("");
      sel.value = processes.includes(proc) ? proc : "";
    }

    UI.setHtml("errors-groups-count", groups.length);
    UI.setHtml(
      "errors-list",
      groups.length
        ? groups
            .map((g) => {
              const ctx = errorContext(g.lastSample?.meta);
              return `
          <div style="border-bottom:1px solid var(--border)">
            <div class="flex-gap" style="padding:10px 16px;align-items:flex-start;gap:12px;cursor:pointer"
                 onclick="toggleErrorGroup('${g.fingerprint}')">
              <span class="badge badge-error" style="flex-shrink:0;min-width:44px;text-align:center" title="Кількість за період">×${g.count.toLocaleString()}</span>
              ${ERROR_KIND_BADGES[g.kind] || ""}
              <div style="flex:1;min-width:0">
                <div style="font-weight:500;font-size:13px;word-break:break-word">${escHtml(g.message || "(без повідомлення)")}</div>
                ${ctx ? `<div style="font-size:12px;color:var(--text-2);margin-top:2px;word-break:break-word">${escHtml(ctx.slice(0, 300))}</div>` : ""}
                <div style="font-size:11px;color:var(--text-2);margin-top:4px">
                  ${g.processes.map((p) => `<span class="code">${escHtml(p)}</span>`).join(" ")}
                  · остання: <b title="${UI.fmtDate(g.lastAt)}">${fmtAgo(g.lastAt)}</b>
                  · перша: ${UI.fmtDate(g.firstAt)}
                </div>
              </div>
              <button class="btn btn-xs btn-ghost" style="flex-shrink:0" title="Позначити як розібрану (видалити групу)"
                      onclick="event.stopPropagation(); removeErrorGroup('${g.fingerprint}')">✓ Розібрано</button>
            </div>
            <div id="error-details-${g.fingerprint}" class="${_openErrorGroups.has(g.fingerprint) ? "" : "hidden"}"
                 style="padding:0 16px 12px 72px"></div>
          </div>`;
            })
            .join("")
        : '<div class="empty-state" style="padding:16px">Помилок за цей період немає 🎉</div>',
    );

    // Перезавантажити деталі груп, які користувач тримав відкритими
    [..._openErrorGroups].forEach((fp) =>
      groups.some((g) => g.fingerprint === fp) ? loadErrorDetails(fp) : _openErrorGroups.delete(fp),
    );

    _errorsRefreshTimer = setInterval(() => {
      if (document.getElementById("page-errors")?.classList.contains("hidden")) {
        clearInterval(_errorsRefreshTimer);
        return;
      }
      loadErrors();
    }, 30000);
  } catch (err) {
    UI.toast("Помилка завантаження списку помилок: " + err.message, "error");
  }
};

const toggleErrorGroup = (fp) => {
  const el = document.getElementById(`error-details-${fp}`);
  if (!el) return;
  if (_openErrorGroups.has(fp)) {
    _openErrorGroups.delete(fp);
    el.classList.add("hidden");
  } else {
    _openErrorGroups.add(fp);
    el.classList.remove("hidden");
    loadErrorDetails(fp);
  }
};

const loadErrorDetails = async (fp) => {
  const el = document.getElementById(`error-details-${fp}`);
  if (!el) return;
  if (!el.innerHTML) el.innerHTML = '<div style="font-size:12px;color:var(--text-2)">Завантаження…</div>';
  try {
    const d = await API.errors.get(fp);

    // Погодинна гістограма за 7 днів (сумуємо процеси)
    const byHour = new Map();
    d.hourly.forEach((h) => byHour.set(h.hour, (byHour.get(h.hour) || 0) + h.count));
    const hours = [...byHour.entries()].sort((a, b) => new Date(a[0]) - new Date(b[0]));
    const max = Math.max(1, ...hours.map(([, c]) => c));
    const chart = hours.length
      ? `<div style="font-size:11px;color:var(--text-2);margin-bottom:4px">Розподіл за годинами (7 днів), всього ${d.count.toLocaleString()}</div>
         <div style="display:flex;align-items:flex-end;gap:2px;height:40px;margin-bottom:12px">
           ${hours
             .map(
               ([h, c]) =>
                 `<div title="${UI.fmtDate(h)}: ${c}" style="width:6px;height:${Math.max(3, Math.round((c / max) * 40))}px;background:var(--danger);border-radius:1px"></div>`,
             )
             .join("")}
         </div>`
      : "";

    const samples = d.samples
      .map((s) => {
        const meta = s.meta ? JSON.stringify(s.meta, null, 2) : "";
        return `
        <div style="border:1px solid var(--border);border-radius:6px;padding:8px 10px;margin-bottom:8px">
          <div style="font-size:11px;color:var(--text-2);margin-bottom:4px">
            ${UI.fmtDate(s.at)} · <span class="code">${escHtml(s.process)}</span>
          </div>
          <div style="font-size:12px;font-weight:500;white-space:pre-wrap;word-break:break-word">${escHtml(s.message || "")}</div>
          ${meta ? `<pre style="font-size:11px;margin:6px 0 0;white-space:pre-wrap;word-break:break-word;max-height:240px;overflow:auto">${escHtml(meta)}</pre>` : ""}
          ${s.stack ? `<details style="margin-top:6px"><summary style="font-size:11px;cursor:pointer;color:var(--text-2)">Stack trace</summary><pre style="font-size:11px;white-space:pre-wrap;word-break:break-word;max-height:300px;overflow:auto">${escHtml(s.stack)}</pre></details>` : ""}
        </div>`;
      })
      .join("");

    el.innerHTML = chart + `<div style="font-size:11px;color:var(--text-2);margin-bottom:6px">Останні випадки</div>` + samples;
  } catch (err) {
    el.innerHTML = `<div style="font-size:12px;color:var(--danger)">Не вдалося завантажити: ${escHtml(err.message)}</div>`;
  }
};

const removeErrorGroup = async (fp) => {
  try {
    await API.errors.remove(fp);
    _openErrorGroups.delete(fp);
    loadErrors();
  } catch (err) {
    UI.toast("Не вдалося видалити: " + err.message, "error");
  }
};

const clearAllErrors = async () => {
  const kind = document.getElementById("errors-kind")?.value || "";
  let label = { server: "помилки сервера", site: "помилки сайтів", api: "відмови API" }[kind] || "усі збережені помилки";
  if (_errorsDomain) label = `помилки сайту ${_errorsDomain}`;
  if (!UI.confirm(`Видалити ${label}?`)) return;
  try {
    const params = {};
    if (kind) params.kind = kind;
    if (_errorsDomain) params.domain = _errorsDomain;
    const { deleted } = await API.errors.clear(params);
    _errorsDomain = "";
    UI.toast(`Видалено записів: ${deleted}`, "success");
    _openErrorGroups.clear();
    loadErrors();
  } catch (err) {
    UI.toast("Не вдалося очистити: " + err.message, "error");
  }
};

// ── Tasks ─────────────────────────────────────────────────────────────────
const loadTasks = async () => {
  try {
    const data = await API.tasks.list({ page: state.taskPage, limit: 100 });
    state.tasks = data.items;
    renderTasksTable(data);
  } catch (err) {
    UI.toast("Не вдалося завантажити задачі: " + err.message, "error");
  }
};

const renderTasksTable = ({ items, total, page, pages }) => {
  const rows = items
    .map(
      (t) => `
    <tr>
      <td><strong>${escHtml(t.name)}</strong><br><small class="code">${escHtml((t.url || "").slice(0, 50))}</small></td>
      <td>${UI.badge(t.status)}</td>
      <td>${t.engine}</td>
      <td>${(t.stats?.totalRecords || 0).toLocaleString()}</td>
      <td>${t.schedule?.enabled ? `<span class="code">${t.schedule.cron}</span>` : "—"}</td>
      <td>${UI.fmtDate(t.updatedAt)}</td>
      <td>
        <div class="flex-gap">
          ${
            t.status === "running"
              ? `<button class="btn btn-xs btn-danger" onclick="stopTask('${t._id}')">■ Стоп</button>
                 <button class="btn btn-xs btn-ghost" onclick="openMonitor('${t._id}','${t.name.replace(/'/g, "\\'")}')">◉</button>`
              : `<button class="btn btn-xs btn-primary" onclick="runTask('${t._id}')">▶</button>`
          }
          <button class="btn btn-xs btn-ghost"   onclick="viewResults('${t._id}')">Результати</button>
          <button class="btn btn-xs btn-ghost"   onclick="showRunLog('${t._id}')">Лог</button>
          <button class="btn btn-xs btn-ghost"   onclick="editTask('${t._id}')">Редагувати</button>
          <button class="btn btn-xs btn-danger"  onclick="deleteTask('${t._id}')">✕</button>
        </div>
      </td>
    </tr>
  `,
    )
    .join("");

  UI.setHtml(
    "tasks-tbody",
    rows ||
      '<tr><td colspan="7" style="text-align:center;color:#94a3b8;padding:40px">Задач ще немає. Натисніть «Нова задача» для початку.</td></tr>',
  );
  UI.setHtml("tasks-count", `${total} задач`);
  renderPagination("tasks-pagination", page, pages, (p) => {
    state.taskPage = p;
    loadTasks();
  });
};

const runTask = async (id) => {
  // Get name from state before anything else
  const task = state.tasks?.find((t) => String(t._id) === String(id));
  const name = task?.name || "";
  // Open monitor BEFORE the API call so it's visible immediately
  // (when Redis is unavailable tasks run synchronously — the API only returns after parse finishes)
  LiveMonitor.open(id, name);
  try {
    await API.tasks.run(id);
    UI.toast("Задачу запущено!", "success");
    setTimeout(loadTasks, 1000);
  } catch (err) {
    LiveMonitor.close();
    document.getElementById("live-monitor-modal")?.classList.remove("open");
    UI.toast(err.message, "error");
  }
};

const openMonitor = (id, name) => {
  LiveMonitor.open(id, name);
};

const stopTask = async (id) => {
  try {
    await API.tasks.stop(id);
    UI.toast("Сигнал зупинки надіслано", "info");
    setTimeout(loadTasks, 1500);
  } catch (err) {
    UI.toast(err.message, "error");
  }
};

const resumeTask = async (id) => {
  try {
    await API.tasks.resume(id);
    UI.toast("Задачу відновлено", "success");
    setTimeout(loadMonitor, 800);
  } catch (err) {
    UI.toast(err.message, "error");
  }
};

const deleteTask = async (id) => {
  if (!UI.confirm("Видалити цю задачу та всі її результати?")) return;
  try {
    await API.tasks.delete(id);
    UI.toast("Задачу видалено", "success");
    loadTasks();
  } catch (err) {
    UI.toast(err.message, "error");
  }
};

const editTask = async (id) => {
  try {
    const { task } = await API.tasks.get(id);
    state.editingTask = task;
    openTaskModal(task);
  } catch (err) {
    UI.toast(err.message, "error");
  }
};

const viewResults = (taskId) => {
  state.selectedTaskId = taskId;
  navigate("results");
};

const triggerExportDownload = async (fmt) => {
  if (!state.selectedTaskId) return;
  try {
    const params = getExportParams();
    const { blob, filename } = await API.results.exportFile(
      state.selectedTaskId,
      fmt,
      undefined,
      params,
    );
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  } catch (err) {
    UI.toast("Помилка експорту: " + err.message, "error");
  }
};

// ── Task Modal ────────────────────────────────────────────────────────────
// Змінні попереднього запиту ↔ текст у формі, рядок на змінну:
//   "назва | CSS-селектор | атрибут"  або  "назва | re: регулярний вираз"
// (regex може містити «|», тому все після «re:» — це regex)
const parsePreVars = (text) =>
  String(text || "")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((line) => {
      const bar = line.indexOf("|");
      if (bar === -1) return null;
      const name = line.slice(0, bar).trim();
      let rest = line.slice(bar + 1);
      let regex = null;
      const reIdx = rest.search(/(^|\|)\s*re:/);
      if (reIdx !== -1) {
        regex = rest.slice(reIdx).replace(/^\|?\s*re:/, "").trim() || null;
        rest = rest.slice(0, reIdx);
      }
      const [selector = "", attr = ""] = rest.split("|").map((s) => s.trim());
      return { name, selector: selector || null, attr: attr || null, regex };
    })
    .filter((v) => v && v.name && (v.selector || v.regex));

const formatPreVars = (vars) =>
  (Array.isArray(vars) ? vars : [])
    .map((v) =>
      [
        v.name,
        v.selector || null,
        v.selector && v.attr ? v.attr : null,
        v.regex ? `re: ${v.regex}` : null,
      ]
        .filter(Boolean)
        .join(" | "),
    )
    .join("\n");

const openTaskModal = (task = null) => {
  state.editingTask = task;
  state.fields = [];
  state.parsedFieldNames = [];
  state.rules = [];

  document.getElementById("task-modal-title").textContent = task
    ? "Редагувати задачу"
    : "Нова задача";

  // Populate form
  const f = (id, val = "") => {
    const el = document.getElementById(id);
    if (el) el.value = val;
  };
  f("tf-name", task?.name || "");
  f("tf-url", task?.url || "");
  f("tf-engine", task?.engine || "static");
  f("tf-item-sel", task?.selectors?.item || "");
  f("tf-key-field", task?.selectors?.keyField || "");
  f("tf-timeout", task?.options?.timeout || 30000);
  f("tf-retries", task?.options?.retries || 3);
  f("tf-delay", task?.options?.delay || 1000);
  f("tf-follow-delay", task?.options?.followDelay || 0);
  f("tf-detail-concurrency", task?.options?.detailConcurrency || 3);
  f("tf-request-concurrency", task?.options?.requestConcurrency || "");
  f("tf-cron", task?.schedule?.cron || "");
  document.getElementById("tf-schedule-enabled").checked =
    task?.schedule?.enabled || false;
  document.getElementById("tf-proxy-enabled").checked =
    task?.proxy?.enabled || false;
  {
    const pr = document.getElementById("tf-proxy-per-request");
    if (pr) pr.checked = !!task?.proxy?.perRequest;
  }
  populateProxyChoice(task?.proxy || {});
  Parallel.fill(task?.proxy?.parallel || {});
  toggleProxyChoice();
  {
    // Режим підрахунку замовлень за день
    const oc = task?.options?.orderCount || {};
    document.getElementById("tf-oc-enabled").checked = !!oc.enabled;
    document.getElementById("tf-oc-options").style.display = oc.enabled ? "block" : "none";
    f("tf-oc-url", oc.url || "");
    f("tf-oc-method", oc.method || "GET");
    f("tf-oc-headers", oc.headers && Object.keys(oc.headers).length ? JSON.stringify(oc.headers) : "");
    f("tf-oc-body", oc.body?.data ? (typeof oc.body.data === "string" ? oc.body.data : JSON.stringify(oc.body.data)) : "");
    f("tf-oc-date-selector", oc.dateSelector || "");
    f("tf-oc-date-attr", oc.dateAttr || "");
    f("tf-oc-date-regex", oc.dateRegex || "");
    f("tf-oc-date-json-path", oc.dateJsonPath || "");
    f("tf-oc-notfound", oc.notFoundPattern || "");
    f("tf-oc-ratelimit", oc.rateLimitPattern || "");
    f("tf-oc-anchor", oc.anchorId || "");
    f("tf-oc-minid", oc.minId || "");
    f("tf-oc-dates", Array.isArray(oc.dates) && oc.dates.length ? oc.dates.join(", ") : "today");
    f("tf-oc-max-probes", oc.maxProbes ?? 400);
    f("tf-oc-nudge", oc.nudgeSpan ?? 8);
    document.getElementById("tf-oc-details").checked = !!oc.collectDetails;
    f("tf-oc-item-fields", Array.isArray(oc.itemFields) ? oc.itemFields.join(", ") : "");
    f("tf-oc-mode", oc.mode || "range");
    f("tf-oc-last-id", oc.lastOrderId ?? "");
    toggleOrderCountMode();
    f("tf-oc-pause-min", oc.pauseMin ?? "");
    f("tf-oc-pause-max", oc.pauseMax ?? "");
  }
  document.getElementById("tf-crawl-enabled").checked =
    task?.options?.crawl?.enabled || false;
  document.getElementById("tf-crawl-options").style.display = task?.options
    ?.crawl?.enabled
    ? "block"
    : "none";
  f("tf-crawl-url-template", task?.options?.crawl?.urlTemplate ?? "");
  f("tf-crawl-json-path", task?.options?.crawl?.jsonPath ?? "");
  f("tf-crawl-selector", task?.options?.crawl?.selector ?? "a[href]");
  f("tf-crawl-max-depth", task?.options?.crawl?.maxDepth ?? 3);
  f("tf-crawl-max-requests", task?.options?.crawl?.maxRequests ?? 0);
  document.getElementById("tf-crawl-same-origin").checked =
    task?.options?.crawl?.sameOrigin !== false;
  document.getElementById("tf-antibot").checked =
    task?.options?.antiBot ?? true;
  document.getElementById("tf-ajax-header").checked =
    task?.options?.ajaxHeader || false;
  f("tf-json-html-field", task?.options?.jsonHtmlField || "");
  f("tf-json-path", task?.options?.jsonPath || "");
  {
    const pre = task?.options?.preRequest;
    const preOn = !!(pre?.url && pre.enabled !== false);
    document.getElementById("tf-pre-enabled").checked = preOn;
    document.getElementById("tf-pre-options").style.display = preOn ? "block" : "none";
    f("tf-pre-url", pre?.url || "");
    f("tf-pre-vars", formatPreVars(pre?.vars));
  }
  f("tf-pagination-type", task?.pagination?.type || "next-button");
  f("tf-pagination-selector", task?.pagination?.selector || "");
  f("tf-pagination-maxpages", task?.pagination?.maxPages || 10);
  f("tf-pagination-startpage", task?.pagination?.startPage ?? 1);
  f("tf-pagination-pagestep", task?.pagination?.pageStep ?? 1);
  const _paginOffsetRow = document.getElementById("tf-pagination-offset-row");
  if (_paginOffsetRow)
    _paginOffsetRow.style.display =
      (task?.pagination?.type || "next-button") === "url-pattern" ? "" : "none";
  document.getElementById("tf-pagination-enabled").checked =
    task?.pagination?.enabled || false;
  document.getElementById("tf-subtasks-enabled").checked =
    task?.subTasks?.enabled || false;
  f("tf-subtasks-interval", task?.subTasks?.intervalMinutes ?? 60);
  f("tf-subtasks-cron", task?.subTasks?.cron || "");

  // Notification webhook
  document.getElementById("tf-notification-enabled").checked =
    task?.notification?.enabled || false;
  document.getElementById("tf-notification-options").style.display = task
    ?.notification?.enabled
    ? "block"
    : "none";
  f("tf-notification-url", task?.notification?.url || "");
  f("tf-notification-method", task?.notification?.method || "POST");
  const notifHeaders = task?.notification?.headers;
  if (notifHeaders) {
    const notifHeadersStr =
      typeof notifHeaders === "string"
        ? notifHeaders
        : JSON.stringify(notifHeaders, null, 2);
    const headersTextarea = document.getElementById("tf-notification-headers");
    if (headersTextarea) headersTextarea.value = notifHeadersStr;
  }

  // Site auth dropdown
  const siteAuthId = typeof task?.siteAuth === 'object' ? task?.siteAuth?._id : task?.siteAuth;
  populateSiteAuthDropdown(siteAuthId || null);

  // Load fields
  const fieldsMap = task?.selectors?.fields || {};
  state.fields = fieldsObjToArr(fieldsMap);
  renderFieldRows();

  // Load requests
  state.parsedFieldNames = [];
  state.requests = (task?.requests || []).map((r) => ({
    url: r.url || "",
    method: r.method || "GET",
    bodyFormat: r.body?.format || "json",
    bodyData: r.body?.data
      ? typeof r.body.data === "string"
        ? r.body.data
        : JSON.stringify(r.body.data, null, 2)
      : "",
  }));
  renderRequestRows();

  // Load actual parsed field names from existing results (async, non-blocking)
  if (task?._id && task?.stats?.totalRecords > 0) {
    API.results.list(task._id, { limit: 1 }).then((res) => {
      const sample = res.items?.[0]?.data;
      if (sample) {
        state.parsedFieldNames = Object.keys(sample);
        renderRequestRows();
      }
    }).catch(() => {});
  }

  // Load detail fields
  f("tf-link-selector", task?.selectors?.linkSelector || "");
  const detailFieldsMap = task?.selectors?.detailFields || {};
  state.detailFields = Object.entries(detailFieldsMap).map(([name, cfg]) => ({
    name,
    ...cfg,
  }));
  renderDetailFieldRows();

  // Load rules
  state.rules = (task?.rules || []).map(r => ({ ...r }));
  renderTaskRules();

  document.getElementById("task-modal").classList.add("open");
  syncSimpleScheduleControl(task?.schedule?.cron || "");

  // При зміні URL — пропонуємо профіль домену (тільки для нової задачі)
  if (!task) {
    const urlInput = document.getElementById("tf-url");
    urlInput.addEventListener("blur", function onUrlBlur() {
      urlInput.removeEventListener("blur", onUrlBlur);
      const profile = DomainProfiles.get(urlInput.value);
      if (!profile) return;
      const host = DomainProfiles.getHost(urlInput.value);
      if (
        !UI.confirm(
          `Знайдено збережений профіль для "${host}". Завантажити селектори та пагінацію?`,
        )
      )
        return;
      applyDomainProfile(profile);
    });
  }
};

const syncSimpleScheduleControl = (cron) => {
  const select = document.getElementById("tf-cron-simple");
  const minutesInput = document.getElementById("tf-cron-simple-minutes");
  if (!select || !minutesInput) return;

  const known = {
    "*/1 * * * *": "every_minute",
    "0 * * * *": "every_hour",
    "0 0 * * *": "daily_midnight",
    "0 9 * * *": "daily_9am",
    "0 9 * * 1-5": "weekdays_9am",
  };

  if (!cron) {
    select.value = "manual";
    minutesInput.style.display = "none";
    return;
  }

  const everyN = cron.match(/^\*\/(\d+) \* \* \* \*$/);
  if (everyN) {
    select.value = "every_n_minutes";
    minutesInput.value = everyN[1];
    minutesInput.style.display = "block";
    return;
  }

  if (known[cron]) {
    select.value = known[cron];
    minutesInput.style.display = "none";
    return;
  }

  select.value = "manual";
  minutesInput.style.display = "none";
};

const updateCronFromSimple = () => {
  const select = document.getElementById("tf-cron-simple");
  const minutesInput = document.getElementById("tf-cron-simple-minutes");
  const cronInput = document.getElementById("tf-cron");
  if (!select || !minutesInput || !cronInput) return;

  switch (select.value) {
    case "every_minute":
      minutesInput.style.display = "none";
      cronInput.value = "*/1 * * * *";
      break;
    case "every_hour":
      minutesInput.style.display = "none";
      cronInput.value = "0 * * * *";
      break;
    case "daily_midnight":
      minutesInput.style.display = "none";
      cronInput.value = "0 0 * * *";
      break;
    case "daily_9am":
      minutesInput.style.display = "none";
      cronInput.value = "0 9 * * *";
      break;
    case "weekdays_9am":
      minutesInput.style.display = "none";
      cronInput.value = "0 9 * * 1-5";
      break;
    case "every_n_minutes":
      minutesInput.style.display = "block";
      cronInput.value = `*/${parseInt(minutesInput.value, 10) || 15} * * * *`;
      break;
    default:
      minutesInput.style.display = "none";
      break;
  }
};

const renderDetailFieldRows = () => {
  const container = document.getElementById("detail-fields-container");
  if (!container) return;
  container.innerHTML = state.detailFields
    .map(
      (f, i) => `
    <div class="field-row" data-idx="${i}">
      <input class="form-control" placeholder="назва поля" value="${escHtml(f.name || "")}" oninput="updateDetailField(${i},'name',this.value)">
      <input class="form-control" placeholder="CSS-селектор" value="${escHtml(f.selector || "")}" oninput="updateDetailField(${i},'selector',this.value)">
      <input class="form-control" placeholder="атрибут (href, src…)" value="${escHtml(f.attr || "")}" oninput="updateDetailField(${i},'attr',this.value)">
      <input class="form-control" placeholder="трансформація" value="${escHtml(Array.isArray(f.transform) ? f.transform.join(",") : f.transform || "")}" oninput="updateDetailField(${i},'transform',this.value)">
      <span></span>
      <button class="btn btn-xs btn-danger" onclick="removeDetailField(${i})">✕</button>
    </div>
  `,
    )
    .join("");
};

const syncDetailFieldsFromDOM = () => {
  document
    .querySelectorAll("#detail-fields-container .field-row")
    .forEach((row, i) => {
      if (!state.detailFields[i]) return;
      const inputs = row.querySelectorAll("input");
      state.detailFields[i].name = inputs[0]?.value ?? "";
      state.detailFields[i].selector = inputs[1]?.value ?? "";
      state.detailFields[i].attr = inputs[2]?.value ?? "";
      state.detailFields[i].transform = inputs[3]?.value ?? "";
    });
};

const updateDetailField = (i, key, val) => {
  state.detailFields[i][key] = val;
};
const removeDetailField = (i) => {
  syncDetailFieldsFromDOM();
  state.detailFields.splice(i, 1);
  renderDetailFieldRows();
};
const renderRequestRows = () => {
  const container = document.getElementById("requests-container");
  if (!container) return;
  const fieldNames = [
    ...new Set([
      ...state.fields.map((f) => f.name).filter(Boolean),
      ...(state.parsedFieldNames || []),
    ]),
  ];
  const fieldBtns = fieldNames.length
    ? `<div class="request-field-tags">${fieldNames.map((n) => `<button type="button" class="badge" style="cursor:pointer" onclick="insertRequestField(this,'${escHtml(n)}')" title="Вставити {{${escHtml(n)}}}">{{${escHtml(n)}}}</button>`).join("")}</div>`
    : "";
  container.innerHTML = state.requests
    .map(
      (r, i) => `
    <div class="request-row" data-idx="${i}">
      <div class="request-row-top">
        <select class="form-control request-method" onchange="updateRequest(${i},'method',this.value)">
          <option value="GET" ${r.method === "GET" ? "selected" : ""}>GET</option>
          <option value="POST" ${r.method === "POST" ? "selected" : ""}>POST</option>
        </select>
        <input class="form-control request-url req-focusable" placeholder="URL — можна {{поле}}" value="${escHtml(r.url || "")}"
               oninput="updateRequest(${i},'url',this.value)"
               onfocus="markReqFocus(this)">
        <button class="btn btn-xs btn-danger" onclick="removeRequest(${i})">✕</button>
      </div>
      <div class="request-row-body">
        <select class="form-control request-format" onchange="updateRequest(${i},'bodyFormat',this.value)">
          <option value="json" ${r.bodyFormat === "json" ? "selected" : ""}>JSON</option>
          <option value="form" ${r.bodyFormat === "form" ? "selected" : ""}>Form</option>
          <option value="raw" ${r.bodyFormat === "raw" ? "selected" : ""}>Raw</option>
        </select>
        <div style="flex:1;display:flex;flex-direction:column;gap:4px">
          <textarea class="form-control request-body-ta req-focusable" data-req-idx="${i}" placeholder="Тіло запиту — можна {{поле}}" rows="2"
                    oninput="updateRequest(${i},'bodyData',this.value)"
                    onfocus="markReqFocus(this)">${escHtml(r.bodyData || "")}</textarea>
          ${fieldBtns}
        </div>
      </div>
    </div>
  `,
    )
    .join("");
};

// Track which URL/body input was last focused in request rows
let _lastReqFocused = null;
const markReqFocus = (el) => { _lastReqFocused = el; };

const insertRequestField = (btn, fieldName) => {
  const row = btn.closest(".request-row");
  if (!row) return;
  const idx = parseInt(row.dataset.idx);

  // Use last focused element inside this row, fallback to body textarea
  const target = (_lastReqFocused && row.contains(_lastReqFocused))
    ? _lastReqFocused
    : row.querySelector(".request-body-ta");
  if (!target) return;

  const val = `{{${fieldName}}}`;
  const start = target.selectionStart ?? target.value.length;
  const end = target.selectionEnd ?? target.value.length;
  target.value = target.value.slice(0, start) + val + target.value.slice(end);
  target.selectionStart = target.selectionEnd = start + val.length;

  if (!isNaN(idx)) {
    if (target.classList.contains("request-url")) state.requests[idx].url = target.value;
    else state.requests[idx].bodyData = target.value;
  }
  target.focus();
};

const addRequest = () => {
  state.requests.push({
    url: "",
    method: "GET",
    bodyFormat: "json",
    bodyData: "",
  });
  renderRequestRows();
};

const removeRequest = (i) => {
  state.requests.splice(i, 1);
  renderRequestRows();
};

const updateRequest = (i, key, val) => {
  state.requests[i][key] = val;
};

const addDetailField = () => {
  syncDetailFieldsFromDOM();
  state.detailFields.push({
    name: "",
    selector: "",
    attr: null,
    transform: null,
  });
  renderDetailFieldRows();
};

const applyDomainProfile = (profile) => {
  const f = (id, val) => {
    const el = document.getElementById(id);
    if (el && val != null) el.value = val;
  };
  f("tf-engine", profile.engine);
  f("tf-item-sel", profile.selectors?.item);
  f("tf-key-field", profile.selectors?.keyField);
  f("tf-link-selector", profile.selectors?.linkSelector);
  f("tf-pagination-type", profile.pagination?.type);
  // Для url-pattern: беремо суфікс (?p={page}) зі збереженого патерну,
  // але підставляємо URL поточної задачі, щоб не тягнути чужу категорію
  const savedPagSel = profile.pagination?.selector;
  let paginationSelector = savedPagSel;
  if (profile.pagination?.type === "url-pattern" && savedPagSel) {
    const qIdx = savedPagSel.indexOf("?");
    const hIdx = savedPagSel.indexOf("#");
    const splitAt = qIdx !== -1 ? qIdx : hIdx;
    const taskUrl = document.getElementById("tf-url")?.value.trim();
    if (splitAt !== -1 && taskUrl) {
      paginationSelector = taskUrl + savedPagSel.substring(splitAt);
    }
  }
  f("tf-pagination-selector", paginationSelector);
  f("tf-pagination-maxpages", profile.pagination?.maxPages);
  f("tf-pagination-startpage", profile.pagination?.startPage ?? 1);
  f("tf-pagination-pagestep", profile.pagination?.pageStep ?? 1);
  document.getElementById("tf-pagination-enabled").checked =
    profile.pagination?.enabled || false;

  const fieldsMap = profile.selectors?.fields || {};
  state.fields = fieldsObjToArr(fieldsMap);
  renderFieldRows();

  const detailFieldsMap = profile.selectors?.detailFields || {};
  state.detailFields = Object.entries(detailFieldsMap).map(([name, cfg]) => ({
    name,
    ...cfg,
  }));
  renderDetailFieldRows();

  if (profile.schedule?.cron) {
    f("tf-cron", profile.schedule.cron);
    document.getElementById("tf-schedule-enabled").checked =
      profile.schedule.enabled || false;
    syncSimpleScheduleControl(profile.schedule.cron);
  }
};

const closeTaskModal = () => {
  document.getElementById("task-modal").classList.remove("open");
  state.editingTask = null;
};

// ── Path helpers for nested field access ─────────────────────────────────────
const _pathFromStr = (s) => s.split('-').map(Number);

const _getFieldAtPath = (path) => {
  let arr = state.fields;
  let f;
  for (const idx of path) {
    f = arr[idx];
    arr = f?.subSelectors || [];
  }
  return f;
};

const _getParentArrAtPath = (path) => {
  if (path.length === 1) return state.fields;
  const parentPath = path.slice(0, -1);
  return _getFieldAtPath(parentPath).subSelectors;
};

const updateFieldAtPath = (pathStr, key, val) => {
  const f = _getFieldAtPath(_pathFromStr(pathStr));
  if (!f) return;
  f[key] = val;
  if (key === 'type' || key === 'follow') renderFieldRows();
};

const removeFieldAtPath = (pathStr) => {
  const path = _pathFromStr(pathStr);
  const arr = _getParentArrAtPath(path);
  arr.splice(path[path.length - 1], 1);
  renderFieldRows();
};

const addSubFieldAtPath = (pathStr) => {
  const f = _getFieldAtPath(_pathFromStr(pathStr));
  if (!f.subSelectors) f.subSelectors = [];
  f.subSelectors.push({ name: '', selector: '', attr: null, transform: null, type: '', monitor: false });
  renderFieldRows();
};

const addJsonFieldAtPath = (pathStr) => {
  const f = _getFieldAtPath(_pathFromStr(pathStr));
  if (!f.jsonFields) f.jsonFields = [];
  f.jsonFields.push({ path: '', key: '', format: 'join' });
  renderFieldRows();
};

// ── Режим «вибір запису за збігом» ────────────────────────────────────────────
const MATCH_RULE_RE = /^\[([^=\]]+)=(.+?)\]\.?(.+)$/;
const _isMatchRule = (jf) => MATCH_RULE_RE.test(String(jf?.path || '').trim());
const _hasMatchRules = (f) => (f.jsonFields || []).some(_isMatchRule);

// Заготовка: шукає в JSON-масиві запис, у якого product_link дорівнює полю «Посилання на товар»,
// і записує quantity в це ж поле.
const addMatchJsonFieldAtPath = (pathStr) => {
  const f = _getFieldAtPath(_pathFromStr(pathStr));
  if (!f.jsonFields) f.jsonFields = [];
  f.jsonFields.push({ path: '[product_link={{Посилання на товар}}].quantity', key: '', format: 'join' });
  renderFieldRows();
};

// Додає правило «дата й час перевірки» з тією ж умовою збігу, що й перше правило
const addMatchNowFieldAtPath = (pathStr) => {
  const f = _getFieldAtPath(_pathFromStr(pathStr));
  const first = (f.jsonFields || []).find(_isMatchRule);
  const cond = first ? String(first.path).trim().match(MATCH_RULE_RE) : null;
  const prefix = cond ? `[${cond[1]}=${cond[2]}]` : '[product_link={{Посилання на товар}}]';
  if (!f.jsonFields) f.jsonFields = [];
  f.jsonFields.push({ path: `${prefix}.@now`, key: 'оновлено', format: 'join' });
  renderFieldRows();
};

/**
 * Конструктор пошуку: urlTemplate вигляду
 *   "BASE с {{Поле|after:.|chars:6}} || BASE с {{Поле2|words:3}}"
 * ↔ { base: "…q={q}…", queries: [{ field, after, cut, n }] }.
 * Повертає null, якщо шаблон задано вручну в іншому вигляді.
 */
const parseSearchTpl = (tpl) => {
  const parts = String(tpl || '').split('||').map(s => s.trim()).filter(Boolean);
  if (!parts.length) return { base: '', queries: [] };
  let base = null;
  const queries = [];
  for (const p of parts) {
    const vars = [...p.matchAll(/\{\{([^}]+)\}\}/g)];
    if (vars.length !== 1) return null;
    const b = p.replace(vars[0][0], '{q}');
    if (base !== null && b !== base) return null;
    base = b;
    const [field, ...filters] = vars[0][1].split('|').map(s => s.trim());
    const q = { field, after: '', cut: '', n: '' };
    for (const flt of filters) {
      const i = flt.indexOf(':');
      const name = i < 0 ? flt : flt.slice(0, i);
      const arg = i < 0 ? '' : flt.slice(i + 1);
      if (name === 'after') q.after = arg;
      else if (name === 'chars' || name === 'words') { q.cut = name; q.n = arg; }
    }
    queries.push(q);
  }
  return { base, queries };
};

const buildSearchTpl = ({ base, queries }) => {
  if (!base || !base.includes('{q}')) return '';
  return queries.filter(q => q.field).map(q => {
    const filters = [];
    if (q.after) filters.push(`after:${q.after}`);
    if (q.cut && parseInt(q.n, 10) > 0) filters.push(`${q.cut}:${parseInt(q.n, 10)}`);
    return base.replace('{q}', `{{${[q.field, ...filters].join('|')}}}`);
  }).join(' || ');
};

const _editSearchTpl = (pathStr, mutate) => {
  const f = _getFieldAtPath(_pathFromStr(pathStr));
  const st = parseSearchTpl(f.urlTemplate) || { base: '', queries: [] };
  mutate(st);
  const built = buildSearchTpl(st);
  // Без коректної адреси ({q}) не затираємо вже заданий шаблон
  if (built || !st.queries.length) f.urlTemplate = built;
  f._searchBase = st.base; // база зберігається між перемальовуваннями, поки запитів ще немає
  renderFieldRows();
};
const updateSearchBase = (pathStr, val) => _editSearchTpl(pathStr, (st) => { st.base = val.trim(); });
const addSearchQuery = (pathStr) => _editSearchTpl(pathStr, (st) => {
  const f = _getFieldAtPath(_pathFromStr(pathStr));
  if (!st.base) st.base = f._searchBase || '';
  const firstName = (state.fields.find(x => x.name && x !== f) || {}).name || '';
  st.queries.push({ field: firstName, after: '', cut: '', n: '' });
});
const updateSearchQuery = (pathStr, idx, prop, val) => _editSearchTpl(pathStr, (st) => {
  if (st.queries[idx]) st.queries[idx][prop] = val;
});
const removeSearchQuery = (pathStr, idx) => _editSearchTpl(pathStr, (st) => { st.queries.splice(idx, 1); });
const moveSearchQuery = (pathStr, idx, dir) => _editSearchTpl(pathStr, (st) => {
  const j = idx + dir;
  if (j < 0 || j >= st.queries.length) return;
  [st.queries[idx], st.queries[j]] = [st.queries[j], st.queries[idx]];
});

const _renderSearchBuilder = (f, pathStr) => {
  const st = parseSearchTpl(f.urlTemplate);
  if (!st) {
    return `<div style="margin-bottom:10px;padding:8px 10px;border:1px dashed var(--border,#cbd5e1);border-radius:6px;font-size:11px;color:var(--text-2)">
      Пошук задано вручну в полі «URL шаблон». Щоб скористатися конструктором, залиште в кожному URL одну змінну <code>{{поле}}</code> і однакову решту адреси.
    </div>`;
  }
  const base = st.base || f._searchBase || '';
  const fieldNames = state.fields.map(x => x.name).filter(n => n && n !== f.name);
  const opt = (sel, v, label) => `<option value="${escHtml(v)}" ${sel === v ? 'selected' : ''}>${escHtml(label)}</option>`;
  const rows = st.queries.map((q, i) => `
    <div style="display:grid;grid-template-columns:22px 1fr 110px 120px 60px 52px 24px;gap:4px;align-items:center;margin-bottom:4px">
      <span style="font-size:11px;color:var(--text-2);text-align:center">${i + 1}</span>
      <select class="form-control" style="font-size:11px" onchange="updateSearchQuery('${pathStr}',${i},'field',this.value)">
        ${fieldNames.map(n => opt(q.field, n, n)).join('')}
        ${q.field && !fieldNames.includes(q.field) ? opt(q.field, q.field, q.field) : ''}
      </select>
      <input class="form-control" style="font-size:11px;font-family:monospace" placeholder="після символу"
             title="Взяти частину після першого входження цього символу. Напр. «.» для 01.00188222 → 00188222"
             value="${escHtml(q.after)}" onchange="updateSearchQuery('${pathStr}',${i},'after',this.value)">
      <select class="form-control" style="font-size:11px" onchange="updateSearchQuery('${pathStr}',${i},'cut',this.value)">
        ${opt(q.cut, '', 'усе значення')}${opt(q.cut, 'chars', 'перші N символів')}${opt(q.cut, 'words', 'перші N слів')}
      </select>
      <input class="form-control" style="font-size:11px" type="number" min="1" placeholder="N" ${q.cut ? '' : 'disabled'}
             value="${escHtml(q.n)}" onchange="updateSearchQuery('${pathStr}',${i},'n',this.value)">
      <span style="display:flex;gap:2px">
        <button class="btn btn-xs btn-ghost" title="Вище" onclick="moveSearchQuery('${pathStr}',${i},-1)">↑</button>
        <button class="btn btn-xs btn-ghost" title="Нижче" onclick="moveSearchQuery('${pathStr}',${i},1)">↓</button>
      </span>
      <button class="btn btn-xs btn-danger" title="Видалити" onclick="removeSearchQuery('${pathStr}',${i})">✕</button>
    </div>`).join('');
  return `<div style="margin-bottom:10px;padding:8px 10px;border:1px solid var(--border,#e2e8f0);border-radius:6px;background:var(--bg,#fff)">
    <div style="font-size:11px;font-weight:600;color:var(--text-2);margin-bottom:6px">Конструктор пошуку</div>
    <label class="form-label" style="font-size:11px;margin-bottom:3px;display:block">Адреса пошуку, <code>{q}</code> — місце для запиту</label>
    <input class="form-control" style="font-size:12px;font-family:monospace;margin-bottom:8px"
           placeholder="https://site.ua/poshuk?limit=10&ajaxSearch=1&q={q}"
           value="${escHtml(base)}" onchange="updateSearchBase('${pathStr}',this.value)">
    ${base && !base.includes('{q}') ? `<p style="font-size:11px;color:var(--danger);margin:-4px 0 8px">Додайте в адресу <code>{q}</code> — туди підставиться запит.</p>` : ''}
    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:4px">
      <span style="font-size:11px;color:var(--text-2)">Запити — пробуються по черзі, доки товар не знайдеться</span>
      <button class="btn btn-xs btn-ghost" onclick="addSearchQuery('${pathStr}')">+ запит</button>
    </div>
    ${rows || `<p style="font-size:11px;color:var(--text-2);margin:0;font-style:italic">Додайте запит: яке поле товару (або його частину) підставляти в пошук.</p>`}
    <p class="form-hint" style="margin:6px 0 0;font-size:11px">
      Кожна відповідь пошуку запам'ятовується до кінця запуску: товари, що вже прийшли в попередніх відповідях, беруться звідти без нового запиту.
      Повний артикул зазвичай дає найменше запитів — короткі частини повертають «чужі» товари.
    </p>
  </div>`;
};

const updateJsonFieldAtPath = (pathStr, idx, key, val) => {
  const f = _getFieldAtPath(_pathFromStr(pathStr));
  if (!f.jsonFields?.[idx]) return;
  f.jsonFields[idx][key] = val;
};

const removeJsonFieldAtPath = (pathStr, idx) => {
  const f = _getFieldAtPath(_pathFromStr(pathStr));
  if (!f.jsonFields) return;
  f.jsonFields.splice(idx, 1);
  renderFieldRows();
};

// ── Правила обробки записів ──────────────────────────────────────────────────

const RULE_OPERATORS = [
  ['contains',     'містить'],
  ['not_contains', 'не містить'],
  ['equals',       'дорівнює'],
  ['not_equals',   'не дорівнює'],
  ['starts_with',  'починається з'],
  ['ends_with',    'закінчується на'],
  ['regex',        'regex'],
  ['empty',        'порожнє'],
  ['not_empty',    'не порожнє'],
  ['gt',           '>'],
  ['lt',           '<'],
];

const RULE_ACTIONS = [
  ['skip',      'Пропустити запис'],
  ['set_field', 'Встановити поле'],
];

const renderTaskRules = () => {
  const container = document.getElementById('task-rules-list');
  if (!container) return;
  const rules = state.rules || [];
  if (!rules.length) {
    container.innerHTML = '<p style="font-size:12px;color:var(--text-2);font-style:italic">Правила відсутні. Всі зібрані записи будуть збережені.</p>';
    return;
  }
  container.innerHTML = rules.map((r, i) => {
    const opOptions  = RULE_OPERATORS.map(([v,l]) => `<option value="${v}" ${r.operator===v?'selected':''}>${l}</option>`).join('');
    const actOptions = RULE_ACTIONS.map(([v,l]) => `<option value="${v}" ${r.action===v?'selected':''}>${l}</option>`).join('');
    const hasVal  = !['empty','not_empty'].includes(r.operator||'contains');
    const isSet   = r.action === 'set_field';
    return `<div style="display:flex;gap:4px;align-items:center;margin-bottom:4px;flex-wrap:nowrap;">
      <input class="form-control" style="font-size:12px;flex:1;min-width:80px" placeholder="поле"
             title="Назва поля запису (наприклад: назва, ціна, ссилка)"
             value="${escHtml(r.field||'')}"
             oninput="updateTaskRule(${i},'field',this.value)">
      <select class="form-control" style="font-size:12px;width:130px;flex-shrink:0"
              onchange="updateTaskRule(${i},'operator',this.value);renderTaskRules()">${opOptions}</select>
      <input class="form-control" style="font-size:12px;flex:1;min-width:80px;${hasVal?'':'display:none'}" placeholder="значення"
             value="${escHtml(r.value||'')}"
             oninput="updateTaskRule(${i},'value',this.value)">
      <select class="form-control" style="font-size:12px;width:155px;flex-shrink:0"
              onchange="updateTaskRule(${i},'action',this.value);renderTaskRules()">${actOptions}</select>
      <input class="form-control" style="font-size:12px;width:90px;flex-shrink:0;${isSet?'':'display:none'}" placeholder="поле"
             title="Яке поле встановити"
             value="${escHtml(r.targetField||'')}"
             oninput="updateTaskRule(${i},'targetField',this.value)">
      <input class="form-control" style="font-size:12px;flex:1;min-width:80px;${isSet?'':'display:none'}" placeholder="нове значення"
             value="${escHtml(r.targetValue||'')}"
             oninput="updateTaskRule(${i},'targetValue',this.value)">
      <button class="btn btn-xs btn-danger" style="flex-shrink:0" onclick="removeTaskRule(${i})">✕</button>
    </div>`;
  }).join('');
};

const addTaskRule = () => {
  if (!state.rules) state.rules = [];
  state.rules.push({ field: '', operator: 'contains', value: '', action: 'skip', targetField: null, targetValue: null });
  renderTaskRules();
};

const removeTaskRule = (i) => {
  state.rules.splice(i, 1);
  renderTaskRules();
};

const updateTaskRule = (i, key, val) => {
  if (state.rules?.[i]) state.rules[i][key] = val;
};

// ─────────────────────────────────────────────────────────────────────────────

const openSelectorPickerAtPath = (pathStr) => {
  const url = document.getElementById("tf-url").value.trim();
  Selector.open(url, (selector, type) => {
    const f = _getFieldAtPath(_pathFromStr(pathStr));
    if (!f) return;
    f.selector = selector;
    if (type && !f.name) f.name = type;
    if (type) f.type = type;
    renderFieldRows();
  });
};

const _fieldTypeOptions = (cur) => `
  <option value="">тип поля</option>
  <option value="назва" ${cur==='назва'?'selected':''}>назва</option>
  <option value="опис" ${cur==='опис'?'selected':''}>опис</option>
  <option value="ціна" ${cur==='ціна'?'selected':''}>ціна</option>
  <option value="валюта" ${cur==='валюта'?'selected':''}>валюта</option>
  <option value="артикул" ${cur==='артикул'?'selected':''}>артикул</option>
  <option value="посилання на картинку" ${cur==='посилання на картинку'?'selected':''}>посилання на картинку</option>
  <option value="лінк на іншу сторінку" ${cur==='лінк на іншу сторінку'?'selected':''}>лінк на іншу сторінку</option>
  <option value="список" ${cur==='список'?'selected':''}>список (повторювані під-елементи)</option>
  <option value="інше" ${cur==='інше'?'selected':''}>інше</option>`;

const _renderFieldItem = (f, pathStr, depth = 0) => {
  const isLink = f.type === 'лінк на іншу сторінку';
  const isList = f.type === 'список';
  const hasFollow = f.follow !== false;
  const subSels = f.subSelectors || [];
  const ml = depth > 0 ? `margin-left:${depth * 20}px;` : '';
  const isJsonMode = !!(document.getElementById('tf-json-path')?.value?.trim());

  const selectorPlaceholder = isJsonMode
    ? 'JSON шлях (напр. name, meta.price, tags[].color)'
    : isList
      ? 'CSS-селектор повторюваного під-елемента (напр. .quantity_discount)'
      : 'CSS-селектор';
  const attrPlaceholder = isJsonMode ? 'роздільник масиву (за замовч. ", ")' : 'атрибут (напр. href)';

  const mainRow = `<div class="field-row" data-path="${pathStr}" style="${ml}">
    <input class="form-control" placeholder="назва поля" value="${escHtml(f.name || '')}"
           oninput="updateFieldAtPath('${pathStr}','name',this.value)">
    <select class="form-control" name="field-type" onchange="updateFieldAtPath('${pathStr}','type',this.value)">
      ${_fieldTypeOptions(f.type)}
    </select>
    <input class="form-control" placeholder="${selectorPlaceholder}" value="${escHtml(f.selector || '')}"
           title="${isJsonMode ? 'JSON шлях: name → поле name, meta.price → вкладений об\'єкт, tags[] → масив, tags[].color → поле з кожного елементу масиву' : ''}"
           oninput="updateFieldAtPath('${pathStr}','selector',this.value)">
    <input class="form-control" placeholder="${attrPlaceholder}" value="${escHtml(f.attr || '')}"
           oninput="updateFieldAtPath('${pathStr}','attr',this.value)">
    <input class="form-control" placeholder="трансформація (trim, number…)" value="${escHtml(Array.isArray(f.transform)?f.transform.join(','):f.transform||'')}"
           oninput="updateFieldAtPath('${pathStr}','transform',this.value)">
    <label style="display:flex;align-items:center;gap:6px;">
      <input type="checkbox" ${f.monitor?'checked':''} onchange="updateFieldAtPath('${pathStr}','monitor',this.checked)"> монітор
    </label>
    <button class="btn btn-xs btn-ghost" onclick="openSelectorPickerAtPath('${pathStr}')" title="Вибрати елемент візуально">🎯</button>
    <button class="btn btn-xs btn-danger" onclick="removeFieldAtPath('${pathStr}')">✕</button>
  </div>`;

  if (!isLink && !isList) return mainRow;

  if (isList) {
    const listSubSection = `<div class="field-link-sub" style="${ml}margin-bottom:10px;border-left:3px solid var(--primary,#2563eb);padding:8px 12px 8px 14px;background:var(--bg-2,#f8fafc);border-radius:0 6px 6px 0;">
      <div style="display:flex;align-items:center;gap:8px;margin-bottom:8px;">
        <span style="font-size:11px;font-weight:600;color:var(--text-2)">Поля з кожного під-елемента:</span>
        <button class="btn btn-xs btn-ghost" onclick="addSubFieldAtPath('${pathStr}')">+ Додати поле</button>
      </div>
      <div class="link-subfields">
        ${subSels.length === 0
          ? '<p class="form-hint" style="margin:0;font-size:11px">Додайте поля, що повторюються всередині кожного знайденого елементу (напр. кількість, ціна)</p>'
          : subSels.map((sf, si) => _renderFieldItem(sf, `${pathStr}-${si}`, depth + 1)).join('')
        }
      </div>
    </div>`;
    return mainRow + listSubSection;
  }

  const subSection = `<div class="field-link-sub" style="${ml}margin-bottom:10px;border-left:3px solid var(--primary,#2563eb);padding:8px 12px 8px 14px;background:var(--bg-2,#f8fafc);border-radius:0 6px 6px 0;">
    <label style="display:flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;font-weight:600;margin-bottom:${hasFollow?'10px':'0'}">
      <input type="checkbox" ${hasFollow?'checked':''} onchange="updateFieldAtPath('${pathStr}','follow',this.checked)">
      Перейти за посиланням та зібрати дані зі сторінки
    </label>
    ${hasFollow ? `
      <div style="margin-bottom:10px;">
        <label class="form-label" style="font-size:11px;margin-bottom:3px;display:block">URL шаблон <span style="font-weight:400;color:var(--text-2)">(порожнє = переходить за значенням поля)</span></label>
        <input class="form-control" style="font-size:12px" placeholder="https://api.site.com/{{id}}/details"
               value="${escHtml(f.urlTemplate || '')}"
               oninput="updateFieldAtPath('${pathStr}','urlTemplate',this.value)">
        <p class="form-hint" style="margin:3px 0 0;font-size:11px">
          Кілька URL — через <code>||</code>: пробуються по черзі, доки не знайдеться збіг. Значення <code>{{поле}}</code> у режимі збігу кодуються автоматично.
        </p>
        ${!f.urlTemplate && !_hasMatchRules(f) ? `
        <button class="btn btn-xs btn-ghost" style="margin-top:4px" onclick="addMatchJsonFieldAtPath('${pathStr}')"
                title="Для сайтів, де значення є в JSON-пошуку (підказках), а не у списку товарів">
          Налаштувати оновлення через пошук сайту
        </button>` : ''}
      </div>
      ${_hasMatchRules(f) ? _renderSearchBuilder(f, pathStr) : ''}
      ${f.urlTemplate || _hasMatchRules(f) ? `
      <div style="margin-bottom:10px;">
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;">
          <span style="font-size:11px;font-weight:600;color:var(--text-2)">
            Витяг полів з JSON-відповіді
            <span title="JSON шлях: data.items — повний масив, data.items[].name — конкретне поле з кожного елементу.&#10;Шаблон: {brand_name} ({code}) — підставляє поля об'єкта.&#10;Роздільник: символ між елементами масиву."
                  style="cursor:help;color:var(--primary);margin-left:4px;font-size:12px">ⓘ</span>
          </span>
          <span>
            <button class="btn btn-xs btn-ghost" title="Вибрати з JSON-масиву запис, у якого поле збігається з полем нашого запису (напр. оновлення кількості через пошук)" onclick="addMatchJsonFieldAtPath('${pathStr}')">+ вибір за збігом</button>
            ${_hasMatchRules(f) && !(f.jsonFields || []).some(jf => /\.@now$/.test(String(jf.path || '').trim())) ? `
            <button class="btn btn-xs btn-ghost" title="Колонка з датою й часом, коли товар знайдено в пошуку (за Києвом)" onclick="addMatchNowFieldAtPath('${pathStr}')">+ дата перевірки</button>` : ''}
            <button class="btn btn-xs btn-ghost" onclick="addJsonFieldAtPath('${pathStr}')">+ поле</button>
          </span>
        </div>
        ${(f.jsonFields||[]).length === 0
          ? `<p style="font-size:11px;color:var(--text-2);margin:0;font-style:italic">Натисніть "+ поле" щоб налаштувати витяг даних з API відповіді, або "+ вибір за збігом", якщо відповідь — список товарів, а потрібен один (за посиланням чи артикулом)</p>`
          : (f.jsonFields||[]).map((jf,ji) => {
            const isMatch = /^\[[^=\]]+=.+\]/.test(String(jf.path || '').trim());
            const fmt = jf.format || 'join';
            const isTemplate = fmt === 'template';
            const hasSep = fmt !== 'first' && fmt !== 'count' && fmt !== 'json';
            return `<div style="margin-bottom:4px;">
              <div style="display:grid;grid-template-columns:1fr 80px 120px 80px 24px;gap:4px;align-items:center;">
                <input class="form-control" style="font-size:11px;font-family:monospace"
                       title="JSON шлях&#10;• data.models → весь масив&#10;• data.models[].name → витягнути поле name з кожного об'єкту&#10;• [product_link={{Посилання на товар}}].quantity → вибрати запис, де product_link збігається з нашим полем, і взяти quantity"
                       placeholder="data.models[].name"
                       value="${escHtml(jf.path||'')}"
                       oninput="updateJsonFieldAtPath('${pathStr}',${ji},'path',this.value)">
                <input class="form-control" style="font-size:11px"
                       title="${isMatch ? 'Порожньо = значення пишеться в саме це поле; інакше — в колонку «поле_назва»' : 'Назва колонки (порожньо = авто з шляху)'}"
                       placeholder="${isMatch ? 'це поле' : 'колонка'}"
                       value="${escHtml(jf.key||'')}"
                       oninput="updateJsonFieldAtPath('${pathStr}',${ji},'key',this.value)">
                <select class="form-control" style="font-size:11px" ${isMatch ? 'disabled title="У режимі збігу формат не застосовується"' : ''}
                        onchange="updateJsonFieldAtPath('${pathStr}',${ji},'format',this.value);renderFieldRows()">
                  <option value="join"     ${fmt==='join'    ?'selected':''}>через роздільник</option>
                  <option value="template" ${fmt==='template'?'selected':''}>шаблон {поле}</option>
                  <option value="first"    ${fmt==='first'   ?'selected':''}>перший елемент</option>
                  <option value="count"    ${fmt==='count'   ?'selected':''}>кількість</option>
                  <option value="json"     ${fmt==='json'    ?'selected':''}>JSON масив</option>
                </select>
                <input class="form-control" style="font-size:11px;font-family:monospace"
                       title="Роздільник між елементами"
                       placeholder="${isTemplate?' | ':', '}"
                       ${!hasSep?'disabled style="font-size:11px;opacity:.4"':''}
                       value="${escHtml(jf.separator||'')}"
                       oninput="updateJsonFieldAtPath('${pathStr}',${ji},'separator',this.value)">
                <button class="btn btn-xs btn-danger" onclick="removeJsonFieldAtPath('${pathStr}',${ji})" title="Видалити">✕</button>
              </div>
              ${isMatch ? `<p style="font-size:10px;color:var(--text-2);margin:2px 0 0 2px">Режим збігу: береться запис JSON-масиву, у якого <b>${escHtml(String(jf.path).match(/^\[([^=\]]+)=/)[1])}</b> дорівнює значенню з поля запису; якщо збігу немає — лишається значення зі списку.</p>` : ''}
              ${isTemplate && !isMatch ? `
              <div style="margin-top:3px;padding-left:2px;">
                <input class="form-control" style="font-size:11px;font-family:monospace"
                       title="Шаблон рядка. Доступні поля: {id} {name} {brand_name} {industrial_code} {url} тощо"
                       placeholder="{brand_name} ({industrial_code})"
                       value="${escHtml(jf.template||'')}"
                       oninput="updateJsonFieldAtPath('${pathStr}',${ji},'template',this.value)">
              </div>` : ''}
            </div>`;
          }).join('')
        }
      </div>` : ''}
      <div style="display:flex;align-items:center;gap:8px;margin-bottom:8px;">
        <span style="font-size:11px;font-weight:600;color:var(--text-2)">Поля зі сторінки посилання:</span>
        <button class="btn btn-xs btn-ghost" onclick="addSubFieldAtPath('${pathStr}')">+ Додати поле</button>
      </div>
      <div class="link-subfields">
        ${subSels.length === 0
          ? '<p class="form-hint" style="margin:0;font-size:11px">Додайте поля для витягування зі сторінки посилання</p>'
          : subSels.map((sf, si) => _renderFieldItem(sf, `${pathStr}-${si}`, depth + 1)).join('')
        }
      </div>
    ` : ''}
  </div>`;

  return mainRow + subSection;
};

const renderFieldRows = () => {
  const container = document.getElementById("fields-container");
  container.innerHTML = state.fields.map((f, i) => _renderFieldItem(f, String(i))).join('');
};

const addField = () => {
  state.fields.push({ name: "", selector: "", attr: null, transform: null, type: "", monitor: false });
  renderFieldRows();
};

const buildFieldsObj = (fields) => {
  const obj = {};
  // У прямому JSON-режимі поля без CSS-селектора дозволені (selector = JSON шлях або ім'я поля)
  const isJsonMode = !!(document.getElementById('tf-json-path')?.value?.trim());
  for (const f of fields) {
    if (!f.name) continue;
    const isFollowWithTemplate = f.type === 'лінк на іншу сторінку' && f.urlTemplate;
    if (!f.selector && !isFollowWithTemplate && !isJsonMode) continue;
    const entry = {
      selector: f.selector,
      selectorType: 'css',
      attr: f.attr || null,
      transform: Array.isArray(f.transform)
        ? f.transform
        : (f.transform ? f.transform.split(',').map(s => s.trim()).filter(Boolean) : null),
      multiple: false,
      type: f.type || null,
      monitor: f.monitor || false,
    };
    if (f.type === 'лінк на іншу сторінку') {
      entry.follow = f.follow !== false;
      if (f.urlTemplate) entry.urlTemplate = f.urlTemplate;
      if (f.jsonFields?.length) {
        entry.jsonFields = f.jsonFields.filter(jf => jf.path).map(jf => ({
          path:      jf.path,
          key:       jf.key  || null,
          format:    jf.format || 'join',
          separator: jf.separator || null,
          template:  jf.template  || null,
        }));
      } else if (f.subJsonPath) {
        entry.subJsonPath = f.subJsonPath;
      }
      if (entry.follow && f.subSelectors?.length) {
        entry.subSelectors = buildFieldsObj(f.subSelectors);
      }
    } else if (f.type === 'список' && f.subSelectors?.length) {
      entry.subSelectors = buildFieldsObj(f.subSelectors);
    }
    obj[f.name] = entry;
  }
  return obj;
};

const fieldsObjToArr = (fieldsMap) =>
  Object.entries(fieldsMap || {}).map(([name, cfg]) => {
    const f = { name, ...cfg };
    if (cfg.subSelectors && typeof cfg.subSelectors === 'object' && !Array.isArray(cfg.subSelectors)) {
      f.subSelectors = fieldsObjToArr(cfg.subSelectors);
    }
    // Конвертуємо старий subJsonPath рядок у jsonFields масив для UI
    if (!cfg.jsonFields?.length && cfg.subJsonPath) {
      f.jsonFields = cfg.subJsonPath.split('|').map(p => p.trim()).filter(Boolean).map(p => ({
        path: p, key: '', format: 'join',
      }));
    } else {
      f.jsonFields = cfg.jsonFields || [];
    }
    return f;
  });

const saveTask = async () => {
  const g = (id) => document.getElementById(id)?.value?.trim();
  const gc = (id) => document.getElementById(id)?.checked;

  // Build fields object from state (supports nested subSelectors for link-type fields)
  const fieldsObj = buildFieldsObj(state.fields);

  const detailFieldsObj = {};
  document
    .querySelectorAll("#detail-fields-container .field-row")
    .forEach((row) => {
      const inputs = row.querySelectorAll("input");
      const name = inputs[0]?.value.trim();
      const selector = inputs[1]?.value.trim();
      const attr = inputs[2]?.value.trim();
      const transform = inputs[3]?.value.trim();
      if (!name || !selector) return;
      detailFieldsObj[name] = {
        selector,
        selectorType: "css",
        attr: attr || null,
        transform: transform
          ? transform
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean)
          : null,
        multiple: false,
      };
    });

  const requestsList = state.requests
    .filter((r) => r.url.trim())
    .map((r) => ({
      url: r.url.trim(),
      method: r.method,
      body: { format: r.bodyFormat, data: r.bodyData || null },
    }));

  const body = {
    name: g("tf-name"),
    url: g("tf-url"),
    engine: g("tf-engine"),
    selectors: {
      item: g("tf-item-sel"),
      fields: fieldsObj,
      linkSelector: g("tf-link-selector") || null,
      detailFields: detailFieldsObj,
      keyField: g("tf-key-field") || null,
    },
    pagination: {
      enabled: gc("tf-pagination-enabled"),
      type: g("tf-pagination-type"),
      selector: g("tf-pagination-selector"),
      maxPages: parseInt(g("tf-pagination-maxpages")) || 10,
      startPage: parseInt(g("tf-pagination-startpage")) || 0,
      pageStep: parseInt(g("tf-pagination-pagestep")) || 1,
    },
    schedule: {
      enabled: gc("tf-schedule-enabled"),
      cron: g("tf-cron"),
    },
    requests: requestsList,
    proxy: readProxyChoice(),
    siteAuth: g("tf-site-auth") || null,
    subTasks: {
      enabled: gc("tf-subtasks-enabled"),
      intervalMinutes: parseInt(g("tf-subtasks-interval")) || 60,
      cron: g("tf-subtasks-cron") || null,
    },
    options: {
      timeout: parseInt(g("tf-timeout")) || 30000,
      retries: parseInt(g("tf-retries")) || 3,
      delay: parseInt(g("tf-delay")) || 1000,
      followDelay: parseInt(g("tf-follow-delay")) || 0,
      detailConcurrency: parseInt(g("tf-detail-concurrency")) || 3,
      requestConcurrency: parseInt(g("tf-request-concurrency")) || null,
      antiBot: gc("tf-antibot"),
      crawl: {
        enabled: gc("tf-crawl-enabled"),
        urlTemplate: g("tf-crawl-url-template") || null,
        jsonPath: g("tf-crawl-json-path") || null,
        selector: g("tf-crawl-selector") || "a[href]",
        maxDepth: parseInt(g("tf-crawl-max-depth")) || 0,
        maxRequests: parseInt(g("tf-crawl-max-requests")) || 0,
        sameOrigin: gc("tf-crawl-same-origin"),
      },
      ajaxHeader: gc("tf-ajax-header"),
      jsonHtmlField: g("tf-json-html-field") || null,
      jsonPath: g("tf-json-path") || null,
      // URL і змінні зберігаються й при вимкненому прапорці — щоб не губились при тимчасовому вимкненні
      preRequest: {
        enabled: gc("tf-pre-enabled"),
        url: g("tf-pre-url") || null,
        vars: parsePreVars(document.getElementById("tf-pre-vars")?.value),
      },
      orderCount: readOrderCount(),
    },
  };

  // Webhook notification
  const notificationEnabled = gc("tf-notification-enabled");
  if (notificationEnabled) {
    const notifUrl = g("tf-notification-url");
    const notifMethod = g("tf-notification-method");
    const notifHeadersStr = document
      .getElementById("tf-notification-headers")
      ?.value?.trim();

    let notifHeaders = {};
    if (notifHeadersStr) {
      try {
        notifHeaders = JSON.parse(notifHeadersStr);
      } catch (e) {
        UI.toast("Помилка у JSON заголовків вебхука", "error");
        return;
      }
    }

    body.notification = {
      enabled: true,
      url: notifUrl || null,
      method: notifMethod || "POST",
      headers: notifHeaders,
    };
  } else {
    body.notification = {
      enabled: false,
      url: null,
      method: "POST",
      headers: {},
    };
  }

  body.rules = (state.rules || []).filter(r => r.field && r.operator);

  const btn = document.getElementById("btn-save-task");
  UI.loading(btn, true);
  try {
    if (state.editingTask) {
      await API.tasks.update(state.editingTask._id, body);
      UI.toast("Задачу оновлено!", "success");
    } else {
      await API.tasks.create(body);
      UI.toast("Задачу створено!", "success");
    }
    DomainProfiles.remember(body.url, {
      selectors: body.selectors,
      pagination: body.pagination,
      engine: body.engine,
      schedule: body.schedule,
    });
    closeTaskModal();
    loadTasks();
  } catch (err) {
    UI.toast(err.message, "error");
  } finally {
    UI.loading(btn, false);
  }
};

// ── Run Log Modal ─────────────────────────────────────────────────────────
const showRunLog = async (taskId) => {
  const modal = document.getElementById("run-log-modal");
  const body = document.getElementById("run-log-body");
  body.innerHTML =
    '<div style="text-align:center;padding:20px">Завантаження...</div>';
  modal.classList.add("open");

  try {
    const { runs } = await API.tasks.runs(taskId);
    if (!runs.length) {
      body.innerHTML = '<div class="empty-state">Запусків ще немає</div>';
      return;
    }

    body.innerHTML = runs
      .map((r) => {
        const statusIcon =
          r.status === "completed" ? "✓" : r.status === "error" ? "✗" : "…";
        const statusCls =
          r.status === "completed"
            ? "success"
            : r.status === "error"
              ? "danger"
              : "warning";
        const dur = r.duration ? UI.fmtDur(r.duration) : "—";
        const pages = (r.pages || [])
          .map(
            (p) => `
        <tr style="font-size:12px">
          <td>${p.page}</td>
          <td class="code" style="max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${escHtml(p.url || "")}">${escHtml((p.url || "").slice(0, 60))}</td>
          <td>${p.method || "GET"}</td>
          <td>${p.records}</td>
          <td>${p.durationMs ? p.durationMs + "ms" : "—"}</td>
          <td>${p.status === "ok" ? '<span style="color:var(--success)">✓</span>' : p.status === "error" ? `<span style="color:var(--danger)" title="${escHtml(p.error || "")}">✗</span>` : "—"}</td>
        </tr>`,
          )
          .join("");

        return `
        <div class="card" style="margin-bottom:12px">
          <div class="card-header" style="display:flex;justify-content:space-between;align-items:center">
            <span>
              <span class="badge badge-${r.status === "completed" ? "idle" : r.status}" style="margin-right:8px">${statusIcon}</span>
              ${UI.fmtDate(r.startedAt)}
            </span>
            <span style="font-size:12px;color:var(--text-2)">
              ${r.totalPages} стор. · ${r.totalRecords} записів · ${dur}
              ${r.matchStats ? `<br><span title="Пошук за збігом: скільки запитів до джерела зроблено, скільки товарів взято з уже отриманих відповідей (кеш) і скільки не знайдено">
                пошук: ${r.matchStats.requests || 0} запит. · з кешу ${r.matchStats.cacheHits || 0} · не знайдено ${r.matchStats.notFound || 0}
              </span>` : ""}
            </span>
          </div>
          ${
            pages
              ? `<div class="table-wrap" style="max-height:200px;overflow-y:auto">
            <table><thead><tr><th>#</th><th>URL</th><th>Метод</th><th>Записів</th><th>Час</th><th>Статус</th></tr></thead>
            <tbody>${pages}</tbody></table>
          </div>`
              : ""
          }
          ${r.error ? `<div style="padding:8px 16px;font-size:12px;color:var(--danger)">${escHtml(r.error)}</div>` : ""}
        </div>`;
      })
      .join("");
  } catch (err) {
    body.innerHTML = `<div class="empty-state" style="color:var(--danger)">Помилка: ${escHtml(err.message)}</div>`;
  }
};

// ── Results ───────────────────────────────────────────────────────────────
const getResultsFilters = () => {
  const runId = document.getElementById("runs-select")?.value || undefined;
  const status =
    document.getElementById("results-filter-status")?.value || undefined;
  const changed = document.getElementById("results-filter-changed")?.checked
    ? "true"
    : undefined;
  const search = document.getElementById("results-filter-search")?.value.trim();
  return { runId, status, changed, search: search || undefined };
};

const filterResultsItems = (items, search) => {
  if (!search) return items;
  const needle = search.toLowerCase();

  const matches = (value) =>
    String(value ?? "")
      .toLowerCase()
      .includes(needle);

  const matchObject = (obj) => {
    if (!obj || typeof obj !== "object") return false;
    return Object.values(obj).some((value) => {
      if (value && typeof value === "object") return matchObject(value);
      return matches(value);
    });
  };

  return items.filter(
    (item) =>
      matches(item.url) ||
      matches(item.detailUrl) ||
      matches(item.runId) ||
      matchObject(item.data),
  );
};

const debounce = (fn, delay = 250) => {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), delay);
  };
};

const loadExportFieldConfig = () => {
  if (state.exportFieldConfig) return state.exportFieldConfig;
  try {
    const stored = JSON.parse(localStorage.getItem("results_export_fields") || "null");
    state.exportFieldConfig = stored || { fields: [], labels: {}, fieldTypes: {}, uniqueField: null, aggregateFields: [] };
  } catch {
    state.exportFieldConfig = { fields: [], labels: {}, fieldTypes: {}, uniqueField: null, aggregateFields: [] };
  }
  return state.exportFieldConfig;
};

const saveExportFieldConfig = (config) => {
  state.exportFieldConfig = config;
  try { localStorage.setItem("results_export_fields", JSON.stringify(config)); } catch {}
};

// Converts JSON path to column key suffix (mirrors parser.service pathToKey)
const pathToKeyFE = (path) => {
  const cleaned = (path || '').replace(/\[\]/g, '').split('.').filter(Boolean);
  const parts = cleaned[0] === 'data' && cleaned.length > 1 ? cleaned.slice(1) : cleaned;
  return parts.join('_');
};

// Returns Map<colName, {jf config}[]> for all jsonFields in a task's selectors
const getTaskJsonColsMap = (task) => {
  const map = new Map(); // colName → [{format, separator, template}]
  if (!task?.selectors?.fields) return map;
  const fieldsMap = task.selectors.fields;
  const fieldNames = fieldsMap instanceof Map ? [...fieldsMap.keys()] : Object.keys(fieldsMap);
  for (const fname of fieldNames) {
    const fdef = fieldsMap instanceof Map ? fieldsMap.get(fname) : fieldsMap[fname];
    if (!Array.isArray(fdef?.jsonFields) || !fdef.jsonFields.length) continue;
    for (const jf of fdef.jsonFields) {
      const colKey = jf.key || pathToKeyFE(jf.path);
      const colName = `${fname}_${colKey}`;
      if (!map.has(colName)) map.set(colName, jf);
    }
  }
  return map;
};

const openExportFieldsModal = () => {
  const config = loadExportFieldConfig();
  const allDataKeys = [...new Set(state.results.flatMap((r) => Object.keys(r.data || {})))];

  // Columns that have __raw in already-loaded results (actual re-format at export possible)
  const hasRawInData = new Set(
    allDataKeys.filter(k => k.endsWith('__raw')).map(k => k.slice(0, -5))
  );

  // Columns from task config that have jsonFields (configured for re-format, may need re-run)
  const taskJsonColsMap = getTaskJsonColsMap(state.currentTask);

  // Union: show JSON config UI for any column in either set
  const rawBackedCols = new Set([...hasRawInData, ...taskJsonColsMap.keys()]);

  const fieldKeys = [
    ...new Set([
      "_url", "_page", "_detailUrl",
      ...allDataKeys.filter(k => !k.endsWith('__raw')),
    ]),
  ];
  // Delta fields = fields that actually have changes in loaded results
  const deltaFieldKeys = [...new Set(
    state.results.flatMap((r) => (r.fieldChanges || []).map((c) => c.fieldName))
  )];
  const uniqueSel = `<select class="form-control" id="ef-unique-field" style="margin-bottom:12px">
    <option value="">— не вибрано —</option>
    ${fieldKeys.map((k) => `<option value="${escHtml(k)}" ${config.uniqueField === k ? "selected" : ""}>${escHtml(k)}</option>`).join("")}
  </select>`;
  const rows = fieldKeys.map((key) => {
    const checked = !config.fields?.length || config.fields.includes(key);
    const alias = config.labels?.[key] || key;
    const ftype = config.fieldTypes?.[key] || "text";
    const isAggr = (config.aggregateFields || []).includes(key);
    const isRawBacked = rawBackedCols.has(key);
    const hasActualRaw = hasRawInData.has(key); // can actually re-format now
    // Default format: from saved export config, then from task config, then 'join'
    const savedJcfg = (config.jsonConfig || []).find(c => c.column === key) || {};
    const taskJcfg  = taskJsonColsMap.get(key) || {};
    const jfmt = savedJcfg.format || taskJcfg.format || 'join';
    const isTpl = jfmt === 'template';
    const hasSep = jfmt !== 'first' && jfmt !== 'count' && jfmt !== 'json';
    const jsonRow = isRawBacked ? `
      <div class="ef-json-row" data-col="${escHtml(key)}" style="padding:3px 0 5px 22px;display:flex;gap:4px;align-items:center;flex-wrap:nowrap;background:var(--bg-2,#f8fafc);border-radius:0 0 4px 4px;margin:0 0 6px">
        <span style="font-size:10px;color:var(--primary);font-weight:600;white-space:nowrap">⬡ JSON</span>
        <select class="form-control ef-json-format" style="font-size:11px;width:140px;flex-shrink:0"
                onchange="(()=>{const p=this.closest('.ef-json-row');const v=this.value;p.querySelector('.ef-json-tpl').style.display=v==='template'?'':'none';p.querySelector('.ef-json-sep').style.display=(v!=='first'&&v!=='count'&&v!=='json')?'':'none'})()">
          <option value="join"     ${jfmt==='join'    ?'selected':''}>через роздільник</option>
          <option value="template" ${jfmt==='template'?'selected':''}>шаблон {поле}</option>
          <option value="first"    ${jfmt==='first'   ?'selected':''}>перший елемент</option>
          <option value="count"    ${jfmt==='count'   ?'selected':''}>кількість</option>
          <option value="json"     ${jfmt==='json'    ?'selected':''}>JSON масив</option>
        </select>
        <input class="form-control ef-json-tpl" style="font-size:11px;font-family:monospace;flex:1;min-width:100px;display:${isTpl?'':'none'}"
               placeholder="{brand_name} ({industrial_code})" value="${escHtml(savedJcfg.template || taskJcfg.template ||'')}">
        <input class="form-control ef-json-sep" style="font-size:11px;font-family:monospace;width:60px;display:${hasSep?'':'none'}"
               placeholder="${isTpl?' | ':', '}" value="${escHtml(savedJcfg.separator || taskJcfg.separator ||'')}">
        ${!hasActualRaw ? `<span style="font-size:10px;color:var(--warning,#d97706);white-space:nowrap"
              title="Запустіть парсер повторно щоб застосувати зміни формату до поточних записів">⚠ потребує перезапуску</span>` : ''}
      </div>` : '';
    return `<div class="export-field-row" data-field="${escHtml(key)}" style="margin-bottom:${isRawBacked?'0':'6px'}">
      <div style="display:flex;gap:6px;align-items:center">
        <input type="checkbox" ${checked ? "checked" : ""} style="flex:0 0 16px" />
        <span style="flex:0 0 160px;font-size:13px;font-weight:600">${escHtml(key)}${isRawBacked?' <span title="Поле з JSON масиву" style="font-size:10px;color:var(--primary);margin-left:3px">⬡</span>':''}</span>
        <input type="text" class="form-control ef-label" value="${escHtml(alias)}" placeholder="${escHtml(key)}" style="flex:1;min-width:80px" />
        <select class="form-control ef-type" style="flex:0 0 90px">
          <option value="text" ${ftype === "text" ? "selected" : ""}>Текст</option>
          <option value="numeric" ${ftype === "numeric" ? "selected" : ""}>Число</option>
        </select>
        <label style="flex:0 0 80px;font-size:12px;display:flex;align-items:center;gap:4px">
          <input type="checkbox" class="ef-aggr" ${isAggr ? "checked" : ""} /> Сума
        </label>
      </div>${jsonRow}
    </div>`;
  }).join("");
  const isDelta = config.mode === "delta";
  const deltaFieldChecks = deltaFieldKeys.map((f) => {
    const checked = !config.deltaFields?.length || config.deltaFields.includes(f);
    return `<label style="display:flex;align-items:center;gap:6px;font-size:13px;margin-bottom:4px">
      <input type="checkbox" class="ef-delta-field" value="${escHtml(f)}" ${checked ? "checked" : ""}/>
      ${escHtml(f)}
    </label>`;
  }).join("") || "<span style='color:#888;font-size:12px'>Немає змін у завантажених результатах</span>";

  document.getElementById("export-fields-list").innerHTML =
    `<div style="margin-bottom:8px"><label style="font-size:12px;font-weight:600">Унікальне поле (дедуплікація):</label>${uniqueSel}</div>
     <div style="display:flex;gap:6px;font-size:11px;font-weight:600;margin-bottom:4px;padding:0 2px">
       <span style="flex:0 0 16px"></span><span style="flex:0 0 160px">Поле</span>
       <span style="flex:1">Мітка</span><span style="flex:0 0 90px">Тип</span><span style="flex:0 0 80px">Агрег.</span>
     </div>${rows}
     <hr style="margin:12px 0"/>
     <div style="margin-bottom:8px">
       <label style="font-size:12px;font-weight:600;display:flex;align-items:center;gap:8px">
         <input type="checkbox" id="ef-delta-mode" ${isDelta ? "checked" : ""}/>
         Delta-режим — розрахунок змін по полях
       </label>
     </div>
     <div id="ef-delta-section" style="display:${isDelta ? "block" : "none"};background:#f8f9ff;border-radius:6px;padding:10px;margin-bottom:8px">
       <div style="display:flex;gap:10px;margin-bottom:8px">
         <label style="flex:1;font-size:12px">Від<input type="date" id="ef-date-from" class="form-control" value="${escHtml(config.dateFrom||"")}" /></label>
         <label style="flex:1;font-size:12px">До<input type="date" id="ef-date-to" class="form-control" value="${escHtml(config.dateTo||"")}" /></label>
       </div>
       <div style="font-size:12px;font-weight:600;margin-bottom:6px">Поля для delta:</div>
       ${deltaFieldChecks}
     </div>`;

  document.getElementById("ef-delta-mode")?.addEventListener("change", (e) => {
    document.getElementById("ef-delta-section").style.display = e.target.checked ? "block" : "none";
  });
  document.getElementById("export-fields-modal").classList.add("open");
};

const applyExportFieldConfig = () => {
  const rows = Array.from(document.querySelectorAll("#export-fields-list .export-field-row"));
  const selected = [], labels = {}, fieldTypes = {}, aggregateFields = [], jsonConfig = [];
  rows.forEach((row) => {
    const key = row.dataset.field;
    if (!key) return;
    const cb = row.querySelector("input[type='checkbox']");
    const labelInput = row.querySelector(".ef-label");
    const typeSelect = row.querySelector(".ef-type");
    const aggrCb = row.querySelector(".ef-aggr");
    if (cb?.checked) selected.push(key);
    const alias = labelInput?.value.trim();
    if (alias && alias !== key) labels[key] = alias;
    if (typeSelect?.value && typeSelect.value !== "text") fieldTypes[key] = typeSelect.value;
    if (aggrCb?.checked) aggregateFields.push(key);
    // Collect JSON format config for raw-backed columns
    const jsonRow = row.querySelector(".ef-json-row");
    if (jsonRow) {
      const fmt    = jsonRow.querySelector(".ef-json-format")?.value || "join";
      const tpl    = jsonRow.querySelector(".ef-json-tpl")?.value?.trim() || null;
      const sep    = jsonRow.querySelector(".ef-json-sep")?.value || null;
      jsonConfig.push({ column: key, format: fmt, template: tpl || null, separator: sep || null });
    }
  });
  const fieldKeys = rows.map((r) => r.dataset.field).filter(Boolean);
  if (!selected.length) selected.push(...fieldKeys);
  const uniqueField = document.getElementById("ef-unique-field")?.value || null;
  const isDelta = document.getElementById("ef-delta-mode")?.checked || false;
  const deltaFields = isDelta
    ? [...document.querySelectorAll(".ef-delta-field:checked")].map((cb) => cb.value)
    : [];
  const dateFrom = document.getElementById("ef-date-from")?.value || null;
  const dateTo = document.getElementById("ef-date-to")?.value || null;
  saveExportFieldConfig({ fields: selected, labels, fieldTypes, uniqueField: uniqueField || null, aggregateFields,
    mode: isDelta ? "delta" : null, deltaFields, dateFrom, dateTo, jsonConfig });
  UI.toast("Налаштування полів збережено", "success");
  document.getElementById("export-fields-modal").classList.remove("open");
};

const getExportParams = () => {
  const config = loadExportFieldConfig();
  const params = {};
  if (config.fields?.length) params.fields = config.fields;
  const labels = Object.fromEntries(Object.entries(config.labels || {}).filter(([k, v]) => v && v !== k));
  if (Object.keys(labels).length) params.fieldLabels = JSON.stringify(labels);
  if (config.fieldTypes && Object.keys(config.fieldTypes).length) params.fieldTypes = JSON.stringify(config.fieldTypes);
  if (config.uniqueField) params.uniqueField = config.uniqueField;
  if (config.aggregateFields?.length) params.aggregateFields = config.aggregateFields;
  if (config.mode) params.mode = config.mode;
  if (config.deltaFields?.length) params.deltaFields = config.deltaFields;
  if (config.dateFrom) params.dateFrom = config.dateFrom;
  if (config.dateTo) params.dateTo = config.dateTo;
  if (config.jsonConfig?.length) params.jsonConfig = JSON.stringify(config.jsonConfig);
  const filters = getResultsFilters();
  if (filters.status) params.status = filters.status;
  if (filters.changed) params.changed = filters.changed;
  if (filters.search) params.search = filters.search;
  if (filters.runId) params.runId = filters.runId;
  return params;
};

const deSetPeriod = (preset) => {
  const fmt = (d) => d.toISOString().slice(0, 10);
  const from = document.getElementById("de-filter-from");
  const to = document.getElementById("de-filter-to");
  if (!from || !to) return;
  if (preset === "clear") { from.value = ""; to.value = ""; return; }
  const now = new Date();
  const toDate = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (preset === "today") { from.value = fmt(toDate); to.value = fmt(toDate); }
  else if (preset === "week") { const f = new Date(toDate); f.setDate(f.getDate() - 6); from.value = fmt(f); to.value = fmt(toDate); }
  else if (preset === "month") { const f = new Date(toDate); f.setDate(f.getDate() - 29); from.value = fmt(f); to.value = fmt(toDate); }
};

const _renderDomainFieldRows = (fields, savedTypes = {}, savedAggr = [], savedUnique = null) => {
  const uniqueOpts = `<option value="">— не вибрано —</option>` +
    fields.map((f) => `<option value="${escHtml(f)}" ${savedUnique === f ? "selected" : ""}>${escHtml(f)}</option>`).join("");
  const rows = fields.map((f) => {
    const ftype = savedTypes[f] || "text";
    const isAggr = savedAggr.includes(f);
    return `<div class="de-field-row" data-field="${escHtml(f)}" style="display:flex;gap:8px;align-items:center;padding:4px 0;border-bottom:1px solid #f0f0f0">
      <span style="flex:1;font-size:13px">${escHtml(f)}</span>
      <select class="form-control de-ftype" style="flex:0 0 100px;padding:2px 6px;font-size:12px">
        <option value="text" ${ftype==="text"?"selected":""}>Текст</option>
        <option value="numeric" ${ftype==="numeric"?"selected":""}>Число</option>
      </select>
      <label style="flex:0 0 70px;font-size:12px;display:flex;align-items:center;gap:4px;white-space:nowrap">
        <input type="checkbox" class="de-aggr-cb" ${isAggr?"checked":""}/> Сума
      </label>
    </div>`;
  }).join("");
  return { uniqueOpts, rows };
};

const openDomainExportModal = async () => {
  let modal = document.getElementById("domain-export-modal");
  if (!modal) {
    modal = document.createElement("div");
    modal.id = "domain-export-modal";
    modal.className = "modal-overlay";
    modal.innerHTML = `<div class="modal" style="max-width:540px;max-height:90vh;display:flex;flex-direction:column">
      <div class="modal-header"><h3>Експорт по домену</h3>
        <button onclick="document.getElementById('domain-export-modal').classList.remove('open')" class="btn-icon">✕</button>
      </div>
      <div class="modal-body" style="display:flex;flex-direction:column;gap:12px;overflow-y:auto;flex:1">
        <div style="display:flex;gap:8px">
          <div style="flex:1">
            <label style="font-size:12px;font-weight:600">Домен</label>
            <select id="de-domain" class="form-control"></select>
          </div>
          <div style="flex:0 0 110px">
            <label style="font-size:12px;font-weight:600">Формат</label>
            <select id="de-format" class="form-control">
              <option value="json">JSON</option><option value="csv">CSV</option>
              <option value="excel">Excel</option><option value="txt">TXT</option>
            </select>
          </div>
        </div>
        <div id="de-tasks-info" style="font-size:12px;color:#666"></div>
        <div style="font-size:12px;font-weight:600">Унікальне поле (дедуплікація):</div>
        <select id="de-unique" class="form-control"></select>
        <div id="de-fields-section" style="display:none">
          <div style="font-size:12px;font-weight:600;margin-bottom:6px">Поля:</div>
          <div style="display:flex;gap:6px;font-size:11px;color:#888;margin-bottom:4px">
            <span style="flex:1">Назва</span><span style="flex:0 0 100px">Тип</span><span style="flex:0 0 70px">Агрег.</span>
          </div>
          <div id="de-fields-list"></div>
          <hr style="margin:12px 0"/>
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px">
            <span style="font-size:12px;font-weight:600">Фільтр за часом:</span>
            <span style="display:flex;gap:4px">
              <button type="button" class="btn btn-ghost btn-sm" style="font-size:11px;padding:2px 8px" onclick="deSetPeriod('today')">Сьогодні</button>
              <button type="button" class="btn btn-ghost btn-sm" style="font-size:11px;padding:2px 8px" onclick="deSetPeriod('week')">7 днів</button>
              <button type="button" class="btn btn-ghost btn-sm" style="font-size:11px;padding:2px 8px" onclick="deSetPeriod('month')">30 днів</button>
              <button type="button" class="btn btn-ghost btn-sm" style="font-size:11px;padding:2px 8px" onclick="deSetPeriod('clear')">✕</button>
            </span>
          </div>
          <div style="display:flex;gap:10px;margin-bottom:4px">
            <label style="flex:1;font-size:12px">Від<input type="date" id="de-filter-from" class="form-control"/></label>
            <label style="flex:1;font-size:12px">До<input type="date" id="de-filter-to" class="form-control"/></label>
          </div>
          <hr style="margin:12px 0"/>
          <label style="font-size:12px;font-weight:600;display:flex;align-items:center;gap:8px;margin-bottom:8px">
            <input type="checkbox" id="de-delta-mode"/>
            Delta-режим (розрахунок змін: продажі / надходження)
          </label>
          <div id="de-delta-section" style="display:none;background:#f8f9ff;border-radius:6px;padding:10px">
            <div style="display:flex;gap:10px;margin-bottom:8px">
              <label style="flex:1;font-size:12px">Від<input type="date" id="de-date-from" class="form-control"/></label>
              <label style="flex:1;font-size:12px">До<input type="date" id="de-date-to" class="form-control"/></label>
            </div>
            <div style="font-size:12px;font-weight:600;margin-bottom:6px">Поля для delta (залиш порожнім = всі зі змінами):</div>
            <div id="de-delta-fields-list"></div>
          </div>
        </div>
        <div id="de-loading" style="display:none;text-align:center;padding:12px;color:#666">Завантаження полів...</div>
      </div>
      <div class="modal-footer">
        <button class="btn btn-secondary" onclick="document.getElementById('domain-export-modal').classList.remove('open')">Скасувати</button>
        <button class="btn btn-primary" onclick="doDomainExport()">Завантажити</button>
      </div>
    </div>`;
    document.body.appendChild(modal);

    document.getElementById("de-domain").addEventListener("change", async (e) => {
      const domain = e.target.value;
      if (!domain) return;
      document.getElementById("de-loading").style.display = "block";
      document.getElementById("de-fields-section").style.display = "none";
      document.getElementById("de-tasks-info").textContent = "";
      try {
        const { fields } = await API.results.getDomainFields(domain);
        document.getElementById("de-loading").style.display = "none";
        if (!fields.length) { document.getElementById("de-tasks-info").textContent = "Немає результатів для цього домену"; return; }
        const { uniqueOpts, rows } = _renderDomainFieldRows(fields);
        document.getElementById("de-unique").innerHTML = uniqueOpts;
        document.getElementById("de-fields-list").innerHTML = rows;
        document.getElementById("de-delta-fields-list").innerHTML = fields.map((f) =>
          `<label style="display:flex;align-items:center;gap:6px;font-size:13px;margin-bottom:4px">
            <input type="checkbox" class="de-delta-field-cb" value="${escHtml(f)}"/> ${escHtml(f)}
          </label>`).join("");
        document.getElementById("de-fields-section").style.display = "block";
        document.getElementById("de-delta-mode").addEventListener("change", (e) => {
          document.getElementById("de-delta-section").style.display = e.target.checked ? "block" : "none";
        });
      } catch {
        document.getElementById("de-loading").style.display = "none";
        document.getElementById("de-tasks-info").textContent = "Помилка завантаження полів";
      }
    });
  }
  modal.classList.add("open");
  try {
    const { domains } = await API.results.getDomains();
    const sel = document.getElementById("de-domain");
    sel.innerHTML = `<option value="">— оберіть домен —</option>` +
      domains.map((d) => `<option value="${escHtml(d.domain)}">${escHtml(d.domain)} (${d.taskCount} задач)</option>`).join("");
    document.getElementById("de-unique").innerHTML = "<option value=''>— оберіть домен —</option>";
    document.getElementById("de-fields-list").innerHTML = "";
    document.getElementById("de-fields-section").style.display = "none";
  } catch { UI.toast("Помилка завантаження доменів", "error"); }
};

const doDomainExport = async () => {
  const domain = document.getElementById("de-domain")?.value;
  if (!domain) return UI.toast("Оберіть домен", "error");
  const fmt = document.getElementById("de-format")?.value || "json";
  const uniqueField = document.getElementById("de-unique")?.value || null;
  const fieldTypes = {}, aggregateFields = [];
  document.querySelectorAll("#de-fields-list .de-field-row").forEach((row) => {
    const f = row.dataset.field;
    const t = row.querySelector(".de-ftype")?.value;
    if (t && t !== "text") fieldTypes[f] = t;
    if (row.querySelector(".de-aggr-cb")?.checked) aggregateFields.push(f);
  });
  const isDelta = document.getElementById("de-delta-mode")?.checked;
  const deltaFields = isDelta
    ? [...document.querySelectorAll(".de-delta-field-cb:checked")].map((cb) => cb.value)
    : [];
  const dateFrom = document.getElementById("de-date-from")?.value || null;
  const dateTo = document.getElementById("de-date-to")?.value || null;
  const filterFrom = document.getElementById("de-filter-from")?.value || null;
  const filterTo = document.getElementById("de-filter-to")?.value || null;
  try {
    UI.toast("Генерую файл...", "info");
    const extra = {};
    if (uniqueField) extra.uniqueField = uniqueField;
    if (aggregateFields.length) extra.aggregateFields = aggregateFields;
    if (Object.keys(fieldTypes).length) extra.fieldTypes = JSON.stringify(fieldTypes);
    if (isDelta) { extra.mode = "delta"; if (deltaFields.length) extra.deltaFields = deltaFields; }
    if (dateFrom) extra.dateFrom = dateFrom;
    if (dateTo) extra.dateTo = dateTo;
    if (filterFrom) extra.filterFrom = filterFrom;
    if (filterTo) extra.filterTo = filterTo;
    const { blob, filename } = await API.results.exportByDomain(domain, fmt, extra);
    const url = URL.createObjectURL(blob);
    Object.assign(document.createElement("a"), { href: url, download: filename }).click();
    URL.revokeObjectURL(url);
    document.getElementById("domain-export-modal").classList.remove("open");
  } catch (e) { UI.toast(e.message, "error"); }
};

const loadResults = async () => {
  if (!state.selectedTaskId) {
    UI.setHtml(
      "results-content-empty",
      '<div class="empty-state">Оберіть задачу у вкладці «Задачі» і натисніть «Результати»</div>',
    );
    UI.setHtml("results-thead", "");
    UI.setHtml("results-tbody", "");
    return;
  }

  try {
    const filters = getResultsFilters();
    const [resultsData, runsData, taskData] = await Promise.all([
      API.results.list(state.selectedTaskId, { limit: 100, ...filters }),
      API.results.runs(state.selectedTaskId),
      API.tasks.get(state.selectedTaskId),
    ]);

    const task = taskData.task;
    const items = resultsData.items;
    const runs = runsData.runs;
    const selectedRunId = filters.runId || "";

    state.results = items;
    state.currentTask = task;
    const visibleItems = filterResultsItems(items, filters.search);

    document.getElementById("results-task-name").textContent = task.name;

    // Runs dropdown
    const runsOpts = runs
      .map(
        (r) =>
          `<option value="${r._id}"${
            r._id === selectedRunId ? " selected" : ""
          }>${new Date(r.createdAt).toLocaleString()} (${r.count} records)</option>`,
      )
      .join("");
    UI.setHtml(
      "runs-select",
      `<option value="">Всі запуски</option>${runsOpts}`,
    );

    renderResultsTable(visibleItems);
    UI.setHtml(
      "results-total",
      `${visibleItems.length} / ${resultsData.total} записів`,
    );

    // Load sub-tasks for this task
    loadSubTasks(state.selectedTaskId);
  } catch (err) {
    UI.toast("Не вдалося завантажити результати: " + err.message, "error");
  }
};

// ── Sub-tasks ─────────────────────────────────────────────────────────────

const loadSubTasks = async (taskId) => {
  const section = document.getElementById("subtasks-section");
  try {
    const { items } = await API.subtasks.list(taskId);
    if (!items.length) {
      section.style.display = "none";
      return;
    }

    section.style.display = "block";
    UI.setHtml("subtasks-count", `${items.length} підзадач`);
    UI.setHtml("subtasks-list", items.map(renderSubTaskRow).join(""));
  } catch {
    section.style.display = "none";
  }
};

const renderSubTaskRow = (st) => {
  const statusCls =
    st.status === "error"
      ? "danger"
      : st.status === "running"
        ? "warning"
        : "success";
  const lastParsed = st.lastParsedAt
    ? new Date(st.lastParsedAt).toLocaleString()
    : "—";
  const nextRun = st.schedule?.nextRun
    ? new Date(st.schedule.nextRun).toLocaleString()
    : "—";
  const enabled = st.schedule?.enabled;
  return `
    <div class="card" style="margin-bottom:8px;padding:12px 16px">
      <div class="flex-gap" style="align-items:flex-start;gap:12px">
        <div style="flex:1;min-width:0">
          <div style="font-size:13px;font-weight:500;word-break:break-all">${escHtml(st.url)}</div>
          <div style="font-size:12px;color:var(--text-2);margin-top:4px;display:flex;gap:16px;flex-wrap:wrap">
            <span>Статус: <span class="badge badge-${statusCls}">${st.status}</span></span>
            <span>Запусків: ${st.totalRuns} (змін: ${st.changedRuns})</span>
            <span>Останній: ${lastParsed}</span>
            <span>Наступний: ${nextRun}</span>
            <span>Інтервал: ${st.schedule?.intervalMinutes ?? 60} хв</span>
          </div>
        </div>
        <div class="flex-gap" style="flex-shrink:0;gap:6px">
          <button class="btn btn-xs btn-ghost" onclick="showSubTaskHistory('${st.parentTaskId}','${st._id}','${escHtml(st.url)}')">Історія</button>
          <button class="btn btn-xs btn-ghost" onclick="runSubTaskNow('${st.parentTaskId}','${st._id}',this)">▶ Запустити</button>
          <button class="btn btn-xs ${enabled ? "btn-ghost" : "btn-primary"}" onclick="toggleSubTask('${st.parentTaskId}','${st._id}',${!enabled},this)">${enabled ? "Пауза" : "Увімкнути"}</button>
        </div>
      </div>
    </div>`;
};

const showSubTaskHistory = async (taskId, subTaskId, url) => {
  state.currentSubTask = { taskId, subTaskId };
  document.getElementById("subtask-history-title").textContent =
    `Історія: ${url.slice(0, 60)}`;
  document.getElementById("subtask-history-body").innerHTML =
    '<div style="text-align:center;padding:20px">Завантаження…</div>';
  document.getElementById("subtask-history-modal").classList.add("open");

  try {
    const { history, totalRuns, changedRuns } = await API.subtasks.history(
      taskId,
      subTaskId,
    );
    document.getElementById("subtask-history-stats").innerHTML =
      `<span>Всього запусків: <b>${totalRuns}</b></span><span>Змін: <b>${changedRuns}</b></span>`;

    if (!history.length) {
      document.getElementById("subtask-history-body").innerHTML =
        '<div class="empty-state">Запусків ще немає</div>';
      return;
    }

    document.getElementById("subtask-history-body").innerHTML = history
      .map((h) => {
        const icon = h.error ? "✗" : h.changed ? "↑" : "=";
        const cls = h.error ? "danger" : h.changed ? "success" : "";
        const dataHtml = h.data
          ? `<pre style="font-size:11px;background:var(--bg-2);border-radius:4px;padding:8px;margin-top:6px;overflow:auto;max-height:200px">${escHtml(JSON.stringify(h.data, null, 2))}</pre>`
          : "";
        return `
        <div style="border-bottom:1px solid var(--border);padding:10px 0">
          <div class="flex-gap">
            <span class="badge badge-${cls}" style="width:20px;text-align:center">${icon}</span>
            <span style="font-size:13px">${new Date(h.parsedAt).toLocaleString()}</span>
            <span style="font-size:12px;color:var(--text-2)">${h.duration ? h.duration + " мс" : ""}</span>
            ${h.error ? `<span style="color:var(--danger);font-size:12px">${escHtml(h.error)}</span>` : ""}
            ${h.changed ? '<span style="font-size:12px;color:var(--success)">дані змінились</span>' : ""}
          </div>
          ${dataHtml}
        </div>`;
      })
      .join("");
  } catch (err) {
    document.getElementById("subtask-history-body").innerHTML =
      `<div style="color:var(--danger)">${err.message}</div>`;
  }
};

const exportSubTaskHistory = async (format) => {
  if (!state.currentSubTask.taskId || !state.currentSubTask.subTaskId) return;

  try {
    const { blob, filename } = await API.subtasks.exportHistory(
      state.currentSubTask.taskId,
      state.currentSubTask.subTaskId,
      format,
    );
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    UI.toast(`Експортовано як ${format.toUpperCase()}`, "success");
  } catch (err) {
    UI.toast("Помилка експорту: " + err.message, "error");
  }
};

const runSubTaskNow = async (taskId, subTaskId, btn) => {
  UI.loading(btn, true);
  try {
    await API.subtasks.runNow(taskId, subTaskId);
    UI.toast("Підзадачу запущено", "success");
    loadSubTasks(taskId);
  } catch (err) {
    UI.toast(err.message, "error");
  } finally {
    UI.loading(btn, false);
  }
};

const toggleSubTask = async (taskId, subTaskId, enabled, btn) => {
  UI.loading(btn, true);
  try {
    await API.subtasks.update(taskId, subTaskId, { enabled });
    loadSubTasks(taskId);
  } catch (err) {
    UI.toast(err.message, "error");
  } finally {
    UI.loading(btn, false);
  }
};

const disableSubTask = async (taskId, subTaskId) => {
  if (!UI.confirm("Видалити цю підзадачу?")) return;
  try {
    await API.subtasks.disable(taskId, subTaskId);
    UI.toast("Підзадачу відключено", "success");
    loadSubTasks(taskId);
  } catch (err) {
    UI.toast(err.message, "error");
  }
};

// ── Потоки по проксі в моніторі (подія lanes:state) ───────────────────────
const Lanes = (() => {
  let snap = null; // останній знімок
  let receivedAt = 0;
  let tick = null;
  const box = () => document.getElementById("live-monitor-lanes");

  const clock = (ms) => {
    const s = Math.max(0, Math.ceil(ms / 1000));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  };

  const stateCell = (l) => {
    const left = l.leftMs != null ? l.leftMs - (Date.now() - receivedAt) : null;
    switch (l.state) {
      case "request": return `<span class="lane-st lane-st-req">запит</span>`;
      case "pause": return `<span class="lane-st">пауза ${clock(left)}</span>`;
      case "limit": return `<span class="lane-st lane-st-limit">ліміт сайту ${clock(left)}</span>`;
      case "dead": return `<span class="lane-st lane-st-dead" title="${escHtml(l.error || "")}">зупинився: ${escHtml(l.error || "помилка")}</span>`;
      case "done": return `<span class="lane-st">завершив</span>`;
      default: return `<span class="lane-st">очікує</span>`;
    }
  };

  const render = () => {
    const el = box();
    if (!el || !snap) return;
    const lanes = snap.lanes || [];
    const alive = lanes.filter((l) => l.state !== "dead" && l.state !== "done").length;
    const checked = lanes.reduce((s, l) => s + l.probes, 0);
    const found = lanes.reduce((s, l) => s + l.found, 0);
    el.hidden = false;
    el.innerHTML = `
      <div class="lanes-head">
        <span class="lanes-title">Потоки: ${alive} з ${lanes.length} працюють</span>
        <span class="lanes-sum">перевірено ${checked}, знайдено ${found}${snap.accepted != null ? `, збережено до № ${escHtml(String(snap.accepted))}` : ""}</span>
      </div>
      <div class="table-wrap">
        <table class="lanes-table">
          <thead><tr><th>Проксі</th><th>Стан</th><th>Номер</th><th class="num">Перевірено</th><th class="num">Знайдено</th></tr></thead>
          <tbody>${lanes
            .map(
              (l) => `<tr class="${l.state === "dead" ? "lane-dead" : ""}">
                <td class="lane-proxy">${escHtml(l.proxy)}</td>
                <td>${stateCell(l)}</td>
                <td class="num">${l.id != null ? escHtml(String(l.id)) : "—"}</td>
                <td class="num">${l.probes}</td>
                <td class="num">${l.found}</td>
              </tr>`,
            )
            .join("")}</tbody>
        </table>
      </div>`;
    // Відлік пауз — раз на секунду, поки є що відлічувати
    const counting = lanes.some((l) => (l.state === "pause" || l.state === "limit") && l.leftMs != null);
    if (counting && !tick) tick = setInterval(render, 1000);
    if (!counting && tick) { clearInterval(tick); tick = null; }
  };

  const update = (ev) => {
    snap = ev;
    receivedAt = Date.now();
    render();
  };

  const reset = () => {
    snap = null;
    clearInterval(tick);
    tick = null;
    const el = box();
    if (el) { el.hidden = true; el.innerHTML = ""; }
  };

  return { update, reset };
})();

// ── Live Monitor ──────────────────────────────────────────────────────────

const LiveMonitor = (() => {
  let source = null;
  let timer = null;
  let startTime = 0;
  let stats = { records: 0, pages: 0 };
  // pageKey → { el, detailsEl, records, done }
  const pages = new Map();

  const $ = (id) => document.getElementById(id);

  const open = (taskId, taskName) => {
    // Reset state
    pages.clear();
    stats = { records: 0, pages: 0, maxPages: 0, paginationEnabled: false };
    Lanes.reset();
    $("live-monitor-body").innerHTML = "";
    $("live-monitor-footer").innerHTML = "";
    $("live-monitor-title").textContent = taskName || "Моніторинг";
    $("live-monitor-indicator").style.background = "var(--warning)";
    $("live-monitor-modal").classList.add("open");

    // Start timer
    startTime = Date.now();
    clearInterval(timer);
    timer = setInterval(() => {
      const s = Math.floor((Date.now() - startTime) / 1000);
      const mm = String(Math.floor(s / 60)).padStart(2, "0");
      const ss = String(s % 60).padStart(2, "0");
      $("live-monitor-timer").textContent = `${mm}:${ss}`;
    }, 1000);

    // Connect SSE
    close();
    source = new EventSource(API.tasks.liveUrl(taskId));
    source.onmessage = (e) => handleEvent(JSON.parse(e.data));
    source.onerror = () => {
      setStatus("error");
      setFooter("З'єднання втрачено");
    };
  };

  const close = () => {
    source?.close();
    source = null;
  };

  const handleEvent = (ev) => {
    switch (ev.type) {
      case "connected":
        break;

      case "lanes:state":
        Lanes.update(ev);
        break;

      case "run:start":
        $("live-monitor-title").textContent = ev.taskName || "Моніторинг";
        stats.maxPages = ev.maxPages || 0;
        stats.paginationEnabled = !!ev.paginationEnabled;
        appendLine(
          `<span style="color:var(--text-2)">▶ Запуск  runId: ${(ev.runId || "").slice(0, 8)}…</span>`,
        );
        break;

      case "page:start": {
        const key = pageKey(ev);
        const el = appendPageRow(key, ev.method, ev.url, ev.page);
        pages.set(key, { el, detailsEl: null, records: 0, done: false });
        break;
      }

      case "page:fetch": {
        const entry = pages.get(pageKey(ev));
        if (entry) updatePageFetch(entry.el, ev.status);
        break;
      }

      case "page:done": {
        const key = pageKey(ev);
        const entry = pages.get(key);
        if (entry) {
          updatePageDone(entry.el, ev.records, ev.duration);
          entry.records = ev.records;
          entry.done = true;
        }
        stats.records += ev.records || 0;
        stats.pages++;
        updateFooter();
        break;
      }

      case "page:error": {
        const entry = pages.get(pageKey(ev));
        if (entry) updatePageError(entry.el, ev.error);
        break;
      }

      case "detail:start": {
        const pKey = pageKey(ev);
        const entry = pages.get(pKey);
        if (!entry) break;
        if (!entry.detailsEl) {
          entry.detailsEl = document.createElement("div");
          entry.detailsEl.style.cssText =
            "padding-left:20px;border-left:2px solid var(--border);margin-left:10px;margin-top:2px";
          entry.el.parentNode.insertBefore(
            entry.detailsEl,
            entry.el.nextSibling,
          );
        }
        const row = document.createElement("div");
        row.id = detailRowId(ev);
        row.style.cssText =
          "padding:2px 0;color:var(--text-2);display:flex;gap:8px;align-items:baseline";
        row.innerHTML = `<span>↳</span><span style="flex:1;word-break:break-all">${escHtml(trimUrl(ev.url))}</span><span class="badge">…</span>`;
        entry.detailsEl.appendChild(row);
        scrollBottom();
        break;
      }

      case "detail:done": {
        const row = document.getElementById(detailRowId(ev));
        if (!row) break;
        const previewStr = previewText(ev.preview);
        row.innerHTML = `
          <span>↳</span>
          <span style="flex:1;word-break:break-all">${escHtml(trimUrl(ev.url))}</span>
          <span class="badge badge-success">${ev.status}</span>
          ${previewStr ? `<span style="color:var(--text-2);font-size:11px">${escHtml(previewStr)}</span>` : ""}
          <span style="color:var(--text-2);font-size:11px">${ev.duration}ms</span>`;
        break;
      }

      case "detail:error": {
        const row = document.getElementById(detailRowId(ev));
        if (!row) break;
        row.innerHTML = `<span>↳</span><span style="flex:1;word-break:break-all">${escHtml(trimUrl(ev.url))}</span><span class="badge badge-danger">✗</span><span style="color:var(--danger);font-size:11px">${escHtml(ev.error || "")}</span>`;
        break;
      }

      case "follow:start": {
        const rowId = `fw-${(ev.runId||'').slice(0,6)}-${ev.field}-${ev.index}`;
        appendLine(`<div id="${rowId}" style="display:flex;gap:8px;align-items:baseline;padding-left:20px;border-left:2px solid var(--primary,#2563eb);margin-left:10px;font-size:12px;color:var(--text-2)">
          <span style="color:var(--primary)">⤷</span>
          <span style="color:var(--primary);font-weight:600">${escHtml(ev.field)}</span>
          <span style="flex:1;word-break:break-all">${escHtml(trimUrl(ev.url))}</span>
          <span class="badge">…</span>
        </div>`);
        break;
      }

      case "follow:done": {
        const rowId = `fw-${(ev.runId||'').slice(0,6)}-${ev.field}-${ev.index}`;
        const row = document.getElementById(rowId);
        const previewStr = previewText(ev.preview);
        const html = `<span style="color:var(--primary)">⤷</span><span style="color:var(--primary);font-weight:600">${escHtml(ev.field)}</span><span style="flex:1;word-break:break-all">${escHtml(trimUrl(ev.url))}</span><span class="badge badge-success">✓</span>${previewStr ? `<span style="color:var(--text-2);font-size:11px">${escHtml(previewStr)}</span>` : ''}`;
        if (row) { row.style.display = 'flex'; row.style.gap = '8px'; row.style.alignItems = 'baseline'; row.innerHTML = html; }
        break;
      }

      case "follow:error": {
        const rowId = `fw-${(ev.runId||'').slice(0,6)}-${ev.field}-${ev.index}`;
        const row = document.getElementById(rowId);
        const html = `<span style="color:var(--primary)">⤷</span><span style="color:var(--primary);font-weight:600">${escHtml(ev.field)}</span><span style="flex:1;word-break:break-all">${escHtml(trimUrl(ev.url))}</span><span class="badge badge-danger">✗</span><span style="color:var(--danger);font-size:11px">${escHtml(ev.error||'')}</span>`;
        if (row) row.innerHTML = html;
        else appendLine(`<span style="color:var(--danger)">⤷ [${escHtml(ev.field)}] ${escHtml(ev.error||'')}</span>`);
        break;
      }

      case "page:pagination": {
        if (ev.reason === "next") {
          appendLine(
            `<span style="color:var(--text-2);font-size:11px">→ сторінка ${ev.currentPage + 1}: ${escHtml(trimUrl(ev.nextUrl))}</span>`,
          );
        } else if (ev.reason === "no-next") {
          appendLine(
            `<span style="color:var(--warning);font-size:11px">⊘ пагінація зупинена (кнопка «далі» не знайдена, сторінка ${ev.currentPage})</span>`,
          );
        } else if (ev.reason === "same-url") {
          appendLine(
            `<span style="color:var(--warning);font-size:11px">⊘ пагінація зупинена (URL не змінився, сторінка ${ev.currentPage})</span>`,
          );
        }
        break;
      }

      case "run:complete":
        close();
        clearInterval(timer);
        setStatus("success");
        updateFooter(ev.totalRecords, ev.pages, ev.duration);
        appendLine(
          `<span style="color:var(--success);font-weight:600">✓ Завершено — ${ev.totalRecords} записів, ${ev.pages} сторінок, ${msToSec(ev.duration)}</span>`,
        );
        break;

      case "run:error":
        close();
        clearInterval(timer);
        setStatus("error");
        appendLine(
          `<span style="color:var(--danger);font-weight:600">✗ Помилка: ${escHtml(ev.error || "")}</span>`,
        );
        break;

      case "subtask:request":
        const statusClass =
          ev.status >= 400 || ev.status === 0
            ? "badge-danger"
            : ev.status >= 300
              ? "badge-warning"
              : "badge-success";
        const statusText = ev.status === 0 ? "ERR" : ev.status;
        appendLine(
          `<span style="color:var(--text-2);font-size:11px">🔗 Підзапит: ${ev.method} ${escHtml(trimUrl(ev.url))} → <span class="badge ${statusClass}">${statusText}</span> (${ev.duration}ms)${ev.error ? ` <span style="color:var(--danger)">${escHtml(ev.error)}</span>` : ""}</span>`,
        );
        break;
    }
  };

  // ── DOM helpers ──────────────────────────────────────────────────────────

  const appendLine = (html) => {
    const d = document.createElement("div");
    d.style.cssText = "padding:3px 0;border-bottom:1px solid var(--border)";
    d.innerHTML = html;
    $("live-monitor-body").appendChild(d);
    scrollBottom();
    return d;
  };

  const appendPageRow = (key, method, url, page) => {
    const d = appendLine(`
      <div style="display:flex;gap:8px;align-items:baseline" id="${CSS.escape("page-" + key)}">
        <span style="color:var(--text-2)">[${page}]</span>
        <span class="badge">${method}</span>
        <span style="flex:1;word-break:break-all">${escHtml(trimUrl(url))}</span>
        <span class="badge" id="${CSS.escape("ps-" + key)}">⏳</span>
      </div>`);
    return d;
  };

  const updatePageFetch = (el, status) => {
    const badge =
      el.querySelector(`[id^="ps-"]`) || el.querySelector(".badge:last-child");
    if (!badge) return;
    const cls =
      status >= 400
        ? "badge-danger"
        : status >= 300
          ? "badge-warning"
          : "badge-success";
    badge.className = `badge ${cls}`;
    badge.textContent = status;
  };

  const updatePageDone = (el, records, duration) => {
    // Find the status badge (last badge in row)
    const inner = el.querySelector("div") || el;
    const span = document.createElement("span");
    span.style.cssText = "color:var(--text-2);font-size:11px;margin-left:4px";
    span.textContent = `${records} записів  ${msToSec(duration)}`;
    inner.appendChild(span);
  };

  const updatePageError = (el, error) => {
    const badge = el.querySelector(".badge:last-child");
    if (badge) {
      badge.className = "badge badge-danger";
      badge.textContent = "✗";
    }
    const span = document.createElement("span");
    span.style.cssText = "color:var(--danger);font-size:11px";
    span.textContent = error || "error";
    (el.querySelector("div") || el).appendChild(span);
  };

  const setStatus = (s) => {
    $("live-monitor-indicator").style.background =
      s === "success"
        ? "var(--success)"
        : s === "error"
          ? "var(--danger)"
          : "var(--warning)";
  };

  const setFooter = (text) => {
    $("live-monitor-footer").textContent = text;
  };

  const updateFooter = (rec, pg, dur) => {
    const pages = pg ?? stats.pages;
    const pagesStr = stats.paginationEnabled && stats.maxPages > 0
      ? `${pages} / ${stats.maxPages}`
      : `${pages}`;
    $("live-monitor-footer").innerHTML =
      `<span>Записів: <b>${rec ?? stats.records}</b></span>` +
      `<span>Сторінок: <b>${pagesStr}</b></span>` +
      (dur != null ? `<span>Час: <b>${msToSec(dur)}</b></span>` : "");
  };

  const scrollBottom = () => {
    const b = $("live-monitor-body");
    b.scrollTop = b.scrollHeight;
  };

  // ── Utilities ────────────────────────────────────────────────────────────

  const pageKey = (ev) => `${ev.runId || ""}|${ev.url}|${ev.page || 0}`;
  const detailRowId = (ev) =>
    `dr-${(ev.runId || "").slice(0, 6)}-${ev.itemIndex}`;
  const trimUrl = (url) => {
    try {
      const u = new URL(url);
      return u.pathname + u.search;
    } catch {
      return url;
    }
  };
  const previewText = (obj) =>
    obj
      ? Object.entries(obj)
          .slice(0, 3)
          .map(([k, v]) => `${k}: ${v}`)
          .join("  ")
      : "";
  const msToSec = (ms) => (ms != null ? (ms / 1000).toFixed(1) + "s" : "");

  return { open, close };
})();

// ── Results selection ─────────────────────────────────────────────────────
const getSelectedResultIds = () =>
  [...document.querySelectorAll(".result-select:checked")].map((cb) => cb.dataset.id);

const selectChangedResults = () => {
  document.querySelectorAll(".result-select").forEach((cb) => {
    const row = document.getElementById(`result-row-${cb.dataset.id}`);
    cb.checked = row?.classList.contains("row-changed") || false;
  });
  updateForwardSelectionInfo();
};

const updateForwardSelectionInfo = () => {
  const count = getSelectedResultIds().length;
  const info = document.getElementById("forward-selection-info");
  if (info) {
    info.textContent = count
      ? `Вибрано ${count} запис(ів) для відправки`
      : "Виберіть рядки у таблиці (або натисніть «☑ Виділити зміни»)";
    info.style.color = count ? "var(--success)" : "var(--text-2)";
  }
};

const renderResultsTable = (items) => {
  if (!items.length) {
    UI.setHtml("results-tbody", "");
    UI.setHtml("results-thead", "");
    UI.setHtml(
      "results-content-empty",
      '<div class="empty-state">Результатів ще немає — спочатку запустіть задачу</div>',
    );
    return;
  }

  UI.setHtml("results-content-empty", "");
  const keys = [...new Set(items.flatMap((r) => Object.keys(r.data || {})))];
  const hasApiResponse = items.some((r) => r.apiResponse != null);

  const selectAllCb = `<input type="checkbox" id="results-select-all" title="Виділити всі" onchange="document.querySelectorAll('.result-select').forEach(cb=>cb.checked=this.checked);updateForwardSelectionInfo()">`;
  const head = `<tr><th style="width:28px">${selectAllCb}</th><th>#</th><th>URL</th>${keys.map((k) => `<th>${escHtml(k)}</th>`).join("")}<th>Зміни</th>${hasApiResponse ? "<th>API відповідь</th>" : ""}<th></th></tr>`;

  const body = items
    .map((r, i) => {
      const changes = r.fieldChanges || [];
      const hasChanges = changes.length > 0;
      const changeTime = hasChanges ? new Date(changes[0].changedAt).toLocaleString() : null;
      const changesBadge = hasChanges
        ? `<div style="display:flex;align-items:center;gap:4px">
             <button class="btn btn-xs btn-warning" onclick="showResultChangeHistory('${r._id}')" title="${escHtml(changes.map((c) => `${c.fieldName}: ${c.oldValue} → ${c.newValue}`).join("\n"))}">↕ ${changes.length}</button>
             ${changeTime ? `<small style="color:var(--text-2);font-size:10px">${escHtml(changeTime)}</small>` : ""}
           </div>`
        : `<span style="color:var(--text-2);font-size:12px">—</span>`;

      const apiCell = hasApiResponse
        ? r.apiResponse != null
          ? `<span class="badge badge-success" title="${escHtml(JSON.stringify(r.apiResponse).slice(0, 300))}">✓ ${UI.fmtDate(r.apiSentAt)}</span>`
          : r.apiError
            ? `<span class="badge badge-danger" title="${escHtml(r.apiError)}">✗ помилка</span>`
            : `<span style="color:var(--text-2)">—</span>`
        : "";

      const rowClass = hasChanges ? "row-changed" : "";

      return `
    <tr id="result-row-${r._id}" class="${rowClass}">
      <td><input type="checkbox" class="result-select" data-id="${r._id}" onchange="updateForwardSelectionInfo()"></td>
      <td>${i + 1}</td>
      <td><small class="code" title="${escHtml(r.url || "")}">${escHtml((r.url || "").slice(0, 38))}</small></td>
      ${keys.map((k) => `<td>${escHtml(String(r.data?.[k] ?? "—"))}</td>`).join("")}
      <td>${changesBadge}</td>
      ${hasApiResponse ? `<td>${apiCell}</td>` : ""}
      <td><button class="btn btn-xs btn-danger" onclick="deleteResult('${r._id}')">✕</button></td>
    </tr>`;
    })
    .join("");

  UI.setHtml("results-thead", head);
  UI.setHtml("results-tbody", body);
};

// ── Forward to external API ───────────────────────────────────────────────

const openForwardApiModal = () => {
  const ids = getSelectedResultIds();
  const modal = document.getElementById("forward-api-modal");

  // Populate field tag pills from current results
  const fieldNames = [...new Set(state.results.flatMap((r) => Object.keys(r.data || {})))];
  const tagContainer = document.getElementById("fwd-field-tags");
  if (tagContainer) {
    tagContainer.innerHTML = fieldNames
      .map((n) => `<button type="button" class="badge" style="cursor:pointer" onclick="insertFwdField('${escHtml(n)}')" title="Вставити {{${escHtml(n)}}}">{{${escHtml(n)}}}</button>`)
      .join("");
  }

  updateForwardSelectionInfo();
  document.getElementById("fwd-result-summary").style.display = "none";
  modal?.classList.add("open");
};

const insertFwdField = (fieldName) => {
  const ta = document.getElementById("fwd-body-template");
  if (!ta) return;
  const val = `{{${fieldName}}}`;
  const start = ta.selectionStart ?? ta.value.length;
  const end = ta.selectionEnd ?? ta.value.length;
  ta.value = ta.value.slice(0, start) + val + ta.value.slice(end);
  ta.selectionStart = ta.selectionEnd = start + val.length;
  ta.focus();
};

const doForwardToApi = async () => {
  const resultIds = getSelectedResultIds();
  if (!resultIds.length) {
    UI.toast("Виберіть хоча б один запис", "warning");
    return;
  }

  const apiUrl = document.getElementById("fwd-url")?.value.trim();
  if (!apiUrl) { UI.toast("Введіть URL API", "warning"); return; }

  const method = document.getElementById("fwd-method")?.value || "POST";
  const bodyTemplate = document.getElementById("fwd-body-template")?.value.trim() || null;
  let headers = {};
  const headersStr = document.getElementById("fwd-headers")?.value.trim();
  if (headersStr) {
    try { headers = JSON.parse(headersStr); }
    catch { UI.toast("Помилка у JSON заголовків", "error"); return; }
  }

  const btn = document.getElementById("btn-do-forward");
  UI.loading(btn, true);
  const summary = document.getElementById("fwd-result-summary");
  if (summary) { summary.style.display = "none"; }

  try {
    const data = await API.results.forward(state.selectedTaskId, {
      resultIds, apiUrl, method, headers, bodyTemplate,
    });
    const cls = data.failed ? "warning" : "success";
    if (summary) {
      summary.style.display = "block";
      summary.className = `badge-${cls}`;
      summary.style.cssText = `display:block;padding:8px 12px;border-radius:6px;font-size:13px;background:${data.failed ? "#fef3c7" : "#dcfce7"};color:${data.failed ? "#92400e" : "#166534"}`;
      summary.textContent = `✓ Відправлено: ${data.sent}, помилок: ${data.failed}`;
    }
    UI.toast(`Відправлено ${data.sent} з ${resultIds.length}`, data.failed ? "warning" : "success");
    // Reload results to show apiResponse column
    await loadResults();
  } catch (err) {
    UI.toast("Помилка: " + err.message, "error");
  } finally {
    UI.loading(btn, false);
  }
};

const showResultChangeHistory = (resultId) => {
  const result = state.results.find((r) => r._id === resultId);
  if (!result) {
    return UI.toast("Результат не знайдено", "error");
  }

  const changes = result.fieldChanges || [];
  const body = document.getElementById("result-change-history-body");
  document.getElementById("result-change-history-title").textContent =
    `Історія змін — ${result.url?.slice(0, 80) || result._id}`;
  if (!body) return;

  if (!changes.length) {
    body.innerHTML = '<div class="empty-state">Змін немає</div>';
  } else {
    body.innerHTML = changes
      .map((change) => {
        const date = change.changedAt
          ? new Date(change.changedAt).toLocaleString()
          : "—";
        return `
          <div style="border-bottom:1px solid var(--border);padding:10px 0">
            <div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap">
              <strong>${escHtml(change.fieldName)}</strong>
              <span style="color:var(--text-2);font-size:12px">${escHtml(date)}</span>
            </div>
            <div style="margin-top:8px;display:flex;gap:12px;flex-wrap:wrap">
              <div style="flex:1;min-width:140px">
                <div style="font-size:12px;color:var(--text-2)">Було</div>
                <div>${escHtml(String(change.oldValue ?? ""))}</div>
              </div>
              <div style="flex:1;min-width:140px">
                <div style="font-size:12px;color:var(--text-2)">Стало</div>
                <div>${escHtml(String(change.newValue ?? ""))}</div>
              </div>
            </div>
          </div>`;
      })
      .join("");
  }

  document.getElementById("result-change-history-modal").classList.add("open");
};

const deleteResult = async (resultId) => {
  if (!UI.confirm("Видалити цей запис?")) return;
  try {
    await API.results.deleteOne(state.selectedTaskId, resultId);
    document.getElementById(`result-row-${resultId}`)?.remove();
    const total = document.getElementById("results-total");
    if (total) {
      const n = parseInt(total.textContent) - 1;
      total.textContent = `${n} записів`;
    }
  } catch (err) {
    UI.toast(err.message, "error");
  }
};

const deleteAllResults = async () => {
  if (!state.selectedTaskId) return;
  const runId = document.getElementById("runs-select")?.value || undefined;
  const msg = runId
    ? "Видалити всі результати цього запуску?"
    : "Видалити ВСІ результати цієї задачі?";
  if (!UI.confirm(msg)) return;
  try {
    await API.results.delete(state.selectedTaskId, runId ? { runId } : {});
    UI.toast("Результати видалено", "success");
    loadResults();
  } catch (err) {
    UI.toast(err.message, "error");
  }
};

// ── Proxies ───────────────────────────────────────────────────────────────
const loadProxies = async () => {
  try {
    const [data, statsData] = await Promise.all([
      API.proxies.list({ page: state.proxyPage, limit: 100 }),
      API.proxies.stats(),
    ]);

    state.proxies = data.items;
    renderProxiesTable(data);
    fillSiteDomain();

    const s = statsData;
    UI.setHtml("proxy-stat-total", s.total || 0);
    UI.setHtml("proxy-stat-active", s.byStatus?.active || 0);
    UI.setHtml(
      "proxy-stat-banned",
      `${(s.byStatus?.inactive || 0) + (s.byStatus?.banned || 0)}` +
        `<div style="font-size:11px;font-weight:400;color:var(--text-2)">inactive ${s.byStatus?.inactive || 0} · banned ${s.byStatus?.banned || 0}</div>`,
    );
    UI.setHtml("proxy-stat-avgtime", (s.avgResponseTime || 0) + "ms");
    // Якщо перевірка (ручна чи автоматична) вже йде — показуємо прогрес наживо
    renderProxyCheckStatus().then((st) => {
      if (st?.running && !_proxyCheckPoll) pollProxyCheck();
    });
  } catch (err) {
    UI.toast("Не вдалося завантажити проксі: " + err.message, "error");
  }
};

let _proxyCheckPoll = null;

const hostOf = (url) => {
  try { return new URL(url).host; } catch { return url; }
};

/** Рядок стану масової перевірки на сайті (mode: "site"). */
const siteCheckStatusLine = (st) => {
  const host = escHtml(hostOf(st.url));
  const counts =
    `відкривається <b style="color:var(--success)">${st.ok}</b> · сайт блокує <b style="color:var(--danger)">${st.blocked}</b> · ` +
    `не відкривається <b style="color:var(--danger)">${st.bad}</b>`;
  const d = st.direct;
  const direct = d
    ? ` · напряму з сервера: ${d.ok ? `<span style="color:var(--success)">✓ ${d.status}</span>` : `<span style="color:var(--danger)">✗ ${d.blocked ? `блокує (${d.status})` : escHtml(d.error || `HTTP ${d.status}`)}</span>`}`
    : "";
  if (st.running) {
    const pct = st.total ? Math.round((st.done / st.total) * 100) : 0;
    return `<b>Перевірка на ${host}:</b> ${st.done}/${st.total} (${pct}%) · ${counts}${direct}`;
  }
  if (st.error) return `<span style="color:var(--danger)">Перевірка на ${host} ${UI.fmtDate(st.finishedAt)} не вдалася: ${escHtml(st.error)}</span>`;
  return `Остання перевірка на ${host} ${UI.fmtDate(st.finishedAt)}: ${counts} (з ${st.total})${direct}`;
};

const SITE_DOMAIN_KEY = "proxySiteDomain";

/** Значення поля домену на сторінці проксі (порожнє — якщо не введено). */
const siteDomainInput = () => document.getElementById("proxy-site-domain");

const fillSiteDomain = () => {
  const el = siteDomainInput();
  if (!el || el.value) return;
  try { el.value = localStorage.getItem(SITE_DOMAIN_KEY) || ""; } catch { /* приватний режим */ }
};

const checkAllProxiesOnSite = async () => {
  const el = siteDomainInput();
  const value = el.value.trim();
  if (!value) {
    el.focus();
    return UI.toast("Введіть домен сайту", "warning");
  }
  try { localStorage.setItem(SITE_DOMAIN_KEY, value); } catch { /* приватний режим */ }
  const btn = document.getElementById("btn-check-site-all");
  UI.loading(btn, true);
  try {
    const r = await API.proxies.checkSiteAll(value);
    UI.toast(`Перевірку на ${hostOf(r.url)} розпочато`, "info");
    pollProxyCheck();
    renderProxyCheckStatus();
  } catch (err) {
    UI.toast(err.message, err.status === 409 ? "warning" : "error");
  } finally {
    UI.loading(btn, false);
  }
};

/** Рядок стану: прогрес поточної перевірки / результат останньої / наступний автозапуск. */
const renderProxyCheckStatus = async () => {
  try {
    const st = await API.proxies.checkStatus();
    const next = st.schedule?.enabled
      ? `Автоперевірка: <span class="code">${escHtml(st.schedule.cron)}</span>, наступна ${UI.fmtDate(st.schedule.nextRun)}`
      : "Автоперевірка вимкнена";
    let line;
    if (st.mode === "site") {
      line = siteCheckStatusLine(st);
    } else if (st.running) {
      const pct = st.total ? Math.round((st.done / st.total) * 100) : 0;
      line = `<b>Перевірка виконується:</b> ${st.done}/${st.total} (${pct}%) · робочих ${st.ok} · неробочих ${st.bad}`;
    } else if (st.finishedAt) {
      line = st.error
        ? `<span style="color:var(--danger)">Остання перевірка ${UI.fmtDate(st.finishedAt)} не вдалася: ${escHtml(st.error)}</span>`
        : `Остання перевірка ${UI.fmtDate(st.finishedAt)} (${st.trigger === "schedule" ? "автоматично" : "вручну"}): ` +
          `робочих <b style="color:var(--success)">${st.ok}</b> з ${st.total}` +
          (st.transparent ? ` · прозорих (розкривають IP сервера) ${st.transparent}` : "");
    } else {
      line = "Після рестарту сервера перевірка ще не запускалась";
    }
    UI.setHtml("proxy-check-status", `${line}<br><span style="color:var(--text-2)">${next}</span>`);
    return st;
  } catch {
    return null;
  }
};

const resetProxyErrors = async () => {
  if (!UI.confirm("Обнулити лічильники помилок усіх проксі і зняти бан? Статус уточнить наступна перевірка.")) return;
  try {
    const r = await API.proxies.resetErrors();
    UI.toast(`Скинуто помилки: ${r.reset}, знято бан: ${r.unbanned}`, "success");
    loadProxies();
  } catch (err) {
    UI.toast(err.message, "error");
  }
};

const deleteDeadProxies = async () => {
  const dead = state.proxies.filter((p) => p.status === "inactive" || p.status === "banned").length;
  if (!UI.confirm(`Видалити всі неробочі проксі (inactive + banned)?${dead ? ` На цій сторінці таких: ${dead}.` : ""} Дію не можна скасувати.`)) return;
  try {
    const r = await API.proxies.deleteDead();
    UI.toast(`Видалено проксі: ${r.deleted}`, "success");
    loadProxies();
  } catch (err) {
    UI.toast(err.message, "error");
  }
};

/** Поки перевірка йде — оновлюємо таблицю і прогрес кожні 3с. */
const pollProxyCheck = () => {
  const stop = () => {
    clearInterval(_proxyCheckPoll);
    _proxyCheckPoll = null;
  };
  stop();
  _proxyCheckPoll = setInterval(async () => {
    if (state.currentPage !== "proxies") return stop();
    const st = await renderProxyCheckStatus();
    await loadProxies();
    if (st && !st.running) stop();
  }, 3000);
};

const renderProxiesTable = ({ items, total, page, pages }) => {
  const rows = items
    .map(
      (p) => `
    <tr${p.kind === "vpn" && p.vpnEnabled === false ? ' style="opacity:.55"' : ""}>
      <td>
        ${p.kind === "vpn"
          ? `<span class="badge badge-running">${p.vpnType === "openvpn" ? "OpenVPN" : "WireGuard"}</span> <strong>${escHtml(p.name || p.vpnEndpoint || "VPN")}</strong>
             <div style="font-size:11px;color:var(--text-2);margin-top:2px">${escHtml(p.vpnEndpoint || "")}${p.vpnProto ? ` (${p.vpnProto})` : ""} · локально socks5 :${p.port}</div>
             ${vpnStateHtml(p)}`
          : `<code>${p.protocol.toUpperCase()}://${p.host}:${p.port}</code>`}
        ${siteCheckHtml(p)}
      </td>
      <td><strong>${p.country ? p.country : "—"}</strong></td>
      <td><span style="color:${p.responseTime < 1000 ? "#22c55e" : p.responseTime < 5000 ? "#eab308" : "#ef4444"}">${p.responseTime ? p.responseTime + "ms" : "—"}</span></td>
      <td>
        ${UI.badge(p.status)}
        ${p.transparent ? '<span class="badge badge-warning" title="Проксі передає сайту реальний IP сервера — від блокувань не захищає, у ротацію не потрапляє">прозорий</span>' : ""}
        ${p.lastError && p.status !== "active" ? `<div style="font-size:11px;color:var(--danger);margin-top:2px;max-width:260px;word-break:break-word" title="${escHtml(p.lastError)}">${escHtml(p.lastError.slice(0, 80))}</div>` : ""}
        ${p.exitIp && p.status === "active" ? `<div style="font-size:11px;color:var(--text-2);margin-top:2px">IP ${escHtml(p.exitIp)}</div>` : ""}
      </td>
      <td style="font-size:12px;color:#94a3b8">${p.useCount || 0}</td>
      <td style="font-size:12px;color:#94a3b8">${p.failCount || 0}</td>
      <td style="font-size:11px;color:#94a3b8">${UI.fmtDate(p.lastChecked)}</td>
      <td>
        <div class="flex-gap">
          <button class="btn btn-xs btn-primary" onclick="checkProxy('${p._id}')" title="Перевірити (вихідний IP, країна)">✓</button>
          <button class="btn btn-xs btn-ghost" onclick="openSiteCheck('${p._id}')" title="Перевірити на конкретному сайті">Сайт</button>
          ${p.kind === "vpn" ? `
          <button class="btn btn-xs btn-ghost" onclick="openVpnModal('${p._id}')" title="Змінити назву або конфіг">✎</button>
          <button class="btn btn-xs btn-ghost" onclick="toggleVpn('${p._id}', ${p.vpnEnabled === false})" title="${p.vpnEnabled === false ? "Увімкнути тунель" : "Вимкнути тунель"}">${p.vpnEnabled === false ? "▶" : "⏸"}</button>` : ""}
          <button class="btn btn-xs btn-danger" onclick="deleteProxy('${p._id}')">✕</button>
        </div>
      </td>
    </tr>
  `,
    )
    .join("");

  UI.setHtml(
    "proxies-tbody",
    rows ||
      '<tr><td colspan="8" style="text-align:center;color:#94a3b8;padding:40px">Проксі відсутні. Імпортуйте, щоб розпочати.</td></tr>',
  );
  UI.setHtml("proxies-count", `${total} проксі`);
  renderPagination("proxies-pagination", page, pages, (p) => {
    state.proxyPage = p;
    loadProxies();
  });
};

const checkProxy = async (id) => {
  const btn = event?.target;
  if (btn) UI.loading(btn, true);
  try {
    const result = await API.proxies.check(id);
    if (result.ok) {
      const details = `Час: ${result.responseTime}ms${result.ip ? ` | IP: ${result.ip}` : ""}${result.country ? ` | ${result.country}` : ""}`;
      UI.toast(`✓ Проксі OK | ${details}`, "success");
    } else {
      UI.toast(`✗ ${result.error}`, "error");
    }
    loadProxies();
  } catch (err) {
    UI.toast(err.message, "error");
  } finally {
    if (btn) UI.loading(btn, false);
  }
};

const deleteProxy = async (id) => {
  if (!UI.confirm("Видалити цей проксі?")) return;
  try {
    await API.proxies.delete(id);
    UI.toast("Проксі видалено", "success");
    loadProxies();
  } catch (err) {
    UI.toast(err.message, "error");
  }
};

// ── VPN (WireGuard) ──────────────────────────────────────────────────────
const VPN_STATE = {
  starting: ["warning", "підключення…"],
  running: ["active", "тунель працює"],
  error: ["error", "помилка тунелю"],
  stopped: ["idle", "вимкнено"],
};

const vpnStateHtml = (p) => {
  const st = p.vpnEnabled === false ? "stopped" : p.vpnStatus || "starting";
  const [cls, label] = VPN_STATE[st] || VPN_STATE.starting;
  return `<div style="margin-top:3px"><span class="badge badge-${cls}">${label}</span>` +
    (p.vpnError && st === "error" ? `<div style="font-size:11px;color:var(--danger);margin-top:2px;max-width:320px;word-break:break-word">${escHtml(p.vpnError.slice(0, 160))}</div>` : "") +
    `</div>`;
};

const siteCheckHtml = (p) => {
  const c = p.lastSiteCheck;
  if (!c?.url) return "";
  let host = c.url;
  try { host = new URL(c.url).host; } catch { /* лишаємо як є */ }
  const res = c.ok
    ? `<span style="color:var(--success)">✓ ${c.status}, ${c.responseTime} мс</span>`
    : `<span style="color:var(--danger)">✗ ${c.blocked ? `блокує (${c.status})` : escHtml(c.error || `HTTP ${c.status}`)}</span>`;
  return `<div style="font-size:11px;color:var(--text-2);margin-top:2px" title="${escHtml(c.url)} · ${UI.fmtDate(c.at)}">${escHtml(host)}: ${res}</div>`;
};

const VPN_TYPES = {
  wireguard: {
    label: "WireGuard-конфіг (.conf)",
    placeholder: "[Interface]\nPrivateKey = …\nAddress = 10.2.0.2/32\nDNS = 10.2.0.1\n\n[Peer]\nPublicKey = …\nAllowedIPs = 0.0.0.0/0\nEndpoint = 185.1.2.3:51820",
    hint: "Вставте вміст файлу <code>.conf</code>, який видає VPN-сервіс для WireGuard.",
  },
  openvpn: {
    label: "OpenVPN-конфіг (.ovpn)",
    placeholder: "client\ndev tun\nproto udp\nremote vpn968970619.opengw.net 9813\ncipher AES-128-CBC\n…\n<ca>\n-----BEGIN CERTIFICATE-----\n…\n</ca>",
    hint: "Вставте вміст файлу <code>.ovpn</code> — для VPN Gate це кнопка OpenVPN → Download на сайті. Сертифікати мають бути всередині файлу (блоки &lt;ca&gt;, &lt;cert&gt;, &lt;key&gt;).",
  },
};
const VPN_NOTE = " Тунель піднімається лише для парсера: мережа сервера, SSH і сайт не змінюються.";
let vpnModalType = "wireguard";

/** Перемикач WireGuard / OpenVPN у формі VPN. При редагуванні тип не змінюється. */
const setVpnType = (type, { locked = false } = {}) => {
  vpnModalType = type;
  const t = VPN_TYPES[type];
  document.querySelectorAll("#vpn-type-tabs .tab").forEach((el) => {
    const on = el.dataset.vpntype === type;
    el.classList.toggle("active", on);
    el.setAttribute("aria-selected", on ? "true" : "false");
    el.disabled = locked && !on;
  });
  document.getElementById("vpn-config-label").textContent = t.label;
  document.getElementById("vpn-config").placeholder = t.placeholder;
  const editing = !!document.getElementById("vpn-edit-id").value;
  document.getElementById("vpn-config-hint").innerHTML = editing
    ? "Конфіг збережено на сервері й не показується (там приватні ключі). Вставте новий, лише якщо треба замінити; порожнє поле — лишається старий."
    : t.hint + VPN_NOTE;
  const ovpn = type === "openvpn";
  document.getElementById("vpn-auth-row").style.display = ovpn ? "" : "none";
  document.getElementById("vpn-auth-hint").style.display = ovpn ? "" : "none";
};

const openVpnModal = (id = null) => {
  const p = id ? state.proxies.find((x) => x._id === id) : null;
  document.getElementById("vpn-edit-id").value = id || "";
  document.getElementById("vpn-name").value = p?.name || "";
  document.getElementById("vpn-config").value = "";
  document.getElementById("vpn-username").value = p ? p.vpnUsername || "" : "vpn";
  document.getElementById("vpn-password").value = p ? "" : "vpn";
  document.getElementById("vpn-password").placeholder = p ? "без змін" : "vpn";
  document.getElementById("vpn-modal-title").textContent = p ? `VPN: ${p.name || p.vpnEndpoint}` : "Додати VPN";
  setVpnType(p?.vpnType === "openvpn" ? "openvpn" : p ? "wireguard" : vpnModalType, { locked: !!p });
  document.getElementById("vpn-modal").classList.add("open");
};

const closeVpnModal = () => document.getElementById("vpn-modal").classList.remove("open");

// Вставили .ovpn у вкладці WireGuard (або навпаки) — перемикаємо тип самі
document.addEventListener("input", (e) => {
  if (e.target?.id !== "vpn-config" || document.getElementById("vpn-edit-id").value) return;
  const v = e.target.value;
  if (/^\s*\[Interface\]/im.test(v) && vpnModalType !== "wireguard") setVpnType("wireguard");
  else if ((/^\s*remote\s/im.test(v) || /<ca>/i.test(v)) && vpnModalType !== "openvpn") setVpnType("openvpn");
});

const saveVpn = async () => {
  const id = document.getElementById("vpn-edit-id").value;
  const name = document.getElementById("vpn-name").value.trim();
  const config = document.getElementById("vpn-config").value.trim();
  const ovpn = vpnModalType === "openvpn";
  const username = ovpn ? document.getElementById("vpn-username").value.trim() : "";
  const password = ovpn ? document.getElementById("vpn-password").value : "";
  if (!id && !config) return UI.toast(ovpn ? "Вставте вміст файлу .ovpn" : "Вставте WireGuard-конфіг", "warning");
  const btn = document.getElementById("btn-save-vpn");
  UI.loading(btn, true);
  try {
    const creds = { ...(username ? { username } : {}), ...(password ? { password } : {}) };
    if (id) await API.proxies.updateVpn(id, { name, ...(config ? { config } : {}), ...creds });
    else await API.proxies.createVpn({ type: vpnModalType, name, config, ...creds });
    UI.toast(id ? "VPN збережено" : "VPN додано — тунель підключиться за кілька секунд", "success");
    closeVpnModal();
    loadProxies();
    setTimeout(() => state.currentPage === "proxies" && loadProxies(), 8000); // оновити статус тунелю
  } catch (err) {
    UI.toast(err.message, "error");
  } finally {
    UI.loading(btn, false);
  }
};

const toggleVpn = async (id, enable) => {
  try {
    await API.proxies.updateVpn(id, { vpnEnabled: enable });
    UI.toast(enable ? "VPN увімкнено — підключення…" : "VPN вимкнено", "success");
    loadProxies();
    if (enable) {
      // WireGuard піднімається за секунди, OpenVPN — до хвилини
      setTimeout(() => state.currentPage === "proxies" && loadProxies(), 8000);
      setTimeout(() => state.currentPage === "proxies" && loadProxies(), 30000);
    }
  } catch (err) {
    UI.toast(err.message, "error");
  }
};

// ── Імпорт VPN Gate ──────────────────────────────────────────────────────
let vpnGatePollTimer = null;

const renderVpnGateStatus = (st) => {
  const box = document.getElementById("vpngate-progress");
  const btn = document.getElementById("btn-vpngate-import");
  if (!st || (!st.running && !st.finishedAt)) {
    box.style.display = "none";
    btn.disabled = false;
    return;
  }
  box.style.display = "";
  btn.disabled = !!st.running;
  let html;
  if (st.running) {
    html =
      st.stage === "list"
        ? `Збираю список серверів: сторінка ${st.page || 1}${st.pages ? ` з ${st.pages}` : ""}, знайдено ${st.found}`
        : st.stage === "download"
          ? `Завантажую конфіги: ${st.done} з ${st.found}`
          : "Зберігаю сервери…";
  } else if (st.error) {
    html = `<span style="color:var(--danger)">Імпорт не вдався: ${escHtml(st.error)}</span>`;
  } else {
    html =
      `Готово. Знайдено серверів: <b>${st.found}</b>, додано <b>${st.added}</b>` +
      (st.enabled ? ` (увімкнено ${st.enabled})` : "") +
      `, оновлено ${st.updated}` +
      (st.failed ? `, <span style="color:var(--danger)">не вдалося ${st.failed}</span>` : "") +
      ".";
  }
  if (st.errors?.length && !st.running) {
    html += `<div class="form-hint" style="margin-top:6px">${st.errors.slice(0, 3).map(escHtml).join("<br>")}</div>`;
  }
  box.innerHTML = html;
};

const pollVpnGateImport = async () => {
  clearTimeout(vpnGatePollTimer);
  try {
    const { status } = await API.proxies.importVpnGateStatus();
    renderVpnGateStatus(status);
    if (status?.running) {
      vpnGatePollTimer = setTimeout(pollVpnGateImport, 1500);
    } else if (status?.finishedAt && state.currentPage === "proxies") {
      loadProxies();
    }
  } catch (err) {
    UI.toast(err.message, "error");
  }
};

const openVpnGateModal = () => {
  document.getElementById("vpngate-modal").classList.add("open");
  pollVpnGateImport();
};

const closeVpnGateModal = () => {
  clearTimeout(vpnGatePollTimer);
  document.getElementById("vpngate-modal").classList.remove("open");
};

const startVpnGateImport = async () => {
  const country = document.getElementById("vpngate-country").value;
  const enable = Math.max(0, Math.min(50, parseInt(document.getElementById("vpngate-enable").value, 10) || 0));
  const btn = document.getElementById("btn-vpngate-import");
  UI.loading(btn, true);
  let status = null;
  try {
    ({ status } = await API.proxies.importVpnGate({ country, enable }));
    vpnGatePollTimer = setTimeout(pollVpnGateImport, 1000);
  } catch (err) {
    UI.toast(err.message, "error");
  } finally {
    UI.loading(btn, false); // повертає кнопці текст; далі renderVpnGateStatus блокує її, поки імпорт іде
    if (status) renderVpnGateStatus(status);
  }
};

const openSiteCheck = (id) => {
  const p = state.proxies.find((x) => x._id === id);
  document.getElementById("site-check-id").value = id;
  document.getElementById("site-check-title").textContent =
    `Перевірка на сайті: ${p?.kind === "vpn" ? `VPN ${p.name || p.vpnEndpoint}` : `${p?.host}:${p?.port}`}`;
  let last = "";
  try { last = localStorage.getItem("siteCheckUrl") || ""; } catch { /* приватний режим */ }
  // Домен із поля на сторінці має пріоритет — щоб перевіряти той самий сайт, що й «Перевірити всі на сайті»
  document.getElementById("site-check-url").value = siteDomainInput()?.value.trim() || p?.lastSiteCheck?.url || last;
  document.getElementById("site-check-result").innerHTML = "";
  document.getElementById("site-check-modal").classList.add("open");
};

const runSiteCheck = async () => {
  const id = document.getElementById("site-check-id").value;
  let url = document.getElementById("site-check-url").value.trim();
  if (!url) return UI.toast("Вкажіть адресу сторінки", "warning");
  if (!/^https?:\/\//i.test(url)) url = "https://" + url;
  try { localStorage.setItem("siteCheckUrl", url); } catch { /* приватний режим */ }
  const btn = document.getElementById("btn-run-site-check");
  const box = document.getElementById("site-check-result");
  UI.loading(btn, true);
  box.innerHTML = '<p style="color:var(--text-2)">Запит іде…</p>';
  try {
    const r = await API.proxies.checkSite(id, url);
    const row = (label, x) => {
      const verdict = x.ok
        ? '<span style="color:var(--success);font-weight:600">відкривається</span>'
        : x.blocked
          ? '<span style="color:var(--danger);font-weight:600">сайт блокує</span>'
          : '<span style="color:var(--danger);font-weight:600">не відкривається</span>';
      return `<tr>
        <td><strong>${label}</strong></td>
        <td>${verdict}</td>
        <td>${x.status ?? "—"}</td>
        <td>${x.responseTime} мс</td>
        <td>${x.bytes ? (x.bytes / 1024).toFixed(0) + " КБ" : "—"}</td>
        <td style="max-width:200px;word-break:break-word;font-size:12px">${escHtml(x.error || x.title || "—")}</td>
      </tr>`;
    };
    box.innerHTML = `<div class="table-wrap"><table>
      <thead><tr><th></th><th>Результат</th><th>Код</th><th>Час</th><th>Розмір</th><th>Заголовок / помилка</th></tr></thead>
      <tbody>${row("Через VPN/проксі", r.via)}${row("Напряму з сервера", r.direct)}</tbody>
    </table></div>`;
    loadProxies();
  } catch (err) {
    box.innerHTML = `<p style="color:var(--danger)">${escHtml(err.message)}</p>`;
  } finally {
    UI.loading(btn, false);
  }
};

// ── Вибір проксі/VPN у задачі ────────────────────────────────────────────
const toggleProxyChoice = () => {
  document.getElementById("tf-proxy-choice-wrap").style.display =
    document.getElementById("tf-proxy-enabled").checked ? "block" : "none";
  Parallel.render();
};

// ── Паралельно по проксі (task.proxy.parallel) ───────────────────────────
const Parallel = (() => {
  const $ = (id) => document.getElementById(id);
  let proxies = []; // усі проксі/VPN (для списку вибору)
  let picked = new Set(); // id вибраних, коли «Лише вибрані»

  const pool = () => {
    const v = $("tf-proxy-choice")?.value || "pool:all";
    return v.startsWith("pool:") ? v.slice(5) : null; // null — закріплений проксі, не ротація
  };
  const inPool = (p, pl) => (pl === "vpn" ? p.kind === "vpn" : pl === "proxy" ? p.kind !== "vpn" : true);
  const which = () => document.querySelector('input[name="tf-par-which"]:checked')?.value || "all";
  const num = (id) => {
    const v = $(id)?.value;
    return v === "" || v == null ? null : Number(v);
  };

  const load = async () => {
    try {
      proxies = (await API.proxies.list({ limit: 1000 })).items || [];
    } catch {
      proxies = [];
    }
    render();
  };

  /** Проксі, які реально стануть потоками (лише робочі — так само відбирає сервер) */
  const laneList = () => {
    const pl = pool();
    if (!pl) return [];
    let list = proxies.filter((p) => inPool(p, pl) && p.status === "active");
    if (which() === "picked") list = list.filter((p) => picked.has(p._id));
    const max = num("tf-par-max");
    return max > 0 ? list.slice(0, max) : list;
  };

  const fmtPause = (s) => {
    if (s < 90) return `${Math.round(s)} с`;
    const m = s / 60;
    return `${Number.isInteger(m) ? m : m.toFixed(1).replace(".", ",")} хв`;
  };

  /** Пауза одного проксі: з цього блоку, інакше з режиму замовлень, інакше «затримка між сторінками» */
  const pauseRange = () => {
    const pmin = num("tf-par-pause-min");
    if (pmin > 0) return { lo: pmin, hi: Math.max(pmin, num("tf-par-pause-max") || 0), from: "" };
    const omin = num("tf-oc-pause-min");
    if (omin > 0) return { lo: omin, hi: Math.max(omin, num("tf-oc-pause-max") || 0), from: " (пауза з режиму замовлень)" };
    const d = (num("tf-delay") || 0) / 1000;
    return { lo: d, hi: d, from: " (затримка між сторінками)" };
  };

  const estimate = () => {
    const el = $("tf-par-estimate");
    if (!el) return;
    const lanes = laneList().length;
    if (lanes < 2) {
      el.className = "par-estimate par-estimate-warn";
      el.textContent = which() === "picked"
        ? `Виберіть щонайменше 2 робочих проксі — зараз ${lanes}. Інакше задача піде одним потоком.`
        : `У пулі ${lanes} робочих проксі — для паралельної роботи потрібно щонайменше 2. Задача піде одним потоком.`;
      return;
    }
    const { lo, hi, from } = pauseRange();
    const avg = (lo + hi) / 2;
    el.className = "par-estimate";
    if (!(avg > 0)) {
      el.textContent = `${lanes} потоків без паузи між запитами — задайте паузу, щоб сайт не заблокував проксі.`;
      el.className = "par-estimate par-estimate-warn";
      return;
    }
    const perLane = 3600 / avg;
    // Діапазон в одних одиницях: «1–10 хв», а не «60 с–10 хв»
    const mins = (s) => { const m = s / 60; return Number.isInteger(m) ? m : m.toFixed(1).replace(".", ","); };
    const n10 = lanes % 10, n100 = lanes % 100;
    const lanesWord = n10 === 1 && n100 !== 11 ? "потік" : n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14) ? "потоки" : "потоків";
    const pauseText = lo === hi
      ? `раз на ${fmtPause(lo)}`
      : hi >= 90 ? `раз на ${mins(lo)}–${mins(hi)} хв` : `раз на ${Math.round(lo)}–${Math.round(hi)} с`;
    el.innerHTML =
      `<strong>${lanes} ${lanesWord}</strong>, кожен робить запит ${pauseText}${escHtml(from)}: ` +
      `разом ≈ <strong>${Math.round(perLane * lanes)}</strong> запитів за годину ` +
      `<span class="par-estimate-was">(одним потоком ≈ ${Math.round(perLane)})</span>`;
  };

  const renderList = () => {
    const box = $("tf-par-list");
    if (!box) return;
    const pl = pool();
    const show = which() === "picked";
    box.style.display = show ? "" : "none";
    if (!show) return;
    const list = proxies.filter((p) => inPool(p, pl));
    if (!list.length) {
      box.innerHTML = `<p class="form-hint">У цьому пулі немає жодного проксі — додайте їх у розділі «Проксі».</p>`;
      return;
    }
    box.innerHTML = list
      .map((p) => {
        const ok = p.status === "active";
        const label = p.kind === "vpn" ? p.name || p.vpnEndpoint || p.host : `${p.host}:${p.port}`;
        return `<label class="par-item${ok ? "" : " par-item-off"}">
          <input type="checkbox" value="${escHtml(p._id)}" ${picked.has(p._id) ? "checked" : ""} onchange="Parallel.toggle(this)" />
          <span class="par-dot ${ok ? "par-dot-ok" : "par-dot-off"}" aria-hidden="true"></span>
          <span class="par-name">${escHtml(label)}</span>
          ${ok ? "" : '<span class="par-off-note">не працює — пропускається</span>'}
        </label>`;
      })
      .join("");
  };

  const render = () => {
    const wrap = $("tf-par-wrap");
    if (!wrap) return;
    // Лише при ротації: із закріпленим проксі паралелити нічого
    wrap.style.display = pool() ? "" : "none";
    const on = !!$("tf-par-enabled")?.checked;
    $("tf-par-options").style.display = on ? "" : "none";
    if (!on) return;
    renderList();
    estimate();
  };

  const toggle = (cb) => {
    if (cb.checked) picked.add(cb.value);
    else picked.delete(cb.value);
    estimate();
  };

  /** Заповнити з task.proxy.parallel */
  const fill = (par = {}) => {
    $("tf-par-enabled").checked = !!par.enabled;
    picked = new Set((par.proxyIds || []).map(String));
    const w = picked.size ? "picked" : "all";
    document.querySelectorAll('input[name="tf-par-which"]').forEach((r) => { r.checked = r.value === w; });
    $("tf-par-max").value = par.maxLanes ?? "";
    $("tf-par-pause-min").value = par.pauseMin ?? "";
    $("tf-par-pause-max").value = par.pauseMax ?? "";
    load();
  };

  /** Прочитати для task.proxy.parallel */
  const read = () => ({
    enabled: !!$("tf-par-enabled")?.checked,
    proxyIds: which() === "picked" ? [...picked] : [],
    maxLanes: num("tf-par-max") || null,
    pauseMin: num("tf-par-pause-min"),
    pauseMax: num("tf-par-pause-max"),
  });

  // Оцінка залежить і від пауз режиму замовлень та «затримки між сторінками»
  document.addEventListener("input", (e) => {
    if (["tf-oc-pause-min", "tf-oc-pause-max", "tf-delay"].includes(e.target?.id)) estimate();
  });

  return { render, estimate, toggle, fill, read };
})();

/** Заповнює select: ротація (усі / лише проксі / лише VPN) + кожен VPN окремо. */
const populateProxyChoice = async (proxyCfg = {}) => {
  const sel = document.getElementById("tf-proxy-choice");
  if (!sel) return;
  const current = proxyCfg.rotate === false && proxyCfg.proxyId ? String(proxyCfg.proxyId) : `pool:${proxyCfg.pool || "all"}`;
  const poolOpts =
    '<option value="pool:all">Ротація: усі робочі проксі й VPN</option>' +
    '<option value="pool:proxy">Ротація: лише проксі</option>' +
    '<option value="pool:vpn">Ротація: лише VPN</option>';
  // Одразу (до відповіді API) — щоб збереження задачі не загубило вибраний VPN
  sel.innerHTML = poolOpts + (current.startsWith("pool:") ? "" : `<option value="${escHtml(current)}">…</option>`);
  sel.value = current;
  let vpns = [];
  let fixed = null;
  try {
    vpns = (await API.proxies.list({ kind: "vpn", limit: 200 })).items || [];
    if (current && !current.startsWith("pool:") && !vpns.some((v) => v._id === current)) {
      fixed = (await API.proxies.list({ limit: 1000 })).items?.find((p) => p._id === current) || null;
    }
  } catch { /* список VPN недоступний — лишаються варіанти ротації */ }
  const chosen = sel.value; // користувач міг уже змінити вибір, поки йшов запит
  sel.innerHTML =
    poolOpts +
    (vpns.length
      ? `<optgroup label="Конкретний VPN">${vpns
          .map((v) => `<option value="${v._id}">${escHtml(v.name || v.vpnEndpoint)}${v.vpnEnabled === false ? " (вимкнено)" : v.status !== "active" ? " (не працює)" : ""}</option>`)
          .join("")}</optgroup>`
      : "") +
    (fixed ? `<optgroup label="Конкретний проксі"><option value="${fixed._id}">${fixed.host}:${fixed.port}</option></optgroup>` : "");
  sel.value = chosen || current;
  if (!sel.value) sel.value = current.startsWith("pool:") ? current : "pool:all";
  Parallel.render();
};

// Заповнює форму готовим прикладом для service-market.com.ua (Livewire):
// попередній запит (сесія/CSRF) + режим підрахунку замовлень за день.
const fillServiceMarketPreset = () => {
  const set = (id, val) => { const el = document.getElementById(id); if (el) el.value = val; };
  const check = (id, on) => { const el = document.getElementById(id); if (el) el.checked = on; };
  const show = (id, on) => { const el = document.getElementById(id); if (el) el.style.display = on ? "block" : "none"; };
  const BASE = "https://www.service-market.com.ua";

  // Попередній запит (сесія, CSRF-токен)
  check("tf-pre-enabled", true);
  show("tf-pre-options", true);
  set("tf-pre-url", `${BASE}/ua/tracking`);
  set("tf-pre-vars", "token | script[data-csrf] | data-csrf\nsnapshot | div.status-page__wrap | wire:snapshot");

  // Розгортання HTML із JSON-відповіді Livewire
  set("tf-json-html-field", "components.0.effects.html");

  // Режим підрахунку замовлень за день
  check("tf-oc-enabled", true);
  show("tf-oc-options", true);
  set("tf-oc-url", `${BASE}/ua/livewire/update`);
  set("tf-oc-method", "POST");
  set("tf-oc-headers", JSON.stringify({ Referer: `${BASE}/ua/tracking`, Origin: BASE }));
  set("tf-oc-body", JSON.stringify({
    _token: "{{pre.token}}",
    components: [{ snapshot: "{{pre.snapshot}}", updates: { orderId: "{{orderId}}" }, calls: [{ path: "", method: "submit", params: [] }] }],
  }));
  set("tf-oc-date-selector", ".status-details-row:first-child > span");
  set("tf-oc-date-attr", "");
  set("tf-oc-date-regex", "від\\s+([\\d.]+)");
  set("tf-oc-date-json-path", "");
  set("tf-oc-notfound", "не знайдено");
  set("tf-oc-ratelimit", "Зачекайте\\s+(\\d+)");
  set("tf-oc-dates", "yesterday");
  // Пауза під ліміт сайту (~5 запитів / 40 с з однієї IP)
  set("tf-delay", "9000");

  UI.toast("Приклад заповнено. Вкажіть стартовий номер — будь-яке реальне замовлення.", "success");
  document.getElementById("tf-oc-anchor")?.focus();
};

// Повне налаштування підрахунку замовлень одним кліком із вкладки «Основне»:
// вмикає розширений режим (щоб відкрити вкладку «Деталі»), переходить на неї
// й заповнює пресет service-market (сесія/CSRF + режим підрахунку).
const startOrderCountQuickstart = () => {
  document.querySelector("[data-task-mode='advanced']")?.click();
  document.querySelector("[data-tab='details'][data-tab-group='task']")?.click();
  fillServiceMarketPreset();
};

// Показує поля лише обраного режиму: обхід підряд чи підрахунок за день.
const toggleOrderCountMode = () => {
  const seq = document.getElementById("tf-oc-mode")?.value === "sequential";
  document.querySelectorAll(".oc-seq-only").forEach((el) => { el.style.display = seq ? "" : "none"; });
  document.querySelectorAll(".oc-range-only").forEach((el) => { el.style.display = seq ? "none" : ""; });
};

// Збирає конфіг режиму підрахунку замовлень за день із форми.
const readOrderCount = () => {
  const g = (id) => document.getElementById(id)?.value?.trim() || "";
  const enabled = !!document.getElementById("tf-oc-enabled")?.checked;
  let headers = {};
  const hs = g("tf-oc-headers");
  if (hs) { try { headers = JSON.parse(hs); } catch { UI.toast("Заголовки підрахунку: некоректний JSON", "warning"); } }
  // Тіло: якщо валідний JSON — зберігаємо об'єктом (зручно читати), інакше рядком
  let bodyData = null;
  const bs = g("tf-oc-body");
  if (bs) { try { bodyData = JSON.parse(bs); } catch { bodyData = bs; } }
  const dates = g("tf-oc-dates")
    .split(",").map((s) => s.trim()).filter(Boolean);
  return {
    enabled,
    url: g("tf-oc-url") || null,
    method: g("tf-oc-method") || "GET",
    orderIdVar: "orderId",
    headers,
    body: { format: "json", data: bodyData },
    // Для Livewire-розгортання HTML із JSON беремо те ж поле, що й основний режим
    jsonHtmlField: g("tf-json-html-field") || null,
    dateSelector: g("tf-oc-date-selector") || null,
    dateAttr: g("tf-oc-date-attr") || null,
    dateRegex: g("tf-oc-date-regex") || null,
    dateJsonPath: g("tf-oc-date-json-path") || null,
    notFoundPattern: g("tf-oc-notfound") || null,
    rateLimitPattern: g("tf-oc-ratelimit") || null,
    anchorId: g("tf-oc-anchor") || null,
    minId: g("tf-oc-minid") || null,
    nudgeSpan: parseInt(g("tf-oc-nudge")) || 8,
    maxProbes: parseInt(g("tf-oc-max-probes")) || 400,
    dates: dates.length ? dates : ["today"],
    collectDetails: !!document.getElementById("tf-oc-details")?.checked,
    itemFields: g("tf-oc-item-fields").split(",").map((s) => s.trim()).filter(Boolean),
    mode: g("tf-oc-mode") || "range",
    lastOrderId: g("tf-oc-last-id") || null,
    pauseMin: g("tf-oc-pause-min") !== "" ? Number(g("tf-oc-pause-min")) : null,
    pauseMax: g("tf-oc-pause-max") !== "" ? Number(g("tf-oc-pause-max")) : null,
  };
};

const readProxyChoice = () => {
  const enabled = document.getElementById("tf-proxy-enabled").checked;
  const perRequest = !!document.getElementById("tf-proxy-per-request")?.checked;
  const v = document.getElementById("tf-proxy-choice")?.value || "pool:all";
  const parallel = Parallel.read();
  return v.startsWith("pool:")
    ? { enabled, rotate: true, perRequest, pool: v.slice(5), proxyId: null, parallel }
    : { enabled, rotate: false, perRequest, pool: "all", proxyId: v, parallel };
};

const importProxies = async () => {
  const text = document.getElementById("proxy-import-text").value.trim();
  const protocol = document.getElementById("proxy-import-protocol").value;
  const username = document
    .getElementById("proxy-import-username")
    .value.trim();
  const password = document
    .getElementById("proxy-import-password")
    .value.trim();

  if (!text) return UI.toast("Введіть список проксі", "warning");

  const btn = document.getElementById("btn-import-proxies");
  UI.loading(btn, true);
  try {
    const result = await API.proxies.import({
      text,
      protocol,
      username,
      password,
    });
    const updatedMsg = result.updated ? `, дописано логін/пароль: ${result.updated}` : "";
    const skippedMsg = result.skipped ? `, пропущено (дублі або невірний формат): ${result.skipped}` : "";
    UI.toast(`Імпортовано ${result.imported} проксі${updatedMsg}${skippedMsg}`, "success");
    document.getElementById("proxy-modal").classList.remove("open");
    loadProxies();
  } catch (err) {
    UI.toast(err.message, "error");
  } finally {
    UI.loading(btn, false);
  }
};

// ── Pagination helper ─────────────────────────────────────────────────────
const renderPagination = (containerId, page, pages, onPage) => {
  const el = document.getElementById(containerId);
  if (!el || pages <= 1) {
    if (el) el.innerHTML = "";
    return;
  }

  el.innerHTML = `
    <button onclick="(${onPage})(${page - 1})" ${page <= 1 ? "disabled" : ""}>‹ Попередня</button>
    <span class="current">${page} / ${pages}</span>
    <button onclick="(${onPage})(${page + 1})" ${page >= pages ? "disabled" : ""}>Наступна ›</button>
  `;
};

// ── Tabs ──────────────────────────────────────────────────────────────────
const initTabs = () => {
  document.querySelectorAll("[data-tab]").forEach((tab) => {
    tab.addEventListener("click", () => {
      const group = tab.closest("[data-tabs]") || tab.parentElement;
      const panes =
        tab.closest(".tab-container") ||
        document.querySelector(`[data-panes="${tab.dataset.tabGroup}"]`);

      group
        .querySelectorAll("[data-tab]")
        .forEach((t) => t.classList.remove("active"));
      tab.classList.add("active");

      document.querySelectorAll(`[data-pane]`).forEach((p) => {
        if (p.dataset.tabGroup === tab.dataset.tabGroup) {
          p.classList.toggle("active", p.dataset.pane === tab.dataset.tab);
        }
      });
    });
  });
};

// ── Site Auths ────────────────────────────────────────────────────────────

let _siteAuths = []; // cached list for dropdowns
let _editingSiteAuth = null;
let _saExtraFields = []; // extra form fields list

const loadSiteAuths = async () => {
  try {
    const { items } = await API.siteAuths.list();
    _siteAuths = items || [];
    renderSiteAuthsTable();
  } catch (err) {
    UI.toast("Помилка завантаження авторизацій: " + err.message, "error");
  }
};

const renderSiteAuthsTable = () => {
  const statusLabel = { pending: "Очікує", active: "Активна", error: "Помилка" };
  const statusClass = { pending: "badge-idle", active: "badge-running", error: "badge-error" };
  const typeLabel = { form: "Авто (форма)", manual: "Ручні cookie" };

  const rows = _siteAuths.map((a) => `
    <tr>
      <td><strong>${escHtml(a.name)}</strong></td>
      <td style="font-size:12px;color:var(--text-2)">${escHtml(a.loginUrl)}</td>
      <td>${escHtml(typeLabel[a.type] || a.type)}</td>
      <td><span class="badge ${statusClass[a.status] || 'badge-idle'}">${statusLabel[a.status] || a.status}</span></td>
      <td style="font-size:12px">${a.cookiesUpdatedAt ? UI.fmtDate(a.cookiesUpdatedAt) : "—"}</td>
      <td>
        <div style="display:flex;gap:6px">
          <button class="btn btn-xs btn-ghost" onclick="editSiteAuth('${a._id}')">Редагувати</button>
          ${a.type === 'form' ? `<button class="btn btn-xs btn-primary" onclick="runSiteAuth('${a._id}')">↻ Авторизація</button>` : ''}
          <button class="btn btn-xs btn-danger" onclick="deleteSiteAuth('${a._id}')">Видалити</button>
        </div>
      </td>
    </tr>
  `).join('');

  UI.setHtml('site-auths-tbody', rows || '<tr><td colspan="6" style="text-align:center;color:var(--text-2)">Авторизацій ще немає</td></tr>');
};

const openSiteAuthModal = (auth = null) => {
  _editingSiteAuth = auth;
  _saExtraFields = auth?.formConfig?.extraFields ? [...auth.formConfig.extraFields] : [];

  document.getElementById('site-auth-modal-title').textContent = auth ? 'Редагувати авторизацію' : 'Нова авторизація';
  document.getElementById('sa-name').value = auth?.name || '';
  document.getElementById('sa-type').value = auth?.type || 'form';
  document.getElementById('sa-login-url').value = auth?.loginUrl || '';
  document.getElementById('sa-username-sel').value = auth?.formConfig?.usernameSelector || '';
  document.getElementById('sa-username-val').value = auth?.credentials?.username || '';
  document.getElementById('sa-password-sel').value = auth?.formConfig?.passwordSelector || '';
  document.getElementById('sa-password-val').value = auth?.credentials?.password || '';
  document.getElementById('sa-submit-sel').value = auth?.formConfig?.submitSelector || '';
  document.getElementById('sa-success-sel').value = auth?.formConfig?.successSelector || '';
  document.getElementById('sa-cookies-manual').value = auth?.cookies || '';

  const statusRow = document.getElementById('sa-status-row');
  const statusText = document.getElementById('sa-status-text');
  if (auth?.lastError) {
    statusRow.style.display = '';
    statusRow.style.background = 'var(--danger, #fee2e2)';
    statusText.textContent = 'Помилка: ' + auth.lastError;
  } else if (auth?.cookiesUpdatedAt) {
    statusRow.style.display = '';
    statusRow.style.background = 'var(--bg-2)';
    statusText.textContent = 'Cookies оновлено: ' + UI.fmtDate(auth.cookiesUpdatedAt);
  } else {
    statusRow.style.display = 'none';
  }

  renderSaExtraFields();
  toggleSaTypeView();
  document.getElementById('site-auth-modal').classList.add('open');
};

const toggleSaTypeView = () => {
  const type = document.getElementById('sa-type').value;
  document.getElementById('sa-form-config').style.display = type === 'form' ? '' : 'none';
  document.getElementById('sa-manual-config').style.display = type === 'manual' ? '' : 'none';
};

const renderSaExtraFields = () => {
  const container = document.getElementById('sa-extra-fields-container');
  if (!container) return;
  container.innerHTML = _saExtraFields.map((f, i) => `
    <div style="display:grid;grid-template-columns:1fr 1fr auto;gap:6px;margin-bottom:6px;align-items:center">
      <input class="form-control" style="font-size:13px" value="${escHtml(f.selector)}"
        placeholder="CSS селектор" onchange="updateSaExtraField(${i},'selector',this.value)" />
      <input class="form-control" style="font-size:13px" value="${escHtml(f.value)}"
        placeholder="Значення" onchange="updateSaExtraField(${i},'value',this.value)" />
      <button class="btn btn-xs btn-danger" onclick="removeSaExtraField(${i})">✕</button>
    </div>
  `).join('');
};

const updateSaExtraField = (i, key, val) => { _saExtraFields[i][key] = val; };
const removeSaExtraField = (i) => { _saExtraFields.splice(i, 1); renderSaExtraFields(); };

const closeSiteAuthModal = () =>
  document.getElementById('site-auth-modal').classList.remove('open');

const saveSiteAuth = async () => {
  const name = document.getElementById('sa-name').value.trim();
  const loginUrl = document.getElementById('sa-login-url').value.trim();
  const type = document.getElementById('sa-type').value;
  if (!name || !loginUrl) { UI.toast('Назва та URL обовʼязкові', 'error'); return; }

  const body = {
    name, loginUrl, type,
    formConfig: {
      usernameSelector: document.getElementById('sa-username-sel').value.trim() || null,
      passwordSelector: document.getElementById('sa-password-sel').value.trim() || null,
      submitSelector:   document.getElementById('sa-submit-sel').value.trim() || null,
      successSelector:  document.getElementById('sa-success-sel').value.trim() || null,
      extraFields: _saExtraFields.filter((f) => f.selector),
    },
    credentials: {
      username: document.getElementById('sa-username-val').value || null,
      password: document.getElementById('sa-password-val').value || null,
    },
  };

  if (type === 'manual') {
    body.cookies = document.getElementById('sa-cookies-manual').value.trim() || null;
    if (body.cookies) { body.status = 'active'; body.cookiesUpdatedAt = new Date().toISOString(); }
  }

  const btn = document.getElementById('btn-save-site-auth');
  UI.loading(btn, true);
  try {
    if (_editingSiteAuth) {
      await API.siteAuths.update(_editingSiteAuth._id, body);
      UI.toast('Авторизацію оновлено', 'success');
    } else {
      await API.siteAuths.create(body);
      UI.toast('Авторизацію створено', 'success');
    }
    closeSiteAuthModal();
    await loadSiteAuths();
  } catch (err) {
    UI.toast(err.message, 'error');
  } finally {
    UI.loading(btn, false);
  }
};

const editSiteAuth = async (id) => {
  const auth = _siteAuths.find((a) => a._id === id);
  if (auth) openSiteAuthModal(auth);
};

const deleteSiteAuth = async (id) => {
  if (!UI.confirm('Видалити авторизацію?')) return;
  try {
    await API.siteAuths.delete(id);
    UI.toast('Видалено', 'success');
    await loadSiteAuths();
  } catch (err) {
    UI.toast(err.message, 'error');
  }
};

const runSiteAuth = async (id) => {
  const btn = document.querySelector(`[onclick="runSiteAuth('${id}')"]`);
  if (btn) UI.loading(btn, true);
  try {
    await API.siteAuths.authenticate(id);
    UI.toast('Авторизацію виконано! Cookies збережено.', 'success');
    await loadSiteAuths();
  } catch (err) {
    UI.toast('Помилка авторизації: ' + err.message, 'error');
  } finally {
    if (btn) UI.loading(btn, false);
  }
};

// Populate site-auth dropdown in task modal
const populateSiteAuthDropdown = async (selectedId = null) => {
  try {
    if (!_siteAuths.length) await loadSiteAuths();
    const sel = document.getElementById('tf-site-auth');
    if (!sel) return;
    const opts = _siteAuths.map((a) =>
      `<option value="${a._id}" ${a._id === selectedId ? 'selected' : ''}>${escHtml(a.name)} (${a.type === 'form' ? 'авто' : 'cookie'})</option>`
    ).join('');
    sel.innerHTML = '<option value="">— Без авторизації —</option>' + opts;
    if (selectedId) sel.value = selectedId;
  } catch { /* silently ignore */ }
};

// ── Utils ─────────────────────────────────────────────────────────────────
const escHtml = (str) =>
  String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

// ── API Tester ────────────────────────────────────────────────────────────
const loadApiPage = async () => {
  const tok = API.getToken() || "";
  const el = document.getElementById("api-token-display");
  if (el) el.textContent = tok ? tok.slice(0, 24) + "…" : "—";

  try {
    const { tasks } = await API.tasks.list({ limit: 500 });
    const sel = document.getElementById("api-task-sel");
    if (sel) {
      sel.innerHTML = '<option value="">— оберіть задачу —</option>' +
        tasks.map((t) => `<option value="${escHtml(String(t._id))}">${escHtml(t.name)}</option>`).join("");
      sel.addEventListener("change", buildApiUrl);
    }
  } catch {}

  try {
    const { domains } = await API.results.getDomains();
    const sel = document.getElementById("api-domain-sel");
    if (sel) {
      sel.innerHTML = '<option value="">— оберіть домен —</option>' +
        domains.map((d) => `<option value="${escHtml(d.domain)}">${escHtml(d.domain)} (${d.taskCount})</option>`).join("");
      sel.addEventListener("change", buildApiUrl);
    }
  } catch {}

  ["api-task-format","api-domain-format","api-task-from","api-task-to","api-domain-from","api-domain-to","api-task-page","api-task-limit","api-domain-page","api-domain-limit"]
    .forEach((id) => document.getElementById(id)?.addEventListener("input", buildApiUrl));

  buildApiUrl();
};

const _apiActiveTab = () =>
  document.querySelector("#api-tabs .tab.active")?.dataset.apitab || "task";

const buildApiUrl = () => {
  const tab = _apiActiveTab();
  let path = "";

  if (tab === "task") {
    const taskId = document.getElementById("api-task-sel")?.value;
    const fmt = document.getElementById("api-task-format")?.value || "json";
    const from = document.getElementById("api-task-from")?.value;
    const to = document.getElementById("api-task-to")?.value;
    const page = document.getElementById("api-task-page")?.value;
    const limit = document.getElementById("api-task-limit")?.value;
    if (taskId) {
      const p = new URLSearchParams();
      if (from) p.set("filterFrom", from);
      if (to) p.set("filterTo", to);
      if (page) p.set("page", page);
      if (limit) p.set("limit", limit);
      const qs = p.toString() ? "?" + p.toString() : "";
      path = `/api/tasks/${taskId}/export/${fmt}${qs}`;
    }
  } else {
    const domain = document.getElementById("api-domain-sel")?.value;
    const fmt = document.getElementById("api-domain-format")?.value || "json";
    const from = document.getElementById("api-domain-from")?.value;
    const to = document.getElementById("api-domain-to")?.value;
    const page = document.getElementById("api-domain-page")?.value;
    const limit = document.getElementById("api-domain-limit")?.value;
    if (domain) {
      const p = new URLSearchParams({ domain, format: fmt });
      if (from) p.set("filterFrom", from);
      if (to) p.set("filterTo", to);
      if (page) p.set("page", page);
      if (limit) p.set("limit", limit);
      path = `/api/export/domain?${p}`;
    }
  }

  const absUrl = path ? `${window.location.origin}${path}` : "—";
  const token = API.getToken() || "<TOKEN>";
  const curl = path
    ? `curl -H "Authorization: Bearer ${token}" \\\n  "${absUrl}"`
    : "—";

  const urlEl = document.getElementById("api-url-display");
  const curlEl = document.getElementById("api-curl-display");
  if (urlEl) urlEl.textContent = absUrl;
  if (curlEl) curlEl.textContent = curl;
  const wrap = document.getElementById("api-result-wrap");
  if (wrap) wrap.style.display = "none";
};

const runApiTest = async () => {
  const absUrl = document.getElementById("api-url-display")?.textContent;
  if (!absUrl || absUrl === "—") return UI.toast("Оберіть задачу або домен", "error");

  const tab = _apiActiveTab();
  const fmt = document.getElementById(tab === "task" ? "api-task-format" : "api-domain-format")?.value;
  if (fmt !== "json") {
    UI.toast("Перегляд доступний лише для JSON — для інших форматів натисніть «Завантажити»", "info");
    return;
  }

  const btn = document.getElementById("btn-api-run");
  try {
    if (btn) { btn.disabled = true; btn.textContent = "⏳ Виконую…"; }
    const resp = await fetch(absUrl, { headers: { Authorization: `Bearer ${API.getToken() || ""}` } });
    const data = await resp.json();
    const wrap = document.getElementById("api-result-wrap");
    const pre = document.getElementById("api-result-pre");
    const info = document.getElementById("api-result-info");
    const cnt = Array.isArray(data) ? data.length : null;
    const total = resp.headers.get("X-Total-Count");
    const page = resp.headers.get("X-Page");
    const pages = resp.headers.get("X-Total-Pages");
    let infoText = cnt !== null ? `${cnt} записів` : (resp.ok ? "OK" : `Помилка ${resp.status}`);
    if (total !== null) infoText += ` (всього: ${total}${page ? `, сторінка ${page}/${pages}` : ""})`;
    if (info) info.textContent = infoText;
    if (pre) pre.textContent = JSON.stringify(data, null, 2).slice(0, 100000);
    if (wrap) wrap.style.display = "block";
  } catch (e) {
    UI.toast("Помилка: " + e.message, "error");
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = "▶ Виконати (JSON)"; }
  }
};

const runApiDownload = async () => {
  const absUrl = document.getElementById("api-url-display")?.textContent;
  if (!absUrl || absUrl === "—") return UI.toast("Оберіть задачу або домен", "error");
  try {
    UI.toast("Генерую файл…", "info");
    const resp = await fetch(absUrl, { headers: { Authorization: `Bearer ${API.getToken() || ""}` } });
    if (!resp.ok) { const d = await resp.json().catch(() => ({})); throw new Error(d.message || `HTTP ${resp.status}`); }
    const blob = await resp.blob();
    const cd = resp.headers.get("Content-Disposition") || "";
    const m = cd.match(/filename\*=UTF-8''([^;]+)/) || cd.match(/filename="([^"]+)"/);
    const filename = m ? decodeURIComponent(m[1]) : "export";
    const url = URL.createObjectURL(blob);
    Object.assign(document.createElement("a"), { href: url, download: filename }).click();
    URL.revokeObjectURL(url);
  } catch (e) { UI.toast(e.message, "error"); }
};

const copyApiToken = () =>
  navigator.clipboard.writeText(API.getToken() || "")
    .then(() => UI.toast("Токен скопійовано", "success"));

const copyApiUrl = () => {
  const t = document.getElementById("api-url-display")?.textContent;
  if (t && t !== "—") navigator.clipboard.writeText(t).then(() => UI.toast("URL скопійовано", "success"));
};

const copyApiCurl = () => {
  const t = document.getElementById("api-curl-display")?.textContent;
  if (t && t !== "—") navigator.clipboard.writeText(t).then(() => UI.toast("cURL скопійовано", "success"));
};

const apiSetPeriod = (preset, type) => {
  const fmt = (d) => d.toISOString().slice(0, 10);
  const fromEl = document.getElementById(`api-${type}-from`);
  const toEl = document.getElementById(`api-${type}-to`);
  if (!fromEl || !toEl) return;
  if (preset === "clear") { fromEl.value = ""; toEl.value = ""; }
  else {
    const today = new Date(); today.setHours(0, 0, 0, 0);
    if (preset === "today") { fromEl.value = fmt(today); toEl.value = fmt(today); }
    else if (preset === "week") { const f = new Date(today); f.setDate(f.getDate() - 6); fromEl.value = fmt(f); toEl.value = fmt(today); }
    else if (preset === "month") { const f = new Date(today); f.setDate(f.getDate() - 29); fromEl.value = fmt(f); toEl.value = fmt(today); }
  }
  buildApiUrl();
};

// ── Init ──────────────────────────────────────────────────────────────────
document.addEventListener("DOMContentLoaded", async () => {
  // Selector panel
  Selector.init();

  // Auth
  document.getElementById("login-form")?.addEventListener("submit", Auth.login);
  document
    .getElementById("register-form")
    ?.addEventListener("submit", Auth.register);
  document.getElementById("btn-logout")?.addEventListener("click", Auth.logout);

  // Auto-logout on token expiry (any 401 from the API)
  window.addEventListener("auth:expired", () => {
    UI.toast("Сесія завершилась — увійдіть знову", "error");
    Auth.logout();
  });

  // Nav
  document.querySelectorAll("[data-page]").forEach((el) => {
    el.addEventListener("click", () => navigate(el.dataset.page));
  });

  // Лічильник помилок сервера в меню
  startErrorsBadge();

  // API tester tabs
  document.querySelectorAll("#api-tabs .tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      document.querySelectorAll("#api-tabs .tab").forEach((t) => t.classList.remove("active"));
      tab.classList.add("active");
      const t = tab.dataset.apitab;
      document.getElementById("api-panel-task").classList.toggle("hidden", t !== "task");
      document.getElementById("api-panel-domain").classList.toggle("hidden", t !== "domain");
      buildApiUrl();
    });
  });

  // Mobile sidebar toggle
  document.getElementById("mobile-nav-toggle")?.addEventListener("click", () => {
    document.body.classList.toggle("sidebar-open");
  });
  document.getElementById("sidebar")?.addEventListener("click", (e) => {
    if (window.innerWidth <= 960 && e.target.closest(".nav-item")) {
      document.body.classList.remove("sidebar-open");
    }
  });

  // Task modal
  document
    .getElementById("btn-new-task")
    ?.addEventListener("click", () => openTaskModal());
  document
    .getElementById("btn-new-task-quick")
    ?.addEventListener("click", () => openTaskModal());
  document
    .getElementById("btn-close-task-modal")
    ?.addEventListener("click", closeTaskModal);
  document.getElementById("btn-save-task")?.addEventListener("click", saveTask);
  document
    .getElementById("tf-cron-simple")
    ?.addEventListener("change", updateCronFromSimple);
  document
    .getElementById("tf-cron-simple-minutes")
    ?.addEventListener("input", () => {
      if (
        document.getElementById("tf-cron-simple")?.value === "every_n_minutes"
      ) {
        updateCronFromSimple();
      }
    });
  document.getElementById("tf-cron")?.addEventListener("input", () => {
    const select = document.getElementById("tf-cron-simple");
    const minutesInput = document.getElementById("tf-cron-simple-minutes");
    if (select) select.value = "manual";
    if (minutesInput) minutesInput.style.display = "none";
  });
  document
    .getElementById("btn-close-live-monitor")
    ?.addEventListener("click", () => {
      LiveMonitor.close();
      Lanes.reset();
      document.getElementById("live-monitor-modal").classList.remove("open");
    });
  const updatePaginationOffsetRow = () => {
    const type = document.getElementById("tf-pagination-type")?.value;
    const row = document.getElementById("tf-pagination-offset-row");
    if (row) row.style.display = type === "url-pattern" ? "" : "none";
  };
  document
    .getElementById("tf-pagination-type")
    ?.addEventListener("change", updatePaginationOffsetRow);
  updatePaginationOffsetRow();
  // Коли JSON path змінюється — перемальовуємо поля щоб оновити placeholders
  document.getElementById("tf-json-path")?.addEventListener("input", () => {
    if (state.fields.length > 0) renderFieldRows();
  });

  document
    .getElementById("tf-crawl-enabled")
    ?.addEventListener("change", (e) => {
      document.getElementById("tf-crawl-options").style.display = e.target
        .checked
        ? "block"
        : "none";
    });
  document
    .getElementById("tf-pre-enabled")
    ?.addEventListener("change", (e) => {
      document.getElementById("tf-pre-options").style.display = e.target
        .checked
        ? "block"
        : "none";
    });
  document.getElementById("tf-oc-mode")?.addEventListener("change", toggleOrderCountMode);
  document
    .getElementById("tf-oc-enabled")
    ?.addEventListener("change", (e) => {
      document.getElementById("tf-oc-options").style.display = e.target
        .checked
        ? "block"
        : "none";
    });
  document
    .getElementById("tf-oc-preset")
    ?.addEventListener("click", fillServiceMarketPreset);
  document
    .getElementById("tf-oc-quickstart")
    ?.addEventListener("click", startOrderCountQuickstart);
  document
    .getElementById("tf-notification-enabled")
    ?.addEventListener("change", (e) => {
      document.getElementById("tf-notification-options").style.display = e
        .target.checked
        ? "block"
        : "none";
    });
  document
    .getElementById("btn-add-request")
    ?.addEventListener("click", addRequest);
  document.getElementById("btn-add-field")?.addEventListener("click", addField);
  document
    .getElementById("btn-add-detail-field")
    ?.addEventListener("click", addDetailField);
  document
    .getElementById("btn-open-selector")
    ?.addEventListener("click", () => {
      const url = document.getElementById("tf-url").value.trim();
      Selector.open(url, (sel) => {
        document.getElementById("tf-item-sel").value = sel;
      });
    });
  document.getElementById("btn-scan-fields")?.addEventListener("click", () => {
    const url = document.getElementById("tf-url").value.trim();
    const itemSel = document.getElementById("tf-item-sel").value.trim();
    if (!itemSel) {
      UI.toast("Спочатку оберіть селектор контейнера", "warning");
      return;
    }
    Selector.open(
      url,
      (fields) => {
        // fields is array of {name, selector, type}
        state.fields = fields.map((f) => ({
          name: f.name,
          selector: f.selector,
          attr: null,
          transform: null,
          type: f.type,
        }));
        renderFieldRows();
        UI.toast("Поля скановано: " + fields.length, "success");
      },
      "fields",
      itemSel,
    );
  });

  // Proxy modal
  document
    .getElementById("btn-import-proxy-open")
    ?.addEventListener("click", () => {
      document.getElementById("proxy-modal").classList.add("open");
    });
  document
    .getElementById("btn-close-proxy-modal")
    ?.addEventListener("click", () => {
      document.getElementById("proxy-modal").classList.remove("open");
    });
  document
    .getElementById("btn-import-proxies")
    ?.addEventListener("click", importProxies);
  document
    .getElementById("btn-check-all-proxies")
    ?.addEventListener("click", async () => {
      try {
        await API.proxies.checkAll();
        UI.toast("Перевірку проксі розпочато...", "info");
      } catch (err) {
        UI.toast(err.message, err.status === 409 ? "warning" : "error");
      }
      pollProxyCheck();
    });

  // Results run selector
  document
    .getElementById("runs-select")
    ?.addEventListener("change", async () => {
      if (!state.selectedTaskId) return;
      await loadResults();
    });

  document.getElementById("results-filter-search")?.addEventListener(
    "input",
    debounce(() => loadResults(), 300),
  );
  document
    .getElementById("results-filter-status")
    ?.addEventListener("change", () => loadResults());
  document
    .getElementById("results-filter-changed")
    ?.addEventListener("change", () => loadResults());
  document
    .getElementById("btn-open-export-fields")
    ?.addEventListener("click", (e) => {
      e.preventDefault(); closeExportMenu();
      openExportFieldsModal();
    });
  document
    .getElementById("btn-reset-results-filters")
    ?.addEventListener("click", () => {
      const search = document.getElementById("results-filter-search");
      const status = document.getElementById("results-filter-status");
      const changed = document.getElementById("results-filter-changed");
      if (search) search.value = "";
      if (status) status.value = "";
      if (changed) changed.checked = false;
      loadResults();
    });

  // Export dropdown toggle
  document.getElementById("btn-export-dropdown")?.addEventListener("click", (e) => {
    e.stopPropagation();
    const menu = document.getElementById("export-menu");
    if (menu) menu.classList.toggle("open");
  });
  document.addEventListener("click", () => {
    document.getElementById("export-menu")?.classList.remove("open");
  });

  document.getElementById("btn-domain-export")?.addEventListener("click", () => {
    document.getElementById("export-menu")?.classList.remove("open");
    openDomainExportModal();
  });
  document.getElementById("btn-forward-api")?.addEventListener("click", openForwardApiModal);
  document.getElementById("btn-select-changed")?.addEventListener("click", selectChangedResults);
  document.getElementById("btn-close-forward-modal")?.addEventListener("click", () =>
    document.getElementById("forward-api-modal")?.classList.remove("open"));
  document.getElementById("btn-close-forward-modal-2")?.addEventListener("click", () =>
    document.getElementById("forward-api-modal")?.classList.remove("open"));
  document.getElementById("btn-do-forward")?.addEventListener("click", doForwardToApi);

  document.getElementById("btn-open-analytics")?.addEventListener("click", () => {
    const sec = document.getElementById("analytics-section");
    if (!sec) return;
    if (sec.style.display === "none") {
      sec.style.display = "";
      loadAnalytics();
    } else {
      sec.style.display = "none";
    }
  });

  document.getElementById("btn-open-search")?.addEventListener("click", () => {
    const sec = document.getElementById("search-section");
    if (!sec) return;
    sec.style.display = sec.style.display === "none" ? "" : "none";
  });

  document.getElementById("search-field")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") searchByField();
  });
  document.getElementById("search-value")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") searchByField();
  });
  document.getElementById("analytics-days")?.addEventListener("change", loadAnalytics);

  const closeExportMenu = () => document.getElementById("export-menu")?.classList.remove("open");
  // Export buttons
  document.getElementById("btn-export-json")?.addEventListener("click", (e) => {
    e.preventDefault(); closeExportMenu();
    triggerExportDownload("json");
  });
  document.getElementById("btn-export-csv")?.addEventListener("click", (e) => {
    e.preventDefault(); closeExportMenu();
    triggerExportDownload("csv");
  });
  document
    .getElementById("btn-export-excel")
    ?.addEventListener("click", (e) => {
      e.preventDefault(); closeExportMenu();
      triggerExportDownload("excel");
    });
  const TXT_KEY = "txt_export_settings";
  const loadTxtSettings = () => {
    try {
      const s = JSON.parse(localStorage.getItem(TXT_KEY) || "{}");
      if (s.template !== undefined)
        document.getElementById("txt-template").value = s.template;
      if (s.fieldSep !== undefined)
        document.getElementById("txt-field-sep").value = s.fieldSep;
      if (s.recordSep !== undefined)
        document.getElementById("txt-record-sep").value = s.recordSep;
      if (s.includeHeader !== undefined)
        document.getElementById("txt-include-header").checked = s.includeHeader;
    } catch {}
  };
  const saveTxtSettings = () => {
    try {
      localStorage.setItem(
        TXT_KEY,
        JSON.stringify({
          template: document.getElementById("txt-template").value,
          fieldSep: document.getElementById("txt-field-sep").value,
          recordSep: document.getElementById("txt-record-sep").value,
          includeHeader: document.getElementById("txt-include-header").checked,
        }),
      );
    } catch {}
  };
  document.getElementById("btn-export-txt")?.addEventListener("click", (e) => {
    e.preventDefault(); closeExportMenu();
    loadTxtSettings();
    document.getElementById("txt-export-modal").classList.add("open");
  });
  const closeTxtModal = () =>
    document.getElementById("txt-export-modal").classList.remove("open");
  document
    .getElementById("btn-close-txt-modal")
    ?.addEventListener("click", closeTxtModal);
  document
    .getElementById("btn-close-txt-modal-2")
    ?.addEventListener("click", closeTxtModal);
  document
    .getElementById("btn-close-export-fields-modal")
    ?.addEventListener("click", () => {
      document.getElementById("export-fields-modal").classList.remove("open");
    });
  document
    .getElementById("btn-close-export-fields-modal-2")
    ?.addEventListener("click", () => {
      document.getElementById("export-fields-modal").classList.remove("open");
    });
  document
    .getElementById("btn-save-export-fields")
    ?.addEventListener("click", (e) => {
      e.preventDefault();
      applyExportFieldConfig();
    });
  document
    .getElementById("btn-do-export-txt")
    ?.addEventListener("click", async () => {
      if (!state.selectedTaskId) return;
      saveTxtSettings();
      const template = document.getElementById("txt-template").value;
      const fieldSep = document.getElementById("txt-field-sep").value;
      const recordSep = document.getElementById("txt-record-sep").value;
      const includeHeader =
        document.getElementById("txt-include-header").checked;
      const runId = document.getElementById("runs-select")?.value || undefined;
      const btn = document.getElementById("btn-do-export-txt");
      UI.loading(btn, true);
      try {
        const exportParams = {
          ...getExportParams(),
          fieldSep,
          recordSep,
          template: template || undefined,
          includeHeader: String(includeHeader),
        };
        const { blob, filename } = await API.results.exportFile(
          state.selectedTaskId,
          "txt",
          undefined,
          exportParams,
        );
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        closeTxtModal();
      } catch (err) {
        UI.toast("Помилка TXT експорту: " + err.message, "error");
      } finally {
        UI.loading(btn, false);
      }
    });

  // Site auths page + modal
  document.getElementById('btn-new-site-auth')?.addEventListener('click', () => openSiteAuthModal());
  document.getElementById('btn-close-site-auth-modal')?.addEventListener('click', closeSiteAuthModal);
  document.getElementById('btn-cancel-site-auth-modal')?.addEventListener('click', closeSiteAuthModal);
  document.getElementById('btn-save-site-auth')?.addEventListener('click', saveSiteAuth);
  document.getElementById('sa-type')?.addEventListener('change', toggleSaTypeView);
  document.getElementById('btn-add-sa-extra-field')?.addEventListener('click', () => {
    _saExtraFields.push({ selector: '', value: '' });
    renderSaExtraFields();
  });

  // Tabs
  initTabs();

  // Simple / Advanced mode switch inside task modal
  document.getElementById("task-mode-switch")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-task-mode]");
    if (!btn) return;
    const mode = btn.dataset.taskMode;
    const modal = document.getElementById("task-modal");
    if (!modal) return;
    const isSimple = mode === "simple";
    modal.classList.toggle("task-simple-mode", isSimple);
    document.querySelectorAll("#task-mode-switch [data-task-mode]").forEach((b) => {
      b.className = b === btn ? "btn btn-primary btn-sm" : "btn btn-ghost btn-sm";
    });
    // If switching to simple and a hidden tab is active, move to basic
    if (isSimple) {
      const hiddenTabs = ["requests", "details", "advanced"];
      const activeTab = modal.querySelector(".tab.active[data-tab-group='task']");
      if (activeTab && hiddenTabs.includes(activeTab.dataset.tab)) {
        modal.querySelector("[data-tab='basic'][data-tab-group='task']")?.click();
      }
    }
  });

  // Preset buttons — pre-fill field names for common scraping scenarios
  const PRESETS = {
    catalog: [
      { name: "name",  selector: "", attr: null, transform: "trim" },
      { name: "price", selector: "", attr: null, transform: "trim" },
      { name: "link",  selector: "a", attr: "href", transform: null },
      { name: "image", selector: "img", attr: "src", transform: null },
    ],
    news: [
      { name: "title",       selector: "", attr: null, transform: "trim" },
      { name: "date",        selector: "", attr: null, transform: "trim" },
      { name: "description", selector: "", attr: null, transform: "trim" },
      { name: "link",        selector: "a", attr: "href", transform: null },
    ],
    directory: [
      { name: "name",    selector: "", attr: null, transform: "trim" },
      { name: "address", selector: "", attr: null, transform: "trim" },
      { name: "phone",   selector: "", attr: null, transform: "trim" },
      { name: "email",   selector: "", attr: null, transform: "trim" },
      { name: "website", selector: "a", attr: "href", transform: null },
    ],
  };
  document.querySelector(".setup-presets")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-preset]");
    if (!btn) return;
    const preset = PRESETS[btn.dataset.preset];
    if (!preset) return;
    state.fields = preset.map((f) => ({ ...f, type: "text", jsonPath: null, jsonFormat: null }));
    renderFieldRows();
    document.querySelectorAll(".setup-preset").forEach((b) => {
      b.classList.toggle("active", b === btn);
    });
    document.querySelector("[data-tab='selectors'][data-tab-group='task']")?.click();
  });

  // Check auth and navigate
  await Auth.init();
  if (API.getToken()) navigate("dashboard");

  // Auto-refresh dashboard every 30s
  setInterval(() => {
    if (state.currentPage === "dashboard") loadDashboard();
    if (state.currentPage === "tasks") loadTasks();
  }, 30000);
});

// ── Analytics ─────────────────────────────────────────────────────────────
let _analyticsChart = null;

const loadAnalytics = async () => {
  const taskId = state.selectedTaskId;
  if (!taskId) return;
  const days = parseInt(document.getElementById("analytics-days")?.value || "7");
  const cardsEl = document.getElementById("analytics-stat-cards");
  const canvasEl = document.getElementById("analytics-chart");
  if (!cardsEl || !canvasEl) return;

  cardsEl.innerHTML = '<span style="color:var(--text-2);font-size:13px">Завантаження...</span>';

  try {
    const data = await API.analytics.get(taskId, { days });
    const fields = data.fields || {};
    const labels = data.labels || [];

    // Stat cards
    cardsEl.innerHTML = "";
    const fieldNames = Object.keys(fields);
    if (!fieldNames.length) {
      cardsEl.innerHTML = '<span style="color:var(--text-2);font-size:13px">Немає даних про зміни за цей період</span>';
    }
    for (const fname of fieldNames) {
      const s = fields[fname];
      const card = document.createElement("div");
      card.style.cssText = "background:var(--surface-2,#f5f5f5);border-radius:8px;padding:12px 18px;min-width:160px;flex:1 1 160px;";
      card.innerHTML = `
        <div style="font-size:11px;color:var(--text-2);margin-bottom:4px;text-transform:uppercase;letter-spacing:.5px">${fname}</div>
        <div style="display:flex;gap:16px;flex-wrap:wrap">
          <div><div style="font-size:20px;font-weight:700">${s.total}</div><div style="font-size:11px;color:var(--text-2)">змін</div></div>
          ${s.sold > 0 ? `<div><div style="font-size:20px;font-weight:700;color:#e05">${s.sold}</div><div style="font-size:11px;color:var(--text-2)">продажі</div></div>` : ""}
          ${s.restock > 0 ? `<div><div style="font-size:20px;font-weight:700;color:#0a0">${s.restock}</div><div style="font-size:11px;color:var(--text-2)">надходження</div></div>` : ""}
        </div>`;
      cardsEl.appendChild(card);
    }

    // Chart
    if (_analyticsChart) { _analyticsChart.destroy(); _analyticsChart = null; }
    if (!fieldNames.length) return;

    const palette = ["#4e79a7","#f28e2b","#e15759","#76b7b2","#59a14f","#edc948","#b07aa1","#ff9da7","#9c755f","#bab0ac"];
    const datasets = [];
    fieldNames.forEach((fname, i) => {
      const s = fields[fname];
      if (s.byDay.some(d => d.sold > 0)) {
        datasets.push({
          label: `${fname} продажі`,
          data: s.byDay.map(d => d.sold),
          backgroundColor: palette[i % palette.length] + "cc",
          stack: fname,
        });
      }
      if (s.byDay.some(d => d.restock > 0)) {
        datasets.push({
          label: `${fname} надходж.`,
          data: s.byDay.map(d => d.restock),
          backgroundColor: palette[i % palette.length] + "55",
          borderColor: palette[i % palette.length],
          borderWidth: 1,
          stack: fname + "_r",
        });
      }
      if (!s.byDay.some(d => d.sold > 0) && !s.byDay.some(d => d.restock > 0)) {
        datasets.push({
          label: fname,
          data: s.byDay.map(d => d.count),
          backgroundColor: palette[i % palette.length] + "99",
          stack: fname,
        });
      }
    });

    _analyticsChart = new Chart(canvasEl, {
      type: "bar",
      data: { labels, datasets },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { position: "top" } },
        scales: {
          x: { stacked: false },
          y: { beginAtZero: true },
        },
      },
    });
  } catch (e) {
    cardsEl.innerHTML = `<span style="color:var(--danger,#e05);font-size:13px">Помилка: ${e.message}</span>`;
  }
};

// ── Help Modal ────────────────────────────────────────────────────────────
const showHelp = () => {
  document.getElementById("help-modal").classList.add("open");
};

const hideHelp = () => {
  document.getElementById("help-modal").classList.remove("open");
};

// Expose functions used in inline onclick/oninput handlers
Object.assign(window, {
  runTask,
  stopTask,
  resumeTask,
  loadMonitor,
  openMonitor,
  deleteTask,
  editTask,
  viewResults,
  showRunLog,
  updateFieldAtPath,
  removeFieldAtPath,
  addField,
  addSubFieldAtPath,
  openSelectorPickerAtPath,
  updateRequest,
  removeRequest,
  addRequest,
  insertRequestField,
  updateDetailField,
  removeDetailField,
  deleteResult,
  deleteAllResults,
  checkProxy,
  deleteProxy,
  openVpnModal,
  closeVpnModal,
  saveVpn,
  setVpnType,
  toggleVpn,
  openVpnGateModal,
  closeVpnGateModal,
  startVpnGateImport,
  openSiteCheck,
  checkAllProxiesOnSite,
  runSiteCheck,
  toggleProxyChoice,
  showSubTaskHistory,
  runSubTaskNow,
  toggleSubTask,
  disableSubTask,
  showHelp,
  hideHelp,
  exportSubTaskHistory,
  loadAnalytics,
  searchByField,
  copySearchUrl,
});

// ── Search by field tester ────────────────────────────────────────────────
async function searchByField() {
  const field = document.getElementById("search-field")?.value?.trim();
  const value = document.getElementById("search-value")?.value ?? "";
  const limit = parseInt(document.getElementById("search-limit")?.value) || 100;
  const taskId = state.selectedTaskId;

  if (!taskId) return;
  if (!field || value === "") {
    UI.toast("Вкажіть назву поля та значення", "warning");
    return;
  }

  const params = new URLSearchParams({ field, value, limit });
  const url = `${location.origin}/api/tasks/${taskId}/results/search?${params}`;
  document.getElementById("search-url-input").value = url;
  document.getElementById("search-url-row").style.display = "";

  const btn = document.getElementById("btn-do-search");
  UI.loading(btn, true);
  document.getElementById("search-result-wrap").style.display = "none";

  try {
    const data = await API.results.search(taskId, field, value, limit);
    const count = data.total ?? data.items?.length ?? 0;
    document.getElementById("search-result-count").textContent = `${count} збігів`;
    document.getElementById("search-result-pre").textContent =
      JSON.stringify(data.items ?? data, null, 2);
    document.getElementById("search-result-wrap").style.display = "";
  } catch (err) {
    UI.toast("Помилка пошуку: " + err.message, "error");
  } finally {
    UI.loading(btn, false);
  }
}

function copySearchUrl() {
  const url = document.getElementById("search-url-input")?.value;
  if (!url) return;
  navigator.clipboard.writeText(url)
    .then(() => UI.toast("URL скопійовано", "success"))
    .catch(() => UI.toast("Не вдалось скопіювати", "error"));
}
