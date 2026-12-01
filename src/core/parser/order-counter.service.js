/**
 * Підрахунок кількості замовлень конкурента за день — бінарним пошуком меж дня.
 *
 * Передумова: номери замовлень послідовні (зростаючий лічильник), а дата замовлення
 * не спадає з номером. Тоді кількість за добу D = (останній номер доби − перший + 1),
 * а межі знаходяться бінарним пошуком — десятки запитів на добу замість тисяч.
 *
 * Модуль не знає нічого про HTTP: уся взаємодія з сайтом — через функцію `probe(orderId)`,
 * що повертає `{ found: boolean, date: 'dd.mm.yyyy'|null }`. Це робить алгоритм повністю
 * тестованим на підставному наборі даних і не залежним від конкретного сайту.
 *
 * «Дірки» (скасовані номери всередині діапазону) трапляються рідко й малі — пошук їх
 * обходить, скануючи кілька сусідніх номерів (`nudgeSpan`). Понад глобальний максимум
 * (номери, яких ще не існує) сайт теж відповідає «не знайдено» — це відрізняємо, бо там
 * не знайдено ЦІЛОГО вікна номерів поспіль.
 */

/**
 * Дата → порівнюваний ключ yyyymmdd (число), або null якщо не розпізнано.
 * Приймає 'dd.mm.yyyy' (та з роздільниками / -) і ISO 'yyyy-mm-dd[ ...]' (JSON-поля дат).
 */
const dmyToKey = (str) => {
  const s = String(str || '').trim();
  const iso = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (iso) {
    const y = +iso[1], mo = +iso[2], d = +iso[3];
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
    return y * 10000 + mo * 100 + d;
  }
  const m = s.match(/(\d{1,2})[.\/-](\d{1,2})[.\/-](\d{4})/);
  if (!m) return null;
  const d = +m[1], mo = +m[2], y = +m[3];
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  return y * 10000 + mo * 100 + d;
};

/** ключ yyyymmdd → 'dd.mm.yyyy'. */
const keyToDmy = (key) => {
  const y = Math.floor(key / 10000);
  const mo = Math.floor((key % 10000) / 100);
  const d = key % 100;
  return `${String(d).padStart(2, '0')}.${String(mo).padStart(2, '0')}.${y}`;
};

/** Ключ наступної календарної доби (через UTC-дати, щоб коректно переходити місяці/роки). */
const nextDayKey = (key) => {
  const y = Math.floor(key / 10000);
  const mo = Math.floor((key % 10000) / 100);
  const d = key % 100;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  dt.setUTCDate(dt.getUTCDate() + 1);
  return dt.getUTCFullYear() * 10000 + (dt.getUTCMonth() + 1) * 100 + dt.getUTCDate();
};

/** 'today' | 'yesterday' | 'dd.mm.yyyy' → ключ. tzNow — поточний час у потрібній зоні (Date). */
const resolveDateSpec = (spec, tzNow = new Date()) => {
  const s = String(spec || '').trim().toLowerCase();
  if (s === 'today' || s === 'сьогодні') {
    return tzNow.getFullYear() * 10000 + (tzNow.getMonth() + 1) * 100 + tzNow.getDate();
  }
  if (s === 'yesterday' || s === 'вчора') {
    const d = new Date(tzNow);
    d.setDate(d.getDate() - 1);
    return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
  }
  return dmyToKey(spec);
};

class CounterProbeLimit extends Error {
  constructor(limit) {
    super(`Підрахунок зупинено: перевищено ліміт запитів (${limit})`);
    this.name = 'CounterProbeLimit';
    this.isProbeLimit = true;
  }
}

/**
 * Обгортка над probe: кеш (той самий номер не питаємо двічі), лічильник і жорсткий ліміт.
 */
const makeProber = (probe, { maxProbes = 400, onProbe = null } = {}) => {
  const cache = new Map(); // id → { found, key }
  const state = { probes: 0 };
  const at = async (id) => {
    if (cache.has(id)) return cache.get(id);
    if (state.probes >= maxProbes) throw new CounterProbeLimit(maxProbes);
    state.probes++;
    const r = await probe(id);
    const entry = { found: !!r?.found, key: r?.found ? dmyToKey(r.date) : null };
    cache.set(id, entry);
    if (onProbe) onProbe({ id, found: entry.found, key: entry.key, probes: state.probes });
    return entry;
  };
  return { at, state, cache };
};

/**
 * Чи ми ще НЕ вище глобального максимуму (існує замовлення на id або поряд вище).
 * Дешево: якщо id знайдено — одразу true (типовий випадок нижче максимуму); лише коли id
 * «не знайдено» (рідко — дірка або справді за максимумом), заглядаємо на `gap` номерів уперед,
 * щоб відрізнити дірку (true) від кінця діапазону (false).
 */
