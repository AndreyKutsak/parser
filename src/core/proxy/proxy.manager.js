/**
 * Proxy Manager — handles proxy rotation, health tracking, and validation
 */
const proxyRepo = require("../../db/repositories/proxy.repository");
const { validateProxy, validateBatch, precheck, checkSite, checkSiteBatch, fetchSiteOnce } = require("./proxy.validator");

/**
 * Приводить введене користувачем до URL: "zapchasty.com.ua" → "https://zapchasty.com.ua/".
 * Повну адресу сторінки (з http(s):// і шляхом) лишає як є. Кидає 400, якщо це не адреса сайту.
 */
const normalizeSiteUrl = (input) => {
  let s = String(input || "").trim();
  if (!/^https?:\/\//i.test(s)) s = "https://" + s;
  let u;
  try {
    u = new URL(s);
  } catch {
    u = null;
  }
  if (!u || !u.hostname.includes(".") || /\s/.test(s)) {
    throw Object.assign(new Error("Вкажіть домен сайту, напр. zapchasty.com.ua, або повну адресу сторінки"), { statusCode: 400 });
  }
  return u.toString();
};

const toSiteCheck = (url, r) => ({
  url, ok: r.ok, status: r.status, responseTime: r.responseTime, title: r.title, blocked: r.blocked, error: r.error, at: new Date(),
});
const { validateWgConfig } = require("./wg-config");
const { validateOvpnConfig } = require("./ovpn-config");
const vpngate = require("./vpngate.importer");
const logger = require("../../utils/logger");

const badRequest = (msg) => Object.assign(new Error(msg), { statusCode: 400 });

const PROXY_PROTOCOLS = ["http", "https", "socks4", "socks5"];
const safeDecode = (s) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

/**
 * Розбирає один рядок списку проксі. Підтримує:
 *   host:port
 *   host:port:user:pass            (пароль може містити «:»)
 *   user:pass@host:port
 *   proto://host:port
 *   proto://user:pass@host:port    (логін/пароль у URL-кодуванні декодуються)
 * Логін/пароль/протокол із рядка мають пріоритет над значеннями «за замовчуванням» з форми;
 * порожні значення з форми нічого не перетирають.
 * @returns {{protocol,host,port,username?,password?}|null}
 */
const parseProxyLine = (rawLine, defaults = {}) => {
  const line = String(rawLine || "").trim();
  if (!line || line.startsWith("#")) return null;

  const defProtocol = PROXY_PROTOCOLS.includes(String(defaults.protocol || "").toLowerCase())
    ? String(defaults.protocol).toLowerCase()
    : "http";
  const defUser = String(defaults.username || "").trim();
  const defPass = String(defaults.password || "");

  let protocol = defProtocol;
  let rest = line;
  const scheme = /^([a-z0-9]+):\/\//i.exec(line);
  if (scheme) {
    protocol = scheme[1].toLowerCase();
    if (protocol === "socks") protocol = "socks5";
    if (!PROXY_PROTOCOLS.includes(protocol)) return null;
    rest = line.slice(scheme[0].length).replace(/\/+$/, "");
  }

  let host, portStr, username, password;
  const at = rest.lastIndexOf("@");
  if (at !== -1) {
    // user:pass@host:port — пароль може містити «@» чи «:», тому ділимо по останньому «@» і першому «:»
    const cred = rest.slice(0, at);
    const hp = rest.slice(at + 1).split(":");
    if (hp.length !== 2) return null;
    [host, portStr] = hp;
    const c = cred.indexOf(":");
    username = c === -1 ? cred : cred.slice(0, c);
    password = c === -1 ? "" : cred.slice(c + 1);
    if (scheme) {
      username = safeDecode(username);
      password = safeDecode(password);
    }
  } else {
    const parts = rest.split(":");
    if (parts.length < 2 || parts.length === 3) return null;
    [host, portStr] = parts;
    if (parts.length >= 4) {
      username = parts[2];
      password = parts.slice(3).join(":");
    }
  }

  host = String(host || "").trim();
  const port = Number(String(portStr || "").trim());
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) return null;

  username = (username || "").trim() || defUser;
  password = username === defUser && !(password || "") ? defPass : password || "";

  const out = { protocol, host, port };
  if (username) {
    out.username = username;
    out.password = password;
  }
  return out;
};

