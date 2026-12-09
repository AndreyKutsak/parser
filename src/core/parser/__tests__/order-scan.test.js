const { scanSequential } = require("../order-scan");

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