const belowOrAtMax = async (P, id, gap) => {
  if ((await P.at(id)).found) return true;
  for (let i = 1; i <= gap; i++) {
    if ((await P.at(id + i)).found) return true;
  }
  return false;
};

/** Найближчий існуючий номер до `id` у межах `span` (спершу вниз, потім вгору), або null. */
const nearestFound = async (P, id, span) => {
  for (let i = 0; i <= span; i++) {
    const down = id - i;
    if (down >= 1 && (await P.at(down)).found) return down;
    const up = id + i;
    if (i > 0 && (await P.at(up)).found) return up;
  }
  return null;
};

/**
 * Глобальний максимум існуючого номера (останнє замовлення на момент перевірки).
 * @returns {Promise<{ id:number, key:number }|null>}
 */
const findMaxExistingId = async (P, { anchor, nudgeSpan, hardMax = Number.MAX_SAFE_INTEGER }) => {
  // Невелике вікно для розрізнення «дірка проти кінця діапазону» (великі дірки біля максимуму малоймовірні)
  const gap = Math.min(nudgeSpan, 4);

  // Прив'язка: знаходимо будь-який існуючий номер поруч з anchor
  let a = (await P.at(anchor)).found ? anchor : await nearestFound(P, anchor, Math.max(nudgeSpan, 50));
  if (a == null) return null;

  // Експоненційно вгору, доки не впремося у «порожнечу» над максимумом
  let lo = a, step = 1, hi = a + 1;
  while (hi < hardMax && (await belowOrAtMax(P, hi, gap))) {
    lo = hi;
    step = Math.min(step * 2, 200000);
    hi += step;
  }
  hi = Math.min(hi, hardMax);

  // Бінарно звужуємо [lo (є замовлення на/нижче), hi (вище максимуму)]
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (await belowOrAtMax(P, mid, gap)) lo = mid;
    else hi = mid;
  }

  // lo — на/нижче максимуму: беремо найбільший існуючий номер поруч
  let maxId = null;
  for (let i = 0; i <= nudgeSpan; i++) {
    if ((await P.at(lo - i)).found) { maxId = lo - i; break; }
  }
  // Максимум може бути трохи вище lo (у межах вікна) — перевіряємо вгору
  for (let i = 1; i <= nudgeSpan; i++) {
    if ((await P.at(lo + i)).found) maxId = lo + i;
  }
  if (maxId == null) return null;
  return { id: maxId, key: (await P.at(maxId)).key };
};

/** Ефективна дата у позиції id: якщо дірка — беремо найближчий існуючий номер. */
const effectiveKey = async (P, id, nudgeSpan) => {
  const here = await P.at(id);
  if (here.found) return { id, key: here.key };
  const near = await nearestFound(P, id, nudgeSpan);
  if (near == null) return { id, key: null };
  return { id: near, key: (await P.at(near)).key };
};

/**
 * Тісна нижня межа пошуку: від hi крокуємо вниз (1,2,4,…) у МЕЖАХ реальних даних, доки дата не
 * стане < targetKey (або не впремося в підлогу floor). Так уникаємо дорогого промацування великого
 * порожнього проміжку між floor і першим реальним номером — кроки лишаються всередині діапазону.
 */
const bracketLow = async (P, hi, targetKey, floor, nudgeSpan) => {
  let delta = 1;
  while (true) {
    const lo = hi - delta;
    if (lo <= floor) return floor;
    const e = await effectiveKey(P, lo, nudgeSpan);
    if (e.key == null || e.key < targetKey) return lo;
    delta *= 2;
  }
};

/**
 * Найменший існуючий номер, дата якого >= targetKey, у вікні [lo, hi].
 *
 * Межі L/H рухаються СТРОГО за серединою mid (а не за «підтягнутим» номером) — так інтервал
 * гарантовано звужується вдвічі щоітерації й пошук завжди завершується (~log2 діапазону).
 * @returns {Promise<{ id:number, key:number }>}
 */