/** Тип конфігу за вмістом: WireGuard має [Interface], OpenVPN — remote / <ca>. */
const detectVpnType = (config, fallback) =>
  /^\s*\[Interface\]/im.test(config) ? "wireguard"
  : /^\s*remote\s/im.test(config) || /<ca>/i.test(config) ? "openvpn"
  : fallback || "wireguard";

/** Перевірка конфігу потрібного типу → поля запису або 400 з усіма помилками. */
const vpnConfigFields = (type, config, { username, password } = {}) => {
  if (type === "openvpn") {
    const { errors, endpoint, proto, needsAuth } = validateOvpnConfig(config);
    if (errors.length) throw badRequest(errors.join("; "));
    if (needsAuth && !username) throw badRequest("Сервер вимагає логін і пароль (у .ovpn є auth-user-pass) — заповніть їх");
    return {
      vpnType: "openvpn", ovpnConfig: config, vpnEndpoint: endpoint, vpnProto: proto, vpnNeedsAuth: needsAuth,
      ...(username ? { vpnUsername: username } : {}), ...(password ? { vpnPassword: password } : {}),
    };
  }
  const { errors, endpoint } = validateWgConfig(config);
  if (errors.length) throw badRequest(errors.join("; "));
  return { vpnType: "wireguard", wgConfig: config, vpnEndpoint: endpoint };
};

const stripSecrets = (obj) => {
  if (!obj) return obj;
  delete obj.wgConfig;
  delete obj.ovpnConfig;
  delete obj.vpnPassword;
  return obj;
};

/** Виконати fn для кожного елемента, не більше limit одночасно. */
async function mapLimit(items, limit, fn) {
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      await fn(items[idx], idx);
    }
  });
  await Promise.all(workers);
}

class ProxyManager {
  constructor() {
    // In-memory cache for fast round-robin rotation
    this._activeProxies = [];
    this._index = 0;
    this._cacheExpiry = 0;
    this.CACHE_TTL = 60 * 1000; // 1 minute
    this._checkStatus = { running: false };
  }

  /** Активні проксі пулу ('all' | 'proxy' | 'vpn') — напр. щоб пустити по потоку на кожен */
  async getActiveProxies(pool = "all") {
    await this._refreshCache();
    return this._poolList(pool);
  }

  _poolList(pool) {
    // pool: 'all' — проксі й VPN разом, 'proxy' — лише проксі, 'vpn' — лише VPN-тунелі
    return pool === "vpn" ? this._activeProxies.filter((p) => p.kind === "vpn")
      : pool === "proxy" ? this._activeProxies.filter((p) => p.kind !== "vpn")
      : this._activeProxies;
  }

  /**
   * Get the next active proxy using round-robin rotation.
   * Falls back to DB if cache is stale.
   */
  async getNextProxy(pool = "all") {
    await this._refreshCache();

    const list = this._poolList(pool);

    if (!list.length) {
      logger.warn("No active proxies available", { pool });
      return null;
    }

    const proxy = list[this._index % list.length];
    this._index++;

    // Update lastUsed asynchronously (don't block). Must NOT touch status/failCount —
    // this proxy hasn't actually been used yet, so it shouldn't look "verified healthy".
    proxyRepo.touchLastUsed(proxy._id).catch(() => {});

    return proxy;
  }

  async getById(id) {
    return proxyRepo.findById(id);
  }

  /**
   * Parse a proxy string "host:port[:username:password]" and create it in DB
   */
  async addProxy({
    host,
    port,
    protocol = "http",
    username,
    password,
    tags = [],
  }) {
    const proxy = await proxyRepo.create({
      host,
      port,
      protocol,
      username,
      password,
      tags,
    });
    this._invalidateCache();
    return proxy;
  }

  /**
   * Новий VPN (WireGuard .conf або OpenVPN .ovpn — тип визначається за вмістом). Тунель підніме
   * vpn.daemon за кілька секунд; до першої успішної перевірки VPN має status=inactive і в ротацію не потрапляє.
   */
  async addVpn({ type, name, config, username, password, tags = [], note, enabled = true, extra = {} }) {
    const fields = vpnConfigFields(detectVpnType(config, type), config, { username, password });
    const port = await proxyRepo.nextFreeVpnPort();
    const proxy = await proxyRepo.create({
      kind: "vpn",
      name: name || fields.vpnEndpoint,
      host: "127.0.0.1",
      port,
      protocol: "socks5",
      ...fields,
      vpnEnabled: enabled,
      vpnStatus: enabled ? "starting" : "stopped",
      status: "inactive",
      tags,
      note,
      ...extra,
    });
    this._invalidateCache();
    return stripSecrets(proxy.toObject());
  }

