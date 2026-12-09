/**
 * Рядки результату для режиму «інформація про кожне замовлення» (orderCount.collectDetails).
 *
 * Поля замовлення приходять із extractRecord: рядок або масив (поле з multiple: true).
 * Якщо задано itemFields (поля товару) — замовлення розгортається в рядок на кожен товар:
 * i-тий рядок бере i-тий елемент кожного поля товару, поля замовлення повторюються.
 * Без itemFields — один рядок на замовлення, масиви склеюються через «; ».
 */

const clean = (v) => (v == null ? "" : typeof v === "number" ? v : String(v).replace(/\s+/g, " ").trim());

const joinValue = (v) =>
  Array.isArray(v)
    ? v
        .map((x) => (x && typeof x === "object" ? Object.values(x).map(clean).filter((s) => s !== "").join(" — ") : clean(x)))
        .filter((s) => s !== "")
        .join("; ")
    : clean(v);

/** Усі поля → плоскі значення (масиви через «; »). */
const flattenOrderDetails = (record) => {
  const out = {};
  for (const [k, v] of Object.entries(record || {})) out[k] = joinValue(v);
  return out;
};

/**
 * @param {object}   base        - спільні колонки (напр. { Дата, Номер })
 * @param {object}   details     - сирий запис полів замовлення
 * @param {string[]} [itemFields] - назви полів товару (рядок на кожен товар)
 * @returns {object[]}
 */
const buildOrderRows = (base, details, itemFields = []) => {
  const d = details || {};
  const items = (itemFields || []).filter((f) => Object.prototype.hasOwnProperty.call(d, f));
  if (!items.length) return [{ ...base, ...flattenOrderDetails(d) }];

  const orderPart = {};
  for (const [k, v] of Object.entries(d)) if (!items.includes(k)) orderPart[k] = joinValue(v);

  const asList = (v) => (Array.isArray(v) ? v : v == null || v === "" ? [] : [v]);
  const n = Math.max(0, ...items.map((f) => asList(d[f]).length));
  if (n === 0) return [{ ...base, ...orderPart, ...Object.fromEntries(items.map((f) => [f, ""])) }];

  const rows = [];
  for (let i = 0; i < n; i++) {
    const item = {};
    for (const f of items) item[f] = joinValue(asList(d[f])[i]);
    rows.push({ ...base, ...orderPart, ...item });
  }
  return rows;
};

module.exports = { flattenOrderDetails, buildOrderRows };
