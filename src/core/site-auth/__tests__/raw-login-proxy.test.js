// POST /raw-login через проксі: справжні локальні сайт і HTTP-проксі, підмінено лише proxyManager.
jest.mock('../../proxy/proxy.manager', () => ({
  getById: jest.fn(),
  getNextProxy: jest.fn(),
  getActiveProxies: jest.fn(),
  recordFailure: jest.fn(async () => {}),
}));

const http = require('http');
const proxyManager = require('../../proxy/proxy.manager');
const { rawLogin } = require('../../../api/controllers/raw-login.controller');
const { validateRawLogin } = require('../../../api/validators/task.validator');

const ID = (n) => String(n).repeat(24);
const servers = [];
let siteUrl;
let siteHits; // [{ via, method, path }]

const listen = (handler) => new Promise((resolve) => {
  const s = http.createServer(handler);
  servers.push(s);
  s.listen(0, '127.0.0.1', () => resolve(s.address().port));
});

/** Проксі, що позначає запити заголовком x-via; status — відповідати ним замість пересилання. */
const startProxy = async (n, status) => {
  const port = await listen((req, res) => {
    if (status) { res.writeHead(status); return res.end(); }
    const up = http.request(req.url, { method: req.method, headers: { ...req.headers, 'x-via': String(n) } }, (r) => {
      res.writeHead(r.statusCode, r.headers);
      r.pipe(res);
    });
    req.pipe(up);
  });
  return { _id: ID(n), host: '127.0.0.1', port, protocol: 'http', status: 'active' };
};

const usePool = (list) => {
  let i = 0;
  proxyManager.getActiveProxies.mockResolvedValue(list);
  proxyManager.getNextProxy.mockImplementation(async () => (list.length ? list[i++ % list.length] : null));
  proxyManager.getById.mockImplementation(async (id) => list.find((p) => p._id === id) || null);
};

const call = async (proxy, password = 'ok') => {
  const req = { body: {
    url: `${siteUrl}/login`, method: 'POST', successPattern: 'Вихід',
    requestFields: [{ name: 'password', value: password }, { name: 'csrf', value: '' }], proxy,
  } };
  const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
  let passed = false;
  validateRawLogin(req, res, () => { passed = true; });
  if (passed) await rawLogin(req, res);
  return res;
};

beforeAll(async () => {
  const port = await listen((req, res) => {
    const via = req.headers['x-via'] || null;
    siteHits.push({ via, method: req.method, path: req.url });
    if (via === '3') { res.writeHead(403); return res.end(); }
    if (req.url === '/account') return res.end(/auth=1/.test(req.headers.cookie) ? 'Вихід' : 'Гість');
    if (req.method === 'GET') {
      res.setHeader('Set-Cookie', `sid=${via}; Path=/`);
      return res.end('<input type="hidden" name="csrf" value="tok">');
    }
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (body !== 'password=ok&csrf=tok') return res.end('Невірний пароль');
      res.writeHead(302, { Location: '/account', 'Set-Cookie': 'auth=1' });
      res.end();
    });
  });
  siteUrl = `http://127.0.0.1:${port}`;
});
beforeEach(() => { siteHits = []; jest.clearAllMocks(); });
afterAll(() => servers.forEach((s) => { s.closeAllConnections(); s.close(); }));

const dead = (n) => ({ _id: ID(n), host: '127.0.0.1', port: 1, protocol: 'http', status: 'active' });

test('без proxy — напряму, як раніше', async () => {
  const res = await call(undefined);
  expect(res.body).toEqual({ success: true, cookies: 'sid=null; auth=1', httpCode: 302 });
  expect(proxyManager.getNextProxy).not.toHaveBeenCalled();
});

test('усі запити входу йдуть через один проксі, proxyId у відповіді', async () => {
  usePool([await startProxy(1), await startProxy(2)]);
  const res = await call({ enabled: true });
  expect(res.body).toMatchObject({ success: true, proxyId: ID(1), cookies: 'sid=1; auth=1' });
  expect(siteHits.map((h) => h.via)).toEqual(['1', '1', '1']);
});

test('proxyId пробується першим', async () => {
  usePool([await startProxy(1), await startProxy(2)]);
  const res = await call({ enabled: true, rotate: false, proxyId: ID(2) });
  expect(res.body.proxyId).toBe(ID(2));
});

test('неактивний proxyId — береться інший із пулу', async () => {
  usePool([await startProxy(1)]);
  proxyManager.getById.mockResolvedValue({ ...dead(5), status: 'banned' });
  const res = await call({ enabled: true, proxyId: ID(5) });
  expect(res.body.proxyId).toBe(ID(1));
});

test('403 і мертвий проксі — наступний; збій записано лише мертвому', async () => {
  usePool([await startProxy(3), dead(4), await startProxy(1)]);
  const res = await call({ enabled: true });
  expect(res.body).toMatchObject({ success: true, proxyId: ID(1), cookies: 'sid=1; auth=1' });
  expect(proxyManager.recordFailure.mock.calls).toEqual([[ID(4)]]);
});

test('ротація повторила той самий проксі — береться невипробуваний', async () => {
  const [blocked, good] = [await startProxy(3), await startProxy(1)];
  usePool([blocked, good]);
  proxyManager.getNextProxy.mockResolvedValue(blocked);
  expect((await call({ enabled: true })).body.proxyId).toBe(ID(1));
});

test('не більше 3 спроб, без прямого запиту; якщо сайт не відповів — проксі не караються', async () => {
  usePool([dead(4), dead(5), await startProxy(6, 502), await startProxy(1)]);
  const res = await call({ enabled: true });
  expect(res.statusCode).toBe(502);
  expect(res.body.success).toBe(false);
  expect(siteHits).toEqual([]);
  expect(proxyManager.recordFailure).not.toHaveBeenCalled();
});

test('немає активних проксі — 503 і жодного запиту до сайту', async () => {
  usePool([]);
  const res = await call({ enabled: true });
  expect(res.statusCode).toBe(503);
  expect(siteHits).toEqual([]);
});

test('невірний пароль не повторюється через інші проксі', async () => {
  usePool([await startProxy(1), await startProxy(2)]);
  const res = await call({ enabled: true }, 'bad');
  expect(res.body.success).toBe(false);
  expect(siteHits.filter((h) => h.method === 'POST')).toHaveLength(1);
});

test('некоректний proxyId — 400', async () => {
  expect((await call({ enabled: true, proxyId: 'abc' })).statusCode).toBe(400);
});
