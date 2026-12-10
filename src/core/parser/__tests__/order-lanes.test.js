// Обхід замовлень підряд через кілька проксі: потік на кожен проксі, номери не повторюються.
jest.mock("../engines/static.engine", () => ({ fetchPage: jest.fn() }));
jest.mock("../engines/dynamic.engine", () => ({}));
jest.mock("../../proxy/proxy.manager", () => ({
  getActiveProxies: jest.fn(),
  getNextProxy: jest.fn(),
  recordFailure: jest.fn(async () => {}),
}));
jest.mock("../../../db/repositories/result.repository", () => ({
  insertMany: jest.fn(async () => {}),
  findAll: jest.fn(async () => ({ items: [] })),
}));
jest.mock("../../../db/repositories/task.repository", () => ({
  update: jest.fn(async () => {}),
  updateStatus: jest.fn(async () => {}),
  findById: jest.fn(async () => null),
}));
jest.mock("../../../db/models/run.model", () => ({
  create: jest.fn(async () => {}),
  updateOne: jest.fn(async () => {}),
  findOneAndUpdate: jest.fn(async () => {}),
}));

const cheerio = require("cheerio");
const staticEngine = require("../engines/static.engine");
const proxyManager = require("../../proxy/proxy.manager");
const taskRepo = require("../../../db/repositories/task.repository");
const resultRepo = require("../../../db/repositories/result.repository");
const parserService = require("../parser.service");

const P = (n) => ({ _id: `p${n}`, host: `10.0.0.${n}`, port: 8000 });
const page = (status, body) => ({ $: cheerio.load(body), rawBody: body, status, setCookie: [] });

const makeTask = (orderCount, parallel = { enabled: true }) => ({
  _id: "t-lanes",
  name: "lanes",
  engine: "static",
  requests: [],
  selectors: { fields: {} },
  proxy: { enabled: true, rotate: true, pool: "proxy", parallel },
  options: {
    delay: 0,
    orderCount: {
      enabled: true, url: "https://s/upd", method: "POST", mode: "sequential",
      body: { format: "json", data: { id: "{{orderId}}" } },
      dateRegex: "(\\d{2}\\.\\d{2}\\.\\d{4})", notFoundPattern: "не знайдено",
      nudgeSpan: 3, maxProbes: 100, pauseMin: 0, itemFields: [],
      ...orderCount,
    },
  },
});

beforeEach(() => {
  jest.clearAllMocks();
  const proxies = [P(1), P(2), P(3)];
  let i = 0;
  proxyManager.getActiveProxies.mockResolvedValue(proxies);
  proxyManager.getNextProxy.mockImplementation(async () => proxies[i++ % proxies.length]);
});

const lastOrderIds = () =>
  taskRepo.update.mock.calls
    .map(([, set]) => set["options.orderCount.lastOrderId"])
    .filter(Boolean)
    .map(Number);

test("три проксі — три потоки, кожен номер один раз, lastOrderId по порядку", async () => {
  const asked = [];
  staticEngine.fetchPage.mockImplementation(async (url, o) => {
    const id = Number(o.body.data.id);
    asked.push({ id, proxy: o.proxy._id });
    await new Promise((r) => setTimeout(r, (id * 5) % 7));
    return id <= 112 ? page(200, "Замовлення від 09.12.2026") : page(200, "Замовлення не знайдено");
  });

  const res = await parserService.run(makeTask({ lastOrderId: "100" }));
  expect(res.skipped).toBeFalsy();

  const ids = asked.map((a) => a.id);
  expect(new Set(ids).size).toBe(ids.length); // жоден номер не перевірено двічі
  for (let id = 101; id <= 115; id++) expect(ids).toContain(id);
  expect(new Set(asked.map((a) => a.proxy))).toEqual(new Set(["p1", "p2", "p3"]));

  expect(lastOrderIds()).toEqual(Array.from({ length: 12 }, (_, k) => 101 + k)); // 101..112 по черзі
  expect(resultRepo.insertMany).toHaveBeenCalledTimes(12);
});

test("паралельність вимкнена — одним потоком, як раніше", async () => {
  staticEngine.fetchPage.mockImplementation(async (url, o) =>
    Number(o.body.data.id) <= 102 ? page(200, "від 09.12.2026") : page(200, "не знайдено"));
  await parserService.run(makeTask({ lastOrderId: "100" }, { enabled: false }));
  expect(proxyManager.getActiveProxies).not.toHaveBeenCalled();
  expect(lastOrderIds()).toEqual([101, 102]);
});

test("вибрані проксі й межа потоків", async () => {
  const used = new Set();
  staticEngine.fetchPage.mockImplementation(async (url, o) => {
    used.add(o.proxy._id);
    return Number(o.body.data.id) <= 106 ? page(200, "від 09.12.2026") : page(200, "не знайдено");
  });
  await parserService.run(makeTask({ lastOrderId: "100" }, { enabled: true, proxyIds: ["p2", "p3"], maxLanes: 5 }));
  expect(used).toEqual(new Set(["p2", "p3"]));
  expect(lastOrderIds()).toEqual([101, 102, 103, 104, 105, 106]);
});

test("стан потоків іде в монітор (lanes:state)", async () => {
  const parseEvents = require("../../../utils/parse-events");
  const events = [];
  const on = (e) => e.type === "lanes:state" && events.push(e);
  parseEvents.on("t-lanes", on);
  staticEngine.fetchPage.mockImplementation(async (url, o) =>
    Number(o.body.data.id) <= 103 ? page(200, "від 09.12.2026") : page(200, "не знайдено"));
  await parserService.run(makeTask({ lastOrderId: "100" }));
  parseEvents.off("t-lanes", on);
  const last = events[events.length - 1];
  expect(last.lanes.map((l) => l.proxy)).toEqual(["10.0.0.1:8000", "10.0.0.2:8000", "10.0.0.3:8000"]);
  expect(last.lanes.every((l) => l.state === "done")).toBe(true);
  expect(last.lanes.reduce((s, l) => s + l.found, 0)).toBe(3);
  expect(last.accepted).toBe(103);
});

test("підрахунок за день: деталі доби по потоках, кожен номер один раз", async () => {
  // Замовлення 200..240 — всі від 09.12.2026; далі нічого
  const asked = [];
  staticEngine.fetchPage.mockImplementation(async (url, o) => {
    const id = Number(o.body.data.id);
    asked.push({ id, proxy: o.proxy._id });
    if (id < 200 || id > 240) return page(200, "не знайдено");
    return page(200, "від 09.12.2026");
  });
  const task = makeTask({ mode: "range", anchorId: "220", minId: "150", dates: ["09.12.2026"], collectDetails: true, maxProbes: 400 });
  await parserService.run(task);
  const saved = resultRepo.insertMany.mock.calls.flatMap(([docs]) => docs.map((d) => d.data["Номер"]));
  expect(saved).toEqual(Array.from({ length: 41 }, (_, k) => 200 + k));
  // Фаза деталей: номери, не перевірені під час пошуку меж, — по одному разу, різними проксі
  const counts = new Map();
  for (const a of asked) counts.set(a.id, (counts.get(a.id) || 0) + 1);
  for (let id = 200; id <= 240; id++) expect(counts.get(id)).toBeGreaterThanOrEqual(1);
  const detailIds = asked.slice(-20).map((a) => a.id);
  expect(new Set(detailIds).size).toBe(detailIds.length);
});
