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

module.exports = { scanSequential };
