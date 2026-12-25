const { rawLogin, rawLoginViaProxy } = require('../../core/site-auth/raw-login');
const proxyManager = require('../../core/proxy/proxy.manager');
const logger = require('../../utils/logger');

/**
 * Черговий проксі, якого ще не пробували: закріплений (якщо активний), далі — ротація пулу.
 */
const createProxyPicker = ({ proxyId, pool = 'all' }) => async (triedIds) => {
  if (proxyId && !triedIds.has(String(proxyId))) {
    const pinned = await proxyManager.getById(proxyId);
    if (pinned?.status === 'active') return pinned;
    logger.warn('Raw login: вказаний проксі не знайдено або неактивний — беру з пулу', { proxyId });
  }
  const next = await proxyManager.getNextProxy(pool);
  if (!next || !triedIds.has(String(next._id))) return next;
  // Ротація повернула вже випробуваний (оновився кеш або паралельний запит зсунув чергу)
  const active = await proxyManager.getActiveProxies(pool);
  return active.find((p) => !triedIds.has(String(p._id))) || null;
};

/**
 * POST /api/tasks/raw-login — пряма HTTP-авторизація на сайті конкурента, виконана цим
 * сервером (тим самим клієнтом/IP, що потім скрейпить сторінки товарів). Захищено тим самим
 * статичним токеном, що і /api/tasks/preview — призначено для зовнішніх cron-скриптів.
 *
 * proxy (необовʼязково, формат як у /preview): { enabled, rotate, pool, proxyId }. Якщо enabled —
 * вхід іде лише через проксі; proxyId пробується першим, далі — інші з пулу (до 3 спроб). У відповіді
 * proxyId того проксі, через який вдався вхід: сторінки товарів треба брати через нього ж.
 */
exports.rawLogin = async (req, res) => {
  const { url, method, requestFields, successPattern, proxy: proxyCfg } = req.body || {};

  if (!url || !Array.isArray(requestFields) || requestFields.length === 0) {
    return res.status(400).json({ success: false, message: 'Поля url і requestFields (непорожній масив) обовʼязкові' });
  }

  try {
    const result = proxyCfg?.enabled
      ? await rawLoginViaProxy(url, method, requestFields, successPattern || '', {
          pickProxy: createProxyPicker(proxyCfg),
          onProxyFailure: (proxy) => proxyManager.recordFailure(proxy._id),
        })
      : await rawLogin(url, method, requestFields, successPattern || '');
    res.json(result);
  } catch (err) {
    logger.warn('Raw login: помилка', { url, error: err.message });
    res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};