  /** Змінити VPN: назву, конфіг (порожній — лишається старий), логін/пароль, увімкнути/вимкнути. */
  async updateVpn(id, { name, config, username, password, vpnEnabled, tags, note }) {
    const proxy = await proxyRepo.findById(id);
    if (!proxy || proxy.kind !== "vpn") throw Object.assign(new Error("VPN не знайдено"), { statusCode: 404 });
    const type = proxy.vpnType || "wireguard";
    const set = {};
    if (name !== undefined) set.name = name;
    if (tags !== undefined) set.tags = tags;
    if (note !== undefined) set.note = note;
    if (type === "openvpn") {
      if (username) set.vpnUsername = username;
      if (password) set.vpnPassword = password;
    }
    if (config) {
      if (detectVpnType(config, type) !== type) {
        throw badRequest(`Цей запис — ${type === "openvpn" ? "OpenVPN, потрібен .ovpn" : "WireGuard, потрібен .conf"}. Для іншого типу додайте новий VPN.`);
      }
      const fields = vpnConfigFields(type, config, { username: username || proxy.vpnUsername, password });
      Object.assign(set, fields, { vpnStatus: "starting", status: "inactive" });
    }
    if (vpnEnabled !== undefined) {
      set.vpnEnabled = !!vpnEnabled;
      set.vpnStatus = vpnEnabled ? "starting" : "stopped";
      if (!vpnEnabled) set.status = "inactive";
    }
    const updated = await proxyRepo.update(id, set);
    this._invalidateCache();
    return stripSecrets(updated && (updated.toObject ? updated.toObject() : updated));
  }

  // ── Імпорт VPN Gate ──────────────────────────────────────────────────────

  getVpnGateImportStatus() {
    return this._vpngateStatus || { running: false };
  }

  /**
   * Запустити у фоні імпорт OpenVPN-серверів VPN Gate для країни (список — vpnhub.me, .ovpn — vpngate.net).
   * Нові записи додаються вимкненими, крім перших `enable` (кожен увімкнений — процес openvpn на сервері).
   * Повторний імпорт оновлює конфіги вже доданих серверів (за хостом:портом), дублів не створює.
   */
  startVpnGateImport({ country = "ua", enable = 5, maxServers = 300 } = {}) {
    if (this._vpngateStatus?.running) throw Object.assign(new Error("Імпорт VPN Gate уже виконується"), { statusCode: 409 });
    const st = {
      running: true, country, stage: "list", page: 0, pages: 0, found: 0, done: 0,
      added: 0, updated: 0, enabled: 0, failed: 0, errors: [], startedAt: new Date(),
    };
    this._vpngateStatus = st;
    this._runVpnGateImport(st, { country, enable, maxServers })
      .catch((e) => { st.error = e.message; })
      .finally(() => {
        st.running = false;
        st.finishedAt = new Date();
        this._invalidateCache();
        logger.info("[VPN Gate] імпорт завершено", { country, found: st.found, added: st.added, updated: st.updated, failed: st.failed, error: st.error });
      });
    return st;
  }

