'use strict';

const {
  countOrdersPerDay, dmyToKey, keyToDmy, nextDayKey, resolveDateSpec,
} = require('../order-counter.service');

// Підставний «сайт»: номери 1000.. з датами по днях. probe(id) → {found, date}.
// gaps — скасовані (не знайдено) номери всередині діапазону.
const makeSite = (byId, { gaps = new Set() } = {}) => {
  const calls = { n: 0, ids: [] };
  const probe = async (id) => {
    calls.n++; calls.ids.push(id);
    if (gaps.has(id) || !byId.has(id)) return { found: false, date: null };
    return { found: true, date: byId.get(id) };
  };
  return { probe, calls };
};

// Будуємо діапазон: від startId, по `perDay` замовлень на кожну дату зі списку
const buildRange = (startId, days) => {
  const byId = new Map();
  let id = startId;
  const bounds = {};
  for (const [date, perDay] of days) {
    bounds[date] = { first: id, last: id + perDay - 1, count: perDay };
    for (let k = 0; k < perDay; k++) byId.set(id++, date);
  }
  return { byId, bounds, maxId: id - 1 };
};

describe('утиліти дат', () => {
  test('dmyToKey приймає dd.mm.yyyy та ISO', () => {
    expect(dmyToKey('29.11.2026')).toBe(20261129);
    expect(dmyToKey('2026-03-28')).toBe(20260328);
    expect(dmyToKey('2026-03-28T10:00:00Z')).toBe(20260328);
    expect(dmyToKey('сміття')).toBeNull();
  });
  test('nextDayKey переходить межі місяця і року', () => {
    expect(nextDayKey(20261130)).toBe(20261201);
    expect(nextDayKey(20261231)).toBe(20270101);
    expect(keyToDmy(20270101)).toBe('01.01.2027');
  });
  test('resolveDateSpec: today/yesterday у заданій «зараз»', () => {
    const now = new Date(2026, 10, 29); // 29.11.2026
    expect(resolveDateSpec('today', now)).toBe(20261129);
    expect(resolveDateSpec('вчора', now)).toBe(20261128);
    expect(resolveDateSpec('01.01.2026', now)).toBe(20260101);
  });
});

describe('countOrdersPerDay', () => {
  test('рахує середній день (між іншими) — точні межі й кількість', async () => {
    const { byId, bounds } = buildRange(610000, [
      ['27.11.2026', 100],
      ['28.11.2026', 250],
      ['29.11.2026', 180],
    ]);
    const site = makeSite(byId);
    const res = await countOrdersPerDay({
      probe: site.probe, dates: [dmyToKey('28.11.2026')], anchorId: bounds['29.11.2026'].last, minId: 600000,
    });
    expect(res.records).toEqual([{
      date: '28.11.2026', count: 250,
      firstOrderId: bounds['28.11.2026'].first, lastOrderId: bounds['28.11.2026'].last,
    }]);
    expect(res.partial).toBe(false);
    // Бінарний пошук — не тисячі запитів
    expect(site.calls.n).toBeLessThan(120);
  });

  test('останній день (today = глобальний максимум)', async () => {
    const { byId, bounds, maxId } = buildRange(700000, [
      ['28.11.2026', 50],
      ['29.11.2026', 73],
    ]);
    const site = makeSite(byId);
    const res = await countOrdersPerDay({
      probe: site.probe, dates: [dmyToKey('29.11.2026')], anchorId: maxId - 5, minId: 690000,
    });
    expect(res.maxOrderId).toBe(maxId);
    expect(res.records[0]).toMatchObject({
      date: '29.11.2026', count: 73,
      firstOrderId: bounds['29.11.2026'].first, lastOrderId: maxId,
    });
  });

  test('кілька дат за один прогін', async () => {
    const { byId, bounds, maxId } = buildRange(500000, [
      ['01.11.2026', 120],
      ['02.11.2026', 200],
      ['03.11.2026', 90],
    ]);
    const site = makeSite(byId);
    const res = await countOrdersPerDay({
      probe: site.probe,
      dates: ['02.11.2026', '03.11.2026', '01.11.2026'].map(dmyToKey),
      anchorId: maxId, minId: 490000,
    });
    const byDate = Object.fromEntries(res.records.map((r) => [r.date, r.count]));
    expect(byDate).toEqual({
      '01.11.2026': bounds['01.11.2026'].count,
      '02.11.2026': bounds['02.11.2026'].count,
      '03.11.2026': bounds['03.11.2026'].count,
    });
  });

  test('дірки (скасовані номери) всередині дня — пошук їх обходить', async () => {
    const { byId, bounds, maxId } = buildRange(800000, [
      ['10.11.2026', 60],
      ['11.11.2026', 300],
      ['12.11.2026', 40],
    ]);
    // Викидаємо кілька номерів з середини 11.11
    const gaps = new Set([bounds['11.11.2026'].first + 100, bounds['11.11.2026'].first + 101, bounds['11.11.2026'].last]);
    const site = makeSite(byId, { gaps });
    const res = await countOrdersPerDay({
      probe: site.probe, dates: [dmyToKey('11.11.2026')], anchorId: maxId, minId: 790000, nudgeSpan: 8,
    });
    // Межі визначаються з точністю до кількох номерів; кількість близька до істинної
    expect(res.records[0].date).toBe('11.11.2026');
    expect(Math.abs(res.records[0].count - bounds['11.11.2026'].count)).toBeLessThanOrEqual(5);
  });

  test('дата без замовлень → count 0', async () => {
    const { byId, maxId } = buildRange(900000, [
      ['20.11.2026', 50],
      ['22.11.2026', 50], // 21.11 пропущено
    ]);
    const site = makeSite(byId);
    const res = await countOrdersPerDay({
      probe: site.probe, dates: [dmyToKey('21.11.2026')], anchorId: maxId, minId: 890000,
    });
    expect(res.records[0]).toMatchObject({ date: '21.11.2026', count: 0, firstOrderId: null });
  });

  test('майбутня дата (понад максимум) → count 0', async () => {
    const { byId, maxId } = buildRange(950000, [['28.11.2026', 30]]);
    const site = makeSite(byId);
    const res = await countOrdersPerDay({
      probe: site.probe, dates: [dmyToKey('30.11.2026')], anchorId: maxId, minId: 940000,
    });
    expect(res.records[0]).toMatchObject({ date: '30.11.2026', count: 0 });
  });

  test('жорсткий ліміт запитів → partial з поясненням', async () => {
    const { byId, maxId } = buildRange(100000, [['15.11.2026', 5000]]);
    const site = makeSite(byId);
    const res = await countOrdersPerDay({
      probe: site.probe, dates: [dmyToKey('15.11.2026')], anchorId: maxId, minId: 1, maxProbes: 15,
    });
    expect(res.partial).toBe(true);
    expect(res.error).toMatch(/ліміт запитів/);
    expect(site.calls.n).toBeLessThanOrEqual(15);
  });
});
