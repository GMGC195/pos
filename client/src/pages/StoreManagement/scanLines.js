// Rows of a scanned invoice on their way to a purchase: matched with the saved items, the items
// the supplier may deliver, and the units they can be bought in.
import { branchesOf } from './storeUtils';
import { editPriceLine, num, purchaseUnits, r2, sameUnit } from './stockMath';

const textOf = (n) => (n === null || n === undefined ? '' : String(n));
export const titleOf = (row) => row.name || row.arabic_name || row.urdu_name || 'No name';

// The unit on the invoice when the item can be bought in it; without a unit on the invoice only
// an item with one unit is certain. '' = the user has to choose.
function unitFor(item, row) {
  const options = purchaseUnits(item);
  const printed = row.unit_code || row.printed_unit;
  if (!printed) return options.length === 1 ? options[0].unit : '';
  return options.find(o => sameUnit(o.unit, printed))?.unit || '';
}

/** The row for this item (null = no item). */
export const withItem = (row, item) => ({ ...row, item_id: item ? item.id : null, buy_unit: item ? unitFor(item, row) : '', allow: false });

export function lineOfScan(r, id, items) {
  const row = {
    id, name: r.name, urdu_name: r.urdu_name, arabic_name: r.arabic_name, code: r.code, category_suggestion: r.category_suggestion,
    printed_unit: r.unit, unit_code: r.unit_code, similar: r.similar, unclear: r.unclear, calculated: r.calculated, problems: r.problems,
    quantity: textOf(r.quantity), unit_price: textOf(r.unit_price), total_price: textOf(r.total_price), price_source: 'total', checked: false, skip: false
  };
  return withItem(row, items.find(i => i.id === r.item_id));
}

/** One typed value; the other price follows, as in the purchase form. */
export const editLine = (row, field, value) => ({
  ...editPriceLine(row, field, value), checked: true, unclear: row.unclear.filter(f => f !== field), calculated: [], problems: []
});

/**
 * What a row still needs: 'skipped', 'refused' (not allowed, and this user may not allow it),
 * 'missing' (no item chosen), 'elsewhere' (not used in this branch), 'ask' (not allowed for the
 * supplier yet), 'incomplete', 'check' (the invoice does not add up) or 'ready'.
 */
export function lineState(row, { item, branch, allowed, canAllow }) {
  if (row.skip) return 'skipped';
  if (!item) return 'missing';
  if (!branchesOf(item).includes(branch)) return 'elsewhere';
  if (allowed && !allowed.has(item.id) && !row.allow) return canAllow ? 'ask' : 'refused';
  if (!row.buy_unit || !(num(row.quantity) > 0) || row.total_price === '') return 'incomplete';
  return row.problems.length > 0 && !row.checked ? 'check' : 'ready';
}

/** The ready rows as lines for the purchase form; two rows of one item become one line. */
export function linesForPurchase(rows, itemOf) {
  const lines = new Map();
  for (const row of rows) {
    const item = itemOf(row);
    const factor = purchaseUnits(item).find(o => sameUnit(o.unit, row.buy_unit)).factor;
    const before = lines.get(item.id);
    if (!before) {
      lines.set(item.id, {
        ...item, item_id: item.id, item_name: item.name, unit: item.primary_unit, factor, from_scan: true,
        purchase_unit: row.buy_unit, purchase_quantity: num(row.quantity), total_price: r2(row.total_price)
      });
      continue;
    }
    if (sameUnit(before.purchase_unit, row.buy_unit)) before.purchase_quantity += num(row.quantity);
    else { // different units: both are counted in the stock unit
      before.purchase_quantity = before.purchase_quantity * before.factor + num(row.quantity) * factor;
      before.purchase_unit = item.primary_unit;
      before.factor = 1;
    }
    before.total_price = r2(before.total_price + num(row.total_price));
  }
  return [...lines.values()];
}