  async _runVpnGateImport(st, { country, enable, maxServers }) {
    const servers = await vpngate.listServers(country, {
      maxServers,
      onProgress: (p) => Object.assign(st, { page: p.page, pages: p.pages, found: p.found }),
    });
    Object.assign(st, { stage: "download", found: servers.length });

    // Завантаження .ovpn — паралельно (по 4), запис у БД — послідовно (порти виділяються по черзі)
    const configs = new Array(servers.length);
    await mapLimit(servers, 4, async (s, i) => {
      try {
        configs[i] = await vpngate.downloadConfig(s);
      } catch (e) {
        st.failed++;
        if (st.errors.length < 10) st.errors.push(`${s.host}: ${e.message}`);
      }
      st.done++;
    });

    st.stage = "save";
    const existing = new Map(
      (await proxyRepo.findOpenVpnByEndpoints(servers.map((s) => `${s.host}:${s.port}`))).map((p) => [p.vpnEndpoint, p]),
    );
    let toEnable = enable;
    const cc = country.toUpperCase();
    for (let i = 0; i < servers.length; i++) {
      const s = servers[i];
      const config = configs[i];
      if (!config) continue;
      const note = `VPN Gate · ${s.country} · протоколи: ${s.protocols.join(", ").toUpperCase()} · SSL/L2TP/SSTP: ${s.username} / ${s.password}`;
      try {
        const ex = existing.get(`${s.host}:${s.port}`);
        if (ex) {
          await proxyRepo.update(ex._id, { ...vpnConfigFields("openvpn", config, s), note });
          st.updated++;
        } else {
          const on = toEnable > 0;
          await this.addVpn({
            type: "openvpn",
            name: `${cc} · ${s.host.replace(/\.opengw\.net$/, "")} (${s.proto} ${s.port})`,
            config,
            username: s.username,
            password: s.password,
            tags: ["vpngate", cc],
            note,
            enabled: on,
            extra: { vpnSource: "vpngate", country: cc },
          });
          st.added++;
          if (on) { toEnable--; st.enabled++; }
        }
      } catch (e) {
        st.failed++;
        if (st.errors.length < 10) st.errors.push(`${s.host}: ${e.message}`);
      }
    }
  }

  /**
   * Bulk import proxies from a newline-separated text
   * Supported formats:
   *   host:port
   *   protocol://host:port
   *   protocol://user:pass@host:port
   */
  async importFromText(text, defaults = {}) {
    const lines = text
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);

    const parsed = [];
    const seen = new Set();
    let skipped = 0;

    for (const line of lines) {
      const proxy = this._parseLine(line, defaults);
      if (!proxy || !proxy.host || !proxy.port) {
        skipped++;
        continue;
      }
      const key = this._proxyKey(proxy);
      if (seen.has(key)) {
        skipped++;
        continue;
      }
      seen.add(key);
      parsed.push(proxy);
    }

    if (!parsed.length) return { imported: 0, skipped };

    // Точний дедуп проти вже наявних у БД (host+port+protocol+username)
    const { items: existing } = await proxyRepo.findAll({ limit: 100000 });
    const existingKeys = new Set(existing.map((p) => this._proxyKey(p)));
    // Проксі, що вже є в БД без логіна (напр. імпортовані раніше, коли логін губився), — дописуємо їм
    // логін/пароль замість створення дубля.
    const noAuthByKey = new Map(
      existing.filter((p) => !p.username && p.kind !== "vpn").map((p) => [this._proxyKey(p), p]),
    );
    const toCreate = [];
    let updated = 0;
    for (const p of parsed) {
      if (existingKeys.has(this._proxyKey(p))) continue;
      const bare = p.username && noAuthByKey.get(this._proxyKey({ ...p, username: "" }));
      if (bare) {
        await proxyRepo.update(bare._id, { username: p.username, password: p.password });
        noAuthByKey.delete(this._proxyKey(bare));
        updated++;
        continue;
      }
      toCreate.push(p);
    }
    skipped += parsed.length - toCreate.length - updated;

