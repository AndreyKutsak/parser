/**
 * Послідовний обхід замовлень (orderCount.mode = "sequential").
 *
 * Починає з номера startAfter + 1 і йде вгору по одному. Кожне знайдене замовлення
 * одразу передається в onOrder (зберегти рядки + запам'ятати номер), тож обрив посеред
 * прогону не губить зібране, а наступний запуск продовжує з останнього збереженого.
 *
 * Зупинка:
 *  - maxMisses поспіль «не знайдено» — дійшли до кінця існуючих замовлень. Одиночні
 *    пропуски (скасовані/видалені номери) так не зупиняють обхід;
 *  - помилка запиту (мережа, ліміт сайту) — зупинка, позиція лишається на останньому збереженому;
 *  - maxProbes запитів за прогін або скасування.
 *
 * @param {object}   opts
 * @param {Function} opts.probe       - async (id) => { found, date, details? }
 * @param {number}   opts.startAfter  - останній уже отриманий номер (обхід з наступного)
 * @param {Function} opts.onOrder     - async (id, result) — зберегти замовлення
 * @param {number}   [opts.maxMisses=8]
 * @param {number}   [opts.maxProbes=400]
 * @param {Function} [opts.isCancelled]
 * @param {Function} [opts.onProbe]   - ({ id, found, probes, saved }) — для прогресу
 * @returns {Promise<{ lastSavedId:number, saved:number, probes:number, stopReason:string, error?:string }>}
 */
const scanSequential = async (opts) => {
  const { probe, startAfter, onOrder, maxMisses = 8, maxProbes = 400, isCancelled = () => false, onProbe = null } = opts;
  if (!Number.isFinite(startAfter)) throw new Error("Послідовний обхід: не задано номер, з якого почати");

  let lastSavedId = startAfter;
  let saved = 0;
  let probes = 0;
  let misses = 0;
  let id = startAfter;

  while (true) {
    if (isCancelled()) return { lastSavedId, saved, probes, stopReason: "cancelled" };
    if (probes >= maxProbes) return { lastSavedId, saved, probes, stopReason: "probe-limit" };
    id++;
    probes++;
    let r;
    try {
      r = await probe(id);
    } catch (err) {
      return { lastSavedId, saved, probes, stopReason: "error", error: `Номер ${id}: ${err.message}` };
    }
    if (r?.found) {
      await onOrder(id, r);
      lastSavedId = id;
      saved++;
      misses = 0;
    } else {
      misses++;
    }
    if (onProbe) onProbe({ id, found: !!r?.found, probes, saved });
    if (misses >= maxMisses) return { lastSavedId, saved, probes, stopReason: "end" };
  }
};

/**
 * Паралельний обхід: кілька потоків (зазвичай — по одному на проксі, кожен зі своєю
 * сесією й паузою), але номери спільні — кожен потік бере наступний ще не взятий номер,
 * тож різні проксі не перевіряють те саме замовлення.
 *
 * Потоки закінчують запити не по порядку, тому результати складаються в буфер і
 * «приймаються» лише суцільним рядом від startAfter: onOrder викликається строго за
 * зростанням номерів, а maxMisses рахується як у послідовному обході. Отже lastOrderId
 * ніколи не перескакує неперевірений номер, а після обриву наступний запуск продовжить
 * без пропусків і без дублів.
 *
 * Помилка потоку (напр. сайт блокує всі проксі) зупиняє лише цей потік; його номер
 * добирає інший. Прогін завершується помилкою, коли впали всі потоки.
 *
 * @param {object}     opts
 * @param {Function[]} opts.probes    - по одній async (id) => { found, date, details? } на потік
 * @param {number}     opts.startAfter
 * @param {Function}   opts.onOrder   - async (id, result) — по порядку номерів
 * @param {number}     [opts.maxMisses=8]
 * @param {number}     [opts.maxProbes=400] - на весь прогін, усі потоки разом
 * @param {Function}   [opts.isCancelled]
 * @param {Function}   [opts.onProbe] - ({ id, found, probes, saved, lane })
 * @returns {Promise<{ lastSavedId:number, saved:number, probes:number, stopReason:string, error?:string, lanes:number }>}
 */
