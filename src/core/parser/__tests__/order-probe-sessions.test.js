// Окрема сесія на кожен проксі + блок (403) не вважається «замовлення не існує».
jest.mock("../engines/static.engine", () => ({ fetchPage: jest.fn() }));
jest.mock("../engines/dynamic.engine", () => ({}));
jest.mock("../../proxy/proxy.manager", () => ({}));
jest.mock("../../../db/repositories/result.repository", () => ({}));
jest.mock("../../../db/repositories/task.repository", () => ({}));
jest.mock("../../../db/models/run.model", () => ({}));

const cheerio = require("cheerio");
const staticEngine = require("../engines/static.engine");
const parserService = require("../parser.service");

const P = (n) => ({ _id: `p${n}`, host: `10.0.0.${n}`, port: 8000 });
const page = (status, body) => ({ $: cheerio.load(body), rawBody: body, status, setCookie: [] });

const task = {
  _id: "t1",
  options: {
    preRequest: { enabled: true, url: "https://s/tracking", vars: [{ name: "csrf", selector: "#c", attr: "data-csrf" }] },
  },
  selectors: { fields: [] },
};
const cfg = { url: "https://s/upd", method: "POST", body: { format: "json", data: { t: "{{pre.csrf}}", id: "{{orderId}}" } }, dateRegex: "(\\d{2}\\.\\d{2}\\.\\d{4})", pauseMin: 0 };

const makeProbe = (proxies, probeState) => {
  let i = 0;
  return parserService._buildOrderProbe(task, cfg, {
    runId: "r", probeState, delay: 0, emit: () => {},
    nextProxy: async () => proxies[i++ % proxies.length],
    sessionProxy: proxies[0], baseCookies: null,
  });
};

beforeEach(() => staticEngine.fetchPage.mockReset());

test("кожен проксі отримує свою сесію, стартова — для першого", async () => {
  const tokens = [];
  staticEngine.fetchPage.mockImplementation(async (url, o) => {
    if (url.endsWith("/tracking")) return { ...page(200, `<i id="c" data-csrf="tok-${o.proxy._id}"></i>`), setCookie: [`s=${o.proxy._id}`] };
    tokens.push([o.proxy._id, o.body.data.t, o.cookies]);
    return page(200, "Дата 09.12.2026");
  });
  const probe = makeProbe([P(1), P(2), P(1)], { preVars: { csrf: "start" }, cookies: "s=start" });
  for (const id of [1, 2, 3]) expect((await probe(id)).found).toBe(true);
  expect(tokens).toEqual([
    ["p1", "start", "s=start"],
    ["p2", "tok-p2", "s=p2"],
    ["p1", "start", "s=start"],
  ]);
});

test("403 на одному проксі — повтор через інший, замовлення знайдено", async () => {
  staticEngine.fetchPage.mockImplementation(async (url, o) => {
    if (url.endsWith("/tracking")) return page(200, `<i id="c" data-csrf="x"></i>`);
    return o.proxy._id === "p1" ? page(403, "<title>Just a moment...</title>") : page(200, "Дата 09.12.2026");
  });
  const probe = makeProbe([P(1), P(2)], { preVars: { csrf: "s" }, cookies: "" });
  expect(await probe(5)).toMatchObject({ found: true });
});

test("403 на всіх проксі — помилка, а не «не знайдено»", async () => {
  staticEngine.fetchPage.mockImplementation(async (url) =>
    url.endsWith("/tracking") ? page(403, "<title>Just a moment...</title>") : page(403, "<title>Just a moment...</title>"));
  cfg.blockRetries = 2;
  const probe = makeProbe([P(1), P(2)], { preVars: { csrf: "s" }, cookies: "" });
  await expect(probe(5)).rejects.toThrow(/Cloudflare/);
  delete cfg.blockRetries;
}, 15000);
