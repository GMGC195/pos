// Minimum and maximum stock per branch, and what they mean for the current stock.
// The figures of a branch are on its store_inventory row; the ones on store_items are only the
// defaults for a stock row that is created later.
const { PRIMARY_STORES_SQL } = require('./stockLedger');
const { num, r3 } = require('./stockMath');

// An optional number of an item: empty is null (not entered), never 0. { value } or { error }.
const optionalNumber = (raw, label) => {
  if (raw === undefined || raw === null || String(raw).trim() === '') return { value: null };
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 && value < 1e9 ? { value } : { error: `${label} must be a number of 0 or more, or left empty.` };
};

const BOTH = [['min', 'min_stock_level', 'Minimum stock'], ['max', 'max_stock_level', 'Maximum stock']];
const orderError = ({ min, max }, where = '') => (min !== null && max !== null && min > max
  ? `Minimum stock (${min}) cannot be more than maximum stock (${max})${where}.` : null);

/**
 * The levels in a request: min_stock_level / max_stock_level for every branch, and branch_levels
 * { 'Branch 1': { min, max } } for single ones. Only what was sent is in the result:
 * { all: { min?, max? }, branches: { 'Branch 1': { min?, max? } }, item } or { error }.
 */
function parseLevels(body) {
  const read = (raw, names, where = '') => {
    const out = {};
    for (const [key, name, label] of names) {
      if (raw[name] === undefined) continue;
      const n = optionalNumber(raw[name], `${label}${where}`);
      if (n.error) return n;
      out[key] = n.value === null ? null : r3(n.value);
    }
    return out;
  };
  const all = read(body, BOTH);
  if (all.error) return all;
  const branches = {};
  for (const [branch, raw] of Object.entries(body.branch_levels && typeof body.branch_levels === 'object' ? body.branch_levels : {})) {
    const one = read(raw || {}, BOTH.map(([key, , label]) => [key, key, label]), ` of ${branch}`);
    if (one.error) return one;
    branches[branch] = one;
  }
  // Default of the item: the value that every branch has, otherwise none
  const item = { ...all };
  const list = Object.values(branches);
  for (const [key] of BOTH) {
    if (item[key] !== undefined || list.length === 0 || list.some(l => l[key] === undefined)) continue;
    item[key] = list.every(l => l[key] === list[0][key]) ? list[0][key] : null;
  }
  return { all, branches, item };
}

const levelOf = (levels, branch, key, otherwise = null) => {
  const own = levels.branches[branch]?.[key];
  if (own !== undefined) return own;
  return levels.all[key] !== undefined ? levels.all[key] : otherwise;
};

// LOW: at or below the minimum. HIGH: at or above the maximum. A level that is not set never alerts.
function stockState(available, min, max) {
  if (min !== null && available <= min) return 'LOW';
  if (max !== null && available >= max) return 'HIGH';
  return 'NORMAL';
}

/** Save the levels of an existing item in its branches (in the caller's transaction). */
async function updateLevels(client, itemId, levels) {
  if (Object.keys(levels.all).length === 0 && Object.keys(levels.branches).length === 0) return;
  await client.query(`
    INSERT INTO store_inventory (store_id, item_id, current_stock, min_stock_level, max_stock_level)
    SELECT ps.id, si.id, 0, si.min_stock_level, si.max_stock_level
    FROM store_items si JOIN (${PRIMARY_STORES_SQL}) ps ON si.branches ? ps.branch WHERE si.id = $1
    ON CONFLICT (store_id, item_id) DO NOTHING`, [itemId]);
  const rows = (await client.query(`
    SELECT inv.id, sl.branch, inv.min_stock_level, inv.max_stock_level
    FROM store_inventory inv JOIN store_locations sl ON sl.id = inv.store_id WHERE inv.item_id = $1 FOR UPDATE OF inv`, [itemId])).rows;
  const value = (v) => (v === null ? null : num(v));
  for (const row of rows) {
    const next = {
      min: levelOf(levels, row.branch, 'min', value(row.min_stock_level)),
      max: levelOf(levels, row.branch, 'max', value(row.max_stock_level))
    };
    const error = orderError(next, ` in ${row.branch}`);
    if (error) throw Object.assign(new Error(error), { status: 400 });
    await client.query('UPDATE store_inventory SET min_stock_level = $1, max_stock_level = $2 WHERE id = $3', [next.min, next.max, row.id]);
  }
}

const RANK = { LOW: 0, HIGH: 1, NORMAL: 2 };

/**
 * Every active item with one cell per branch store: consumed on `day` (the saved stock counts of
 * that date) and available now. Items with a low cell come first, then high, then the rest.
 * low_count / high_count count cells (an item that is low in two branches counts twice).
 */
async function stockItems(db, { branch = null, day }) {
  const stores = (await db.query(PRIMARY_STORES_SQL)).rows.filter(s => !branch || s.branch === branch);
  const cells = (await db.query(`
    SELECT si.id AS item_id, si.name, si.urdu_name, si.arabic_name, si.item_code, si.primary_unit AS unit, ps.branch,
      COALESCE(inv.current_stock, 0) AS available,
      CASE WHEN inv.id IS NULL THEN si.min_stock_level ELSE inv.min_stock_level END AS min,
      CASE WHEN inv.id IS NULL THEN si.max_stock_level ELSE inv.max_stock_level END AS max,
      COALESCE(c.qty, 0) AS consumed
    FROM store_items si
    JOIN (${PRIMARY_STORES_SQL}) ps ON si.branches ? ps.branch AND ps.id = ANY($1::int[])
    LEFT JOIN store_inventory inv ON inv.store_id = ps.id AND inv.item_id = si.id
    LEFT JOIN (
      SELECT se.store_id, sei.item_id, SUM(sei.calculated_consumption) AS qty
      FROM store_stock_entry_items sei JOIN store_stock_entries se ON se.id = sei.entry_id
      WHERE sei.stock_applied = TRUE AND se.entry_date = $2::date
      GROUP BY se.store_id, sei.item_id
    ) c ON c.store_id = ps.id AND c.item_id = si.id
    WHERE si.status = 'Active'`, [stores.map(s => s.id), day])).rows;
  const items = new Map();
  const counts = { LOW: 0, HIGH: 0, NORMAL: 0 };
  for (const { branch: name, available, min, max, consumed, ...item } of cells) {
    if (!items.has(item.item_id)) items.set(item.item_id, { ...item, state: 'NORMAL', branches: {} });
    const it = items.get(item.item_id);
    const cell = { consumed: r3(consumed), available: r3(available), min: min === null ? null : num(min), max: max === null ? null : num(max) };
    cell.state = stockState(cell.available, cell.min, cell.max);
    counts[cell.state] += 1;
    if (RANK[cell.state] < RANK[it.state]) it.state = cell.state;
    it.branches[name] = cell;
  }
  const rows = [...items.values()].sort((a, b) => RANK[a.state] - RANK[b.state] || a.name.localeCompare(b.name) || a.item_id - b.item_id);
  return { day, branches: stores.map(s => s.branch), total: rows.length, low_count: counts.LOW, high_count: counts.HIGH, rows };
}

module.exports = { optionalNumber, parseLevels, levelOf, orderError, stockState, updateLevels, stockItems };
