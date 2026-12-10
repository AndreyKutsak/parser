const { scanSequential, scanParallel, scanList } = require("../order-scan");

// Існують номери 101..105 і 107 (106 — пропуск), далі нічого
const existing = new Set([101, 102, 103, 104, 105, 107]);
const probeOf = (set) => async (id) => (set.has(id) ? { found: true, date: "08.12.2026", details: { id } } : { found: false });

describe("scanSequential", () => {
  test("йде з наступного після startAfter, обходить одиночний пропуск, зупиняється після maxMisses поспіль", async () => {
    const saved = [];
    const r = await scanSequential({ probe: probeOf(existing), startAfter: 102, maxMisses: 3, onOrder: async (id) => saved.push(id) });
    expect(saved).toEqual([103, 104, 105, 107]);
    expect(r).toMatchObject({ lastSavedId: 107, saved: 4, stopReason: "end" });
    expect(r.probes).toBe(8); // 103..110: 106 — пропуск, 108..110 — три поспіль
  });

  test("нових замовлень немає — позиція не змінюється", async () => {
    const r = await scanSequential({ probe: probeOf(existing), startAfter: 107, maxMisses: 2, onOrder: async () => {} });
    expect(r).toMatchObject({ lastSavedId: 107, saved: 0, stopReason: "end", probes: 2 });
  });

  test("помилка запиту — зупинка, позиція на останньому збереженому", async () => {
    const probe = async (id) => {
      if (id === 104) throw new Error("HTTP 503");
      return { found: true, date: "08.12.2026" };
    };
    const saved = [];
    const r = await scanSequential({ probe, startAfter: 101, onOrder: async (id) => saved.push(id) });
    expect(saved).toEqual([102, 103]);
    expect(r).toMatchObject({ lastSavedId: 103, stopReason: "error", error: "Номер 104: HTTP 503" });
  });

  test("ліміт запитів і скасування", async () => {
    const all = { has: () => true };
    const r1 = await scanSequential({ probe: probeOf(all), startAfter: 0, maxProbes: 5, onOrder: async () => {} });
    expect(r1).toMatchObject({ lastSavedId: 5, stopReason: "probe-limit" });
    let n = 0;
    const r2 = await scanSequential({ probe: probeOf(all), startAfter: 0, isCancelled: () => n++ >= 2, onOrder: async () => {} });
    expect(r2).toMatchObject({ lastSavedId: 2, stopReason: "cancelled" });
  });

  test("без стартового номера — помилка", async () => {
    await expect(scanSequential({ probe: async () => ({}), startAfter: NaN, onOrder: async () => {} })).rejects.toThrow(/номер/);
  });
});

// Потік із випадковою затримкою — відповіді приходять не по порядку номерів
const laneOf = (set, asked, lane) => async (id) => {
  asked.push({ id, lane });
  await new Promise((r) => setTimeout(r, (id * 7 + lane * 3) % 11));
  return set.has(id) ? { found: true, date: "08.12.2026" } : { found: false };
};

describe("scanParallel", () => {
  test("кожен номер перевіряє лише один потік, зберігає по порядку, зупиняється після maxMisses", async () => {
    const asked = [];
    const saved = [];
    const r = await scanParallel({
      probes: [0, 1, 2].map((l) => laneOf(existing, asked, l)),
      startAfter: 102, maxMisses: 3,
      onOrder: async (id) => saved.push(id),
    });
    expect(saved).toEqual([103, 104, 105, 107]);
    expect(r).toMatchObject({ lastSavedId: 107, saved: 4, stopReason: "end", lanes: 3 });
    const ids = asked.map((a) => a.id);
    expect(new Set(ids).size).toBe(ids.length); // без повторів між потоками
    expect(new Set(asked.map((a) => a.lane)).size).toBe(3); // працювали всі потоки
    for (let id = 103; id <= 110; id++) expect(ids).toContain(id);
  });

  test("потік упав — його номер добирає інший, без пропусків", async () => {
    const all = { has: (id) => id <= 120 };
    const saved = [];
    let failed = false;
    const bad = async (id) => {
      if (!failed) { failed = true; throw new Error("HTTP 403"); }
      return { found: true };
    };
    const r = await scanParallel({
      probes: [bad, laneOf(all, [], 1)],
      startAfter: 100, maxMisses: 2,
      onOrder: async (id) => saved.push(id),
    });
    expect(saved).toEqual(Array.from({ length: 20 }, (_, i) => 101 + i));
    expect(r).toMatchObject({ lastSavedId: 120, stopReason: "end" });
  });

  test("впали всі потоки — помилка, позиція перед першим неперевіреним номером", async () => {
    const probe = (failOn) => async (id) => {
      if (id >= failOn) throw new Error("HTTP 403");
      await new Promise((r) => setTimeout(r, 2));
      return { found: true };
    };
    const saved = [];
    const r = await scanParallel({
      probes: [probe(105), probe(105)],
      startAfter: 100,
      onOrder: async (id) => saved.push(id),
    });
    expect(saved).toEqual([101, 102, 103, 104]);
    expect(r).toMatchObject({ lastSavedId: 104, stopReason: "error" });
    expect(r.error).toMatch(/HTTP 403/);
  });

  test("скасування: уже отримане суцільним рядом зберігається", async () => {
    const all = { has: () => true };
    let n = 0;
    const saved = [];
    const r = await scanParallel({
      probes: [0, 1].map((l) => laneOf(all, [], l)),
      startAfter: 0, isCancelled: () => n++ >= 6,
      onOrder: async (id) => saved.push(id),
    });
    expect(r.stopReason).toBe("cancelled");
    expect(saved).toEqual(Array.from({ length: saved.length }, (_, i) => i + 1)); // суцільний ряд
    expect(r.lastSavedId).toBe(saved.length);
  });
});

describe("scanList", () => {
  test("кожен номер списку — один раз, різними потоками", async () => {
    const asked = [];
    const ids = Array.from({ length: 30 }, (_, i) => 500 + i);
    const r = await scanList({ probes: [0, 1, 2].map((l) => laneOf(new Set(ids.filter((id) => id % 3)), asked, l)), ids });
    expect(r.stopReason).toBe("done");
    expect([...r.results.keys()].sort()).toEqual(ids);
    expect(asked.map((a) => a.id).sort()).toEqual(ids);
    expect(new Set(asked.map((a) => a.lane)).size).toBe(3);
  });

  test("потік упав — номер добирає інший; впали всі — помилка з частковим результатом", async () => {
    let failed = false;
    const bad = async () => { if (!failed) { failed = true; throw new Error("HTTP 403"); } return { found: true }; };
    const ok = await scanList({ probes: [bad, laneOf({ has: () => true }, [], 1)], ids: [1, 2, 3, 4, 5] });
    expect(ok.stopReason).toBe("done");
    expect(ok.results.size).toBe(5);

    const dies = (n) => { let k = 0; return async () => { if (++k > n) throw new Error("HTTP 403"); return { found: true }; }; };
    const err = await scanList({ probes: [dies(1), dies(1)], ids: [1, 2, 3, 4, 5] });
    expect(err.stopReason).toBe("error");
    expect(err.results.size).toBe(2);
    expect(err.error).toMatch(/HTTP 403/);
  });
});