const scanParallel = async (opts) => {
  const { probes: laneProbes, startAfter, onOrder, maxMisses = 8, maxProbes = 400, isCancelled = () => false, onProbe = null } = opts;
  if (!Number.isFinite(startAfter)) throw new Error("Паралельний обхід: не задано номер, з якого почати");
  if (!Array.isArray(laneProbes) || !laneProbes.length) throw new Error("Паралельний обхід: немає жодного потоку");

  let cursor = startAfter; // останній виданий потокам номер
  let frontier = startAfter; // усі номери ≤ frontier прийняті
  const retry = []; // номери потоків, що впали, — їх добирають інші
  const pending = new Map(); // id → результат, що чекає на суцільний ряд
  let lastSavedId = startAfter;
  let saved = 0;
  let probeCount = 0;
  let misses = 0;
  let stopReason = null;
  let lastError = null;
  let alive = laneProbes.length;

  // Приймання — строго по одному (onOrder асинхронний), тому через ланцюжок промісів
  let commitChain = Promise.resolve();
  const advance = async () => {
    while (stopReason !== "end" && pending.has(frontier + 1)) {
      const id = frontier + 1;
      const r = pending.get(id);
      pending.delete(id);
      frontier = id;
      if (r?.found) {
        await onOrder(id, r);
        lastSavedId = id;
        saved++;
        misses = 0;
      } else if (++misses >= maxMisses) {
        stopReason = "end";
      }
    }
  };

  const runLane = async (probe, lane) => {
    while (!stopReason) {
      if (isCancelled()) { stopReason = "cancelled"; break; }
      if (probeCount >= maxProbes) { stopReason = "probe-limit"; break; }
      const id = retry.length ? retry.shift() : ++cursor;
      probeCount++;
      let r;
      try {
        r = await probe(id);
      } catch (err) {
        retry.push(id);
        retry.sort((a, b) => a - b);
        lastError = `Номер ${id}: ${err.message}`;
        if (--alive === 0 && !stopReason) stopReason = "error";
        return;
      }
      pending.set(id, r);
      if (onProbe) onProbe({ id, found: !!r?.found, probes: probeCount, saved, lane });
      commitChain = commitChain.then(advance);
      await commitChain;
    }
  };

  await Promise.all(laneProbes.map((p, i) => runLane(p, i)));
  await commitChain;
  return {
    lastSavedId, saved, probes: probeCount, stopReason: stopReason || "end",
    ...(stopReason === "error" ? { error: lastError } : {}),
    lanes: laneProbes.length,
  };
};

/**
 * Паралельна перевірка готового списку номерів (напр. усі номери доби в режимі
 * «інформація про кожне замовлення»). Потоки беруть номери зі спільної черги; номер
 * потоку, що впав, повертається в чергу для інших. Порядок результатів — у Map за номером.
 *
 * @param {object}     opts
 * @param {Function[]} opts.probes
 * @param {number[]}   opts.ids
 * @param {Function}   [opts.isCancelled]
 * @param {Function}   [opts.onProbe] - ({ id, found, done, total, lane })
 * @returns {Promise<{ results: Map<number,object>, stopReason: "done"|"cancelled"|"error", error?: string }>}
 */
const scanList = async (opts) => {
  const { probes: laneProbes, ids, isCancelled = () => false, onProbe = null } = opts;
  if (!Array.isArray(laneProbes) || !laneProbes.length) throw new Error("Паралельна перевірка: немає жодного потоку");
  const queue = [...ids];
  const results = new Map();
  let stopReason = null;
  let lastError = null;
  let alive = laneProbes.length;

  const runLane = async (probe, lane) => {
    while (!stopReason) {
      if (isCancelled()) { stopReason = "cancelled"; break; }
      const id = queue.shift();
      if (id == null) return;
      let r;
      try {
        r = await probe(id);
      } catch (err) {
        queue.unshift(id);
        lastError = `Номер ${id}: ${err.message}`;
        if (--alive === 0 && !stopReason) stopReason = "error";
        return;
      }
      results.set(id, r);
      if (onProbe) onProbe({ id, found: !!r?.found, done: results.size, total: ids.length, lane });
    }
  };

  await Promise.all(laneProbes.map((p, i) => runLane(p, i)));
  return { results, stopReason: stopReason || "done", ...(stopReason === "error" ? { error: lastError } : {}) };
};

module.exports = { scanSequential, scanParallel, scanList };