const firstIdOnOrAfter = async (P, targetKey, lo, hi, nudgeSpan) => {
  let L = lo, H = hi;
  while (H - L > 1) {
    const mid = Math.floor((L + H) / 2);
    const eff = await effectiveKey(P, mid, nudgeSpan);
    // Дірка без сусідів у вікні — вважаємо позицію «нижчою» (зсув нижньої межі), щоб не зациклитись
    if (eff.key != null && eff.key >= targetKey) H = mid;
    else L = mid;
  }
  // Межа — індекс H; повертаємо реальний існуючий номер із датою >= targetKey поряд із H
  for (let id = H; id <= hi + nudgeSpan; id++) {
    const e = await P.at(id);
    if (e.found && e.key >= targetKey) return { id, key: e.key };
  }
  // На випадок, якщо нічого не знайшли вгору — найближчий існуючий до H
  const near = await nearestFound(P, H, nudgeSpan);
  if (near != null) return { id: near, key: (await P.at(near)).key };
  return { id: H, key: targetKey };
};

/**
 * Головна функція: рахує кількість замовлень на кожну задану дату.
 *
 * @param {object}   opts
 * @param {Function} opts.probe      - async (orderId) => { found, date:'dd.mm.yyyy'|null }
 * @param {number[]} opts.dates      - ключі yyyymmdd (через resolveDateSpec)
 * @param {number}   opts.anchorId   - відомий недавній номер (стартова прив'язка пошуку)
 * @param {number}   [opts.minId]    - нижня межа діапазону (підлога пошуку)
 * @param {number}   [opts.nudgeSpan=8]  - скільки сусідів сканувати при «дірці»
 * @param {number}   [opts.maxProbes=400]- жорсткий ліміт запитів на весь прогін
 * @param {Function} [opts.onProbe]  - колбек на кожен реальний запит
 * @returns {Promise<{ records:Array, probes:number, maxOrderId:number|null, partial:boolean, error?:string }>}
 */
const countOrdersPerDay = async (opts) => {
  const {
    probe, dates, anchorId, minId = 1,
    nudgeSpan = 8, maxProbes = 400, onProbe = null,
  } = opts;

  const P = makeProber(probe, { maxProbes, onProbe });
  const records = [];
  let maxOrderId = null;
  let partial = false;
  let error;

  try {
    const max = await findMaxExistingId(P, { anchor: anchorId, nudgeSpan });
    if (!max) {
      return { records: [], probes: P.state.probes, maxOrderId: null, partial: true, error: 'Не знайдено жодного замовлення біля стартового номера — перевірте стартовий номер.' };
    }
    maxOrderId = max.id;

    const uniqueDays = [...new Set(dates)].filter((k) => k != null).sort((a, b) => a - b);
    for (const dayKey of uniqueDays) {
      const nd = nextDayKey(dayKey);

      // День повністю у майбутньому відносно наявних даних
      if (dayKey > max.key) {
        records.push({ date: keyToDmy(dayKey), count: 0, firstOrderId: null, lastOrderId: null, note: 'немає замовлень цієї дати' });
        continue;
      }

      // Перший номер доби: найменший id з датою >= dayKey. Нижню межу спершу тісно підтягуємо
      // до реальних даних (bracketLow), щоб не промацувати порожнечу між minId і першим номером.
      const lo = await bracketLow(P, max.id, dayKey, minId, nudgeSpan);
      const first = await firstIdOnOrAfter(P, dayKey, lo, max.id, nudgeSpan);
      // Якщо навіть перший номер діапазону має дату > dayKey — замовлень цього дня немає
      if (first.key > dayKey) {
        records.push({ date: keyToDmy(dayKey), count: 0, firstOrderId: null, lastOrderId: null, note: 'немає замовлень цієї дати' });
        continue;
      }

      let lastId;
      let lastKey;
      if (nd > max.key) {
        // Шукана доба — остання (сьогодні): кінець = глобальний максимум
        lastId = max.id;
        lastKey = max.key;
      } else {
        const firstNext = await firstIdOnOrAfter(P, nd, first.id, max.id, nudgeSpan);
        lastId = firstNext.id - 1;
        lastKey = dayKey;
        // Підтягуємо lastId до реально існуючого номера (обходимо дірку на межі)
        const near = await nearestFound(P, lastId, nudgeSpan);
        if (near != null && (await P.at(near)).key === dayKey) lastId = near;
      }

      const count = Math.max(0, lastId - first.id + 1);
      records.push({
        date: keyToDmy(dayKey),
        count,
        firstOrderId: first.id,
        lastOrderId: lastId,
      });
    }
  } catch (err) {
    if (err.isProbeLimit) {
      partial = true;
      error = err.message;
    } else {
      throw err;
    }
  }

  return { records, probes: P.state.probes, maxOrderId, partial, ...(error ? { error } : {}) };
};

module.exports = {
  countOrdersPerDay,
  // експортуємо внутрішні утиліти для тестів
  dmyToKey, keyToDmy, nextDayKey, resolveDateSpec,
  findMaxExistingId, firstIdOnOrAfter, makeProber, CounterProbeLimit,
};
