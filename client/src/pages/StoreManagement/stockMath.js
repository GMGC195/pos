// Pure Store Management arithmetic. The server has the same rules in
// server/routes/store/stockMath.js (the server's result is the one that is saved);
// server/tests/storeStockMath.test.js checks that both give identical results.

export const num = (v) => {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : 0;
};
// The epsilon keeps binary fractions such as 1.005 from rounding the wrong way.
const roundTo = (v, digits) => {
  const n = num(v);
  const f = 10 ** digits;
  return (Math.sign(n) * Math.round(Math.abs(n) * f * (1 + Number.EPSILON))) / f || 0;
};
export const r2 = (v) => roundTo(v, 2);
export const r3 = (v) => roundTo(v, 3);
export const r4 = (v) => roundTo(v, 4);

// Total Available = Previous + Received; Consumed = Total Available − In-Hand; Remaining = In-Hand.
// In-Hand above Total Available is never negative consumption: it is returned as `surplus`.
export function stockMath({ previous, received, inHand }) {
  const prev = Math.max(0, r3(previous));
  const recv = Math.max(0, r3(received));
  const hand = Math.max(0, r3(inHand));
  const totalAvailable = r3(prev + recv);
  const diff = r3(totalAvailable - hand);
  return {
    previous: prev,
    received: recv,
    inHand: hand,
    totalAvailable,
    consumed: Math.max(0, diff),
    surplus: Math.max(0, r3(-diff)),
    remaining: hand
  };
}

// Price of one purchase line. The value the user typed is kept exactly; the other one is
// derived. source 'unit' = the per-item price was typed, otherwise the total was.
export function priceLine({ quantity, total, unit, source }) {
  const qty = num(quantity);
  const has = (v) => v !== undefined && v !== null && v !== '' && Number.isFinite(parseFloat(v));
  if (source === 'unit' || !has(total)) {
    const unitPrice = r4(unit);
    return { quantity: qty, unitPrice, totalPrice: r2(qty * unitPrice) };
  }
  const totalPrice = r2(total);
  return { quantity: qty, unitPrice: qty > 0 ? r4(totalPrice / qty) : 0, totalPrice };
}

/**
 * Apply one keystroke to a purchase line { quantity, total_price, unit_price, price_source }.
 * The field being typed is stored exactly as typed; only the *other* price is recalculated, so
 * the two inputs never overwrite each other. Changing the quantity recalculates the price that
 * was not typed last.
 */
export function editPriceLine(line, field, value) {
  const next = { ...line, [field]: value };
  if (field === 'total_price') next.price_source = 'total';
  if (field === 'unit_price') next.price_source = 'unit';
  const source = next.price_source === 'unit' ? 'unit' : 'total';
  const typed = source === 'unit' ? next.unit_price : next.total_price;
  const other = source === 'unit' ? 'total_price' : 'unit_price';
  if (typed === '' || typed === null || typed === undefined || num(next.quantity) <= 0) {
    return { ...next, [other]: '' };
  }
  const p = priceLine({ quantity: next.quantity, total: next.total_price, unit: next.unit_price, source });
  return { ...next, [other]: String(source === 'unit' ? p.totalPrice : p.unitPrice) };
}

/** Quantity without trailing zeros: 50, 12.5, 0.125 */
export const fmtQty = (v) => r3(v).toLocaleString('en-US', { maximumFractionDigits: 3 });

/** Money with 2 decimals (per-item prices may show up to 4: 33.3333). */
export const fmtMoney = (v, maxDigits = 2) => num(v).toLocaleString('en-US', {
  minimumFractionDigits: 2, maximumFractionDigits: maxDigits
});
