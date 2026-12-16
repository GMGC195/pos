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

export const sameUnit = (a, b) => String(a || '').trim().toUpperCase() === String(b || '').trim().toUpperCase();

// How many `to` make one `from`, through the fixed Sub-Units (TON → KG → GM), or null when the
// two units have no fixed relation (a carton, a bag, a bottle).
export function fixedFactor(units, from, to) {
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
export function purchaseUnits(item) {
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
export function convertLine({ purchaseQuantity, factor, total, unit, source }) {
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

/** Consumption in the item's consumption unit: "= 500 ML", '' when it has none. */
export const consumedText = (qty, item) => (num(qty) > 0 && item?.consumption_unit && num(item.consumption_factor) > 0
  ? `= ${fmtQty(num(qty) * num(item.consumption_factor))} ${item.consumption_unit}`
  : '');

/** Money with 2 decimals (per-item prices may show up to 4: 33.3333). */
export const fmtMoney = (v, maxDigits = 2) => num(v).toLocaleString('en-US', {
  minimumFractionDigits: 2, maximumFractionDigits: maxDigits
});