    if (toCreate.length) await proxyRepo.bulkCreate(toCreate);
    if (toCreate.length || updated) this._invalidateCache();
    logger.info(`Imported ${toCreate.length} proxies, updated auth on ${updated}, skipped ${skipped} duplicates`);
    return { imported: toCreate.length, updated, skipped };
  }

  /** Ключ точного збігу проксі для дедупу: host+port+protocol+username */
  _proxyKey(p) {
    const host = String(p.host || "").trim().toLowerCase();
    const protocol = String(p.protocol || "http").trim().toLowerCase();
    const username = String(p.username || "").trim();
    return `${host}:${p.port}:${protocol}:${username}`;
  }

  _parseLine(line, defaults = {}) {
    return parseProxyLine(line, defaults);
  }

  /** Стан поточної/останньої масової перевірки (для UI і щоб не запускати дві одночасно). */
  getCheckStatus() {
    return { ...this._checkStatus };
  }

  async _saveCheckResult(proxy, result) {
    if (result.ok) {
      await proxyRepo.recordCheckSuccess(proxy._id, {
        responseTime: result.responseTime,
        country: result.country,
        exitIp: result.ip,
        transparent: result.transparent,
        protocol: result.protocol,
      });
    } else {
      await proxyRepo.recordCheckFailure(proxy._id, result.error);
    }
  }

  /**
   * Перевірити всі проксі (включно з inactive/banned — вони можуть ожити) і оновити статуси.
   * @param {string} trigger - 'manual' | 'schedule'
   * Повторний виклик під час перевірки не запускає другу — повертає поточний стан.
   */
  async checkAll(trigger = "manual") {
    if (this._checkStatus.running) return { alreadyRunning: true, ...this.getCheckStatus() };

    this._checkStatus = { running: true, trigger, startedAt: new Date(), finishedAt: null, total: 0, done: 0, ok: 0, bad: 0, transparent: 0, error: null };
    const st = this._checkStatus;

    try {
      // Якщо сервіс перевірки недоступний напряму — не перевіряємо, інакше всі проксі
      // отримали б failCount++ через чужий збій і після кількох запусків — ban.
      let serverIp;
      try {
        serverIp = await precheck();
      } catch (err) {
        throw new Error(`Сервіс перевірки недоступний, перевірку скасовано: ${err.message}`);
      }

      const { items: all } = await proxyRepo.findAll({ limit: 100000 });
      // Вимкнені VPN не перевіряємо — тунель зупинено, інакше накопичували б помилки до бану
      const proxies = all.filter((p) => !(p.kind === "vpn" && p.vpnEnabled === false));
      st.total = proxies.length;
      logger.info(`Checking ${proxies.length} proxies...`, { trigger });

      await validateBatch(
        proxies,
        async (proxy, result) => {
          st.done++;
          if (result.ok) st.ok++;
          else st.bad++;
          if (result.transparent) st.transparent++;
          await this._saveCheckResult(proxy, result);
        },
        { serverIp },
      );

      logger.info("Proxy check complete", { trigger, ok: st.ok, bad: st.bad, transparent: st.transparent, total: st.total, durationMs: Date.now() - st.startedAt });
      return { ok: st.ok, bad: st.bad, transparent: st.transparent, total: st.total };
    } catch (err) {
      st.error = err.message;
      logger.error("Proxy check failed", { trigger, error: err.message });
      throw err;
    } finally {
      st.running = false;
      st.finishedAt = new Date();
      this._invalidateCache();
    }
  }

  /**
   * Test a single proxy by ID and return detailed results
   */
  async checkById(id) {
    const proxy = await proxyRepo.findById(id);
    if (!proxy) throw new Error("Proxy not found");

    const serverIp = await precheck().catch(() => null);
    const result = await validateProxy(proxy, { serverIp });
    await this._saveCheckResult(proxy, result);
    this._invalidateCache();
    const updatedProxy = await proxyRepo.findById(id);
    return { proxy: updatedProxy, ...result };
  }

  /**
   * Перевірити проксі/VPN на конкретному сайті (напр. https://zapchasty.com.ua/).
   * Результат зберігається в lastSiteCheck; статус проксі не змінює.
   */
  async checkSiteById(id, rawUrl) {
    const url = normalizeSiteUrl(rawUrl);
    const proxy = await proxyRepo.findById(id);
    if (!proxy) throw Object.assign(new Error("Проксі не знайдено"), { statusCode: 404 });
    if (proxy.kind === "vpn" && proxy.vpnEnabled === false) {
      throw Object.assign(new Error("VPN вимкнено — увімкніть його, щоб перевірити"), { statusCode: 409 });
    }
    const result = await checkSite(proxy, url);
    const { via } = result;
    await proxyRepo.update(id, { lastSiteCheck: toSiteCheck(url, via) });
    return result;
  }

  /**
   * Перевірити всі проксі/VPN на одному сайті (у фоні; прогрес — у getCheckStatus з mode: "site").
   * Спільний з checkAll стан не дає запустити дві масові перевірки одночасно.
   * Статус і лічильник помилок проксі не змінює — лише lastSiteCheck.
   */
  startSiteCheckAll(rawUrl) {
    const url = normalizeSiteUrl(rawUrl);
    if (this._checkStatus.running) {
      const st = this._checkStatus;
      throw Object.assign(new Error(`Перевірка вже виконується: ${st.done}/${st.total}`), { statusCode: 409 });
    }
    this._checkStatus = {
      running: true, mode: "site", url, trigger: "manual", startedAt: new Date(), finishedAt: null,
      total: 0, done: 0, ok: 0, blocked: 0, bad: 0, direct: null, error: null,
    };
    const st = this._checkStatus;

    const run = async () => {
      try {
        const { items: all } = await proxyRepo.findAll({ limit: 100000 });
        const proxies = all.filter((p) => !(p.kind === "vpn" && p.vpnEnabled === false));
        st.total = proxies.length;
        logger.info(`Site check: ${proxies.length} proxies on ${url}`);
        // Прямий запит з сервера — один раз, для порівняння (чи сайт узагалі відкривається)
        const directP = fetchSiteOnce(url, null).then((d) => {
          st.direct = { ok: d.ok, status: d.status, responseTime: d.responseTime, blocked: d.blocked, error: d.error };
        });
        await checkSiteBatch(proxies, url, async (proxy, r) => {
          st.done++;
          if (r.ok) st.ok++;
          else if (r.blocked) st.blocked++;
          else st.bad++;
          await proxyRepo.update(proxy._id, { lastSiteCheck: toSiteCheck(url, r) });
        });
        await directP;
        logger.info("Site check complete", { url, ok: st.ok, blocked: st.blocked, bad: st.bad, total: st.total });
      } catch (err) {
        st.error = err.message;
        logger.error("Site check failed", { url, error: err.message });
      } finally {
        st.running = false;
        st.finishedAt = new Date();
      }
    };
    run();
    return { url };
  }

  async recordFailure(id) {
    await proxyRepo.recordFailure(id);
    this._invalidateCache(); // invalidate cache so bad proxy is not returned
  }

  /**
   * Delete a single proxy by ID
   */
  async removeProxy(id) {
    const result = await proxyRepo.delete(id);
    if (!result) throw new Error("Proxy not found");
    this._invalidateCache();
    logger.info(`Proxy ${id} deleted`);
    return result;
  }

  /**
   * Delete multiple proxies by IDs
   */
  async removeMultiple(ids) {
    if (!Array.isArray(ids) || ids.length === 0) {
      throw new Error("IDs must be a non-empty array");
    }

    const deleted = [];
    for (const id of ids) {
      try {
        await proxyRepo.delete(id);
        deleted.push(id);
      } catch (err) {
        logger.warn(`Failed to delete proxy ${id}:`, err.message);
      }
    }

    this._invalidateCache();
    logger.info(`Deleted ${deleted.length} proxies`);
    return { deleted: deleted.length, total: ids.length };
  }

  async resetErrors() {
    const result = await proxyRepo.resetErrors();
    this._invalidateCache();
    logger.info("Proxy errors reset", result);
    return result;
  }

  async deleteDead() {
    if (this._checkStatus.running) throw Object.assign(new Error("Дочекайтесь завершення перевірки"), { statusCode: 409 });
    const result = await proxyRepo.deleteDead();
    this._invalidateCache();
    logger.info("Dead proxies deleted", result);
    return result;
  }

  async getStats() {
    const { items } = await proxyRepo.findAll({ limit: 10000 });
    const byStatus = items.reduce((acc, p) => {
      acc[p.status] = (acc[p.status] || 0) + 1;
      return acc;
    }, {});
    const avgResponse =
      items
        .filter((p) => p.responseTime)
        .reduce((sum, p) => sum + p.responseTime, 0) /
      (items.filter((p) => p.responseTime).length || 1);

    return {
      total: items.length,
      byStatus,
      avgResponseTime: Math.round(avgResponse),
    };
  }

  _invalidateCache() {
    this._cacheExpiry = 0;
  }

  async _refreshCache() {
    if (Date.now() < this._cacheExpiry) return;
    const { items } = await proxyRepo.findAll({ status: "active" });
    // Filter out proxies with too many failures and transparent ones (вони розкривають IP сервера —
    // від блокувань не захищають)
    this._activeProxies = items.filter((proxy) => (proxy.failCount || 0) < 3 && !proxy.transparent);
    this._index = 0;
    this._cacheExpiry = Date.now() + this.CACHE_TTL;
  }
}

module.exports = new ProxyManager();
module.exports.parseProxyLine = parseProxyLine;
