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

const sameUnit = (a, b) => String(a || '').trim().toUpperCase() === String(b || '').trim().toUpperCase();

// How many `to` make one `from`, through the fixed Sub-Units (TON → KG → GM), or null when the
// two units have no fixed relation (a carton, a bag, a bottle).
function fixedFactor(units, from, to) {
  if (!from || !to) return null;
  const list = (units || []).filter(u => u.sub_unit && num(u.sub_unit_factor) > 0);
  const seen = new Set();
  let edge = [[String(from).trim().toUpperCase(), 1]];
  while (edge.length > 0) {
    const next = [];
    for (const [code, factor] of edge) {
      if (sameUnit(code, to)) return Number(factor.toPrecision(12));
      if (seen.has(code)) continue;
      seen.add(code);
      for (const u of list) {
        if (sameUnit(u.short_code, code)) next.push([String(u.sub_unit).trim().toUpperCase(), factor * num(u.sub_unit_factor)]);
        if (sameUnit(u.sub_unit, code)) next.push([String(u.short_code).trim().toUpperCase(), factor / num(u.sub_unit_factor)]);
      }
    }
    edge = next;
  }
  return null;
}

// The units an item can be bought in, and how many stock units each one adds:
// [{ unit, factor }], the normal purchase unit first, the stock unit last.
function purchaseUnits(item) {
  const options = [];
  const ratio = r4(item?.unit_conversion_ratio);
  if (item?.convert_purchases && item.secondary_unit && ratio > 0) {
    options.push({ unit: item.secondary_unit, factor: ratio });
    if (item.pack_unit && r4(item.pack_size) > 0 && !sameUnit(item.pack_unit, item.primary_unit)) {
      options.push({ unit: item.pack_unit, factor: r4(item.pack_size) });
    }
  }
  options.push({ unit: item?.primary_unit || 'KG', factor: 1 });
  return options;
}

// A line bought in another unit: 5 CTN × 12 = 60 LTR. The price is per purchase unit; the
// stock keeps the price per stock unit. The total is never changed by the conversion.
function convertLine({ purchaseQuantity, factor, total, unit, source }) {
  const p = priceLine({ quantity: purchaseQuantity, total, unit, source });
  const quantity = r3(p.quantity * num(factor));
  return {
    purchaseQuantity: p.quantity,
    purchaseUnitPrice: p.unitPrice,
    quantity,
    unitPrice: quantity > 0 ? r4(p.totalPrice / quantity) : 0,
    totalPrice: p.totalPrice
  };
}

// The purchase price confirmed for a delivery: { total_price | unit_price, price_source }, typed
// for `quantity` stock units. Returns { unitPrice, totalPrice }, or null when it is missing, zero
// or not a number.
function confirmedPrice(raw, quantity) {
  if (!raw) return null;
  const source = raw.price_source === 'unit' ? 'unit' : 'total';
  const typed = Number(source === 'unit' ? raw.unit_price : raw.total_price);
  if (!(typed > 0) || typed >= 1e8) return null;
  const p = priceLine({ quantity, total: raw.total_price, unit: raw.unit_price, source });
  return p.unitPrice > 0 && p.totalPrice > 0 && p.totalPrice < 1e9 ? { unitPrice: p.unitPrice, totalPrice: p.totalPrice } : null;
}

module.exports = {
  confirmedPrice, num, r2, r3, r4, stockMath, priceLine, sameUnit, fixedFactor, purchaseUnits, convertLine };
