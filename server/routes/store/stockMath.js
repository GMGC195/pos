// Pure Store Management arithmetic. The client has the same rules in
// client/src/pages/StoreManagement/stockMath.js; tests/storeStockMath.test.js checks that
// both give identical results.

const num = (v) => {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : 0;
};
// The epsilon keeps binary fractions such as 1.005 from rounding the wrong way.
const roundTo = (v, digits) => {
  const n = num(v);
  const f = 10 ** digits;
  return (Math.sign(n) * Math.round(Math.abs(n) * f * (1 + Number.EPSILON))) / f || 0;
};
const r2 = (v) => roundTo(v, 2);
const r3 = (v) => roundTo(v, 3);
const r4 = (v) => roundTo(v, 4);

// Total Available = Previous + Received; Consumed = Total Available − In-Hand; Remaining = In-Hand.
// In-Hand above Total Available is never negative consumption: it is returned as `surplus`.
function stockMath({ previous, received, inHand }) {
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
function priceLine({ quantity, total, unit, source }) {
  const qty = num(quantity);
  const has = (v) => v !== undefined && v !== null && v !== '' && Number.isFinite(parseFloat(v));
  if (source === 'unit' || !has(total)) {
    const unitPrice = r4(unit);
    return { quantity: qty, unitPrice, totalPrice: r2(qty * unitPrice) };
  }
  const totalPrice = r2(total);
  return { quantity: qty, unitPrice: qty > 0 ? r4(totalPrice / qty) : 0, totalPrice };
}

module.exports = { num, r2, r3, r4, stockMath, priceLine };
