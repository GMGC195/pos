// Creating store items. The item form, the Excel / CSV import and the OCR import all save through
// createItems, so an item is checked and stored the same way wherever it comes from.
const { num, r4, sameUnit, fixedFactor } = require('./stockMath');
const { levelOf, orderError } = require('./stockLevels');

const MAX_NAME = 200;
const MAX_CODE = 50;
const fail = (message, status = 400) => Object.assign(new Error(message), { status });

// Purchase, pack and consumption units of an item, checked against the central unit list.
// Returns null when the request does not send them (they stay as they are), { error } or the
// values to save.
function checkItemUnits(units, body, stockUnit) {
  if (body.convert_purchases === undefined && body.consumption_unit === undefined) return null;
  const codeOf = (v) => units.find(u => sameUnit(u.short_code, v))?.short_code;
  const text = (v) => (typeof v === 'string' ? v.trim() : '');
  const out = {
    convert: false, none: body.purchase_unit_none === true, secondary: null, ratio: 1, packUnit: null, packQuantity: null, packSize: null,
    useUnit: null, useFactor: null
  };
  const bad = (error) => ({ error });

  if (body.convert_purchases === true) {
    out.convert = true;
    out.none = false;
    out.secondary = codeOf(text(body.secondary_unit));
    if (!out.secondary) return bad('Choose the purchase unit from the unit list.');
    if (sameUnit(out.secondary, stockUnit)) return bad('The purchase unit is the same as the stock unit: choose "Same as stock unit".');
    const fixed = fixedFactor(units, out.secondary, stockUnit);
    if (fixed) {
      out.ratio = r4(fixed);
    } else if (text(body.pack_unit)) {
      out.packUnit = codeOf(text(body.pack_unit));
      if (!out.packUnit) return bad('Choose the pack unit from the unit list.');
      if (sameUnit(out.packUnit, out.secondary)) return bad('The pack unit must be different from the purchase unit.');
      out.packQuantity = r4(body.pack_quantity);
      out.packSize = r4(sameUnit(out.packUnit, stockUnit) ? 1 : (fixedFactor(units, out.packUnit, stockUnit) || body.pack_size));
      if (!(out.packQuantity > 0)) return bad(`Enter how many ${out.packUnit} are in one ${out.secondary}.`);
      if (!(out.packSize > 0)) return bad(`Enter how many ${stockUnit} are in one ${out.packUnit}.`);
      out.ratio = r4(out.packQuantity * out.packSize);
    } else {
      out.ratio = r4(body.unit_conversion_ratio);
    }
    if (!(out.ratio > 0)) return bad(`Enter how many ${stockUnit} are in one ${out.secondary} (at least 0.0001).`);
  }

  if (text(body.consumption_unit) && !sameUnit(body.consumption_unit, stockUnit)) {
    out.useUnit = codeOf(text(body.consumption_unit));
    if (!out.useUnit) return bad('Choose the consumption unit from the unit list.');
    out.useFactor = r4(fixedFactor(units, stockUnit, out.useUnit) || num(body.consumption_factor));
    if (!(out.useFactor > 0)) return bad(`Enter how many ${out.useUnit} are in one ${stockUnit}.`);
  }
  return out;
}

const unitList = async (db) => (await db.query('SELECT short_code, name, sub_unit, sub_unit_factor FROM store_units ORDER BY id')).rows;

/** Names that are the same item: upper / lower case, spaces and Arabic spelling variants. */
const nameKey = (v) => String(v || '').normalize('NFKC').toLowerCase()
  .replace(/[ً-ٰٟـ‌-‏]/g, '').replace(/[أإآٱ]/g, 'ا').replace(/[ىی]/g, 'ي').replace(/ک/g, 'ك').replace(/[ہھە]/g, 'ه').replace(/ة/g, 'ه')
  .replace(/\s+/g, ' ').trim();
const codeKey = (v) => String(v || '').trim().toLowerCase();

const lastNumber = async (db) => num((await db.query(
  "SELECT MAX(CAST(SUBSTRING(item_code FROM 5) AS INTEGER)) AS n FROM store_items WHERE item_code ~ '^STR-[0-9]{1,9}$'")).rows[0].n) || 1000;

/** The code the next item without a code of its own gets (STR-1001, STR-1002, …). */
const nextItemCode = async (db) => `STR-${await lastNumber(db) + 1}`;

/** One creation at a time, so two users never get the same code or the same item twice. */
const lockItemCreation = (client) => client.query("SELECT pg_advisory_xact_lock(hashtext('store_item_create'))");

/**
 * Insert checked items with their stock rows (0 in stock) in the caller's transaction, after
 * lockItemCreation. An item: { item_code?, name, urdu_name, arabic_name, category_id, primary_unit,
 * secondary_unit, unit_conversion_ratio, units, levels, branches, status, default_vendor_id,
 * last_purchase_price, reorder_quantity, notes }. Returns the saved rows in the same order.
 */
async function createItems(client, items) {
  const wanted = items.map(it => codeKey(it.item_code)).filter(Boolean);
  const taken = (await client.query('SELECT item_code FROM store_items WHERE LOWER(item_code) = ANY($1::text[])', [wanted])).rows[0];
  if (taken) throw fail(`Item code '${taken.item_code}' is already in use.`);
  const names = items.map(it => nameKey(it.name));
  const saved = (await client.query("SELECT name, item_code FROM store_items WHERE status <> 'Archived'")).rows;
  const twin = saved.find(s => names.includes(nameKey(s.name)));
  if (twin) throw fail(`'${twin.name}' already exists as ${twin.item_code}. Edit that item instead of adding it again.`);

  const used = new Set(wanted);
  if (used.size < wanted.length || new Set(names).size < names.length) throw fail('The same item or item code is in the list twice.');
  let last = await lastNumber(client);
  const rows = items.map((it, i) => {
    let code = String(it.item_code || '').trim();
    while (!code) {
      last += 1;
      if (!used.has(`str-${last}`)) code = `STR-${last}`;
    }
    if (it.name.length > MAX_NAME || [it.urdu_name, it.arabic_name].some(n => n && n.length > MAX_NAME)) throw fail(`An item name can have at most ${MAX_NAME} characters.`);
    if (code.length > MAX_CODE) throw fail(`An item code can have at most ${MAX_CODE} characters.`);
    const u = it.units;
    const item = it.levels.item;
    return {
      n: i, item_code: code, name: it.name, arabic_name: it.arabic_name || null, urdu_name: it.urdu_name || null,
      category_id: it.category_id || null, primary_unit: it.primary_unit,
      secondary_unit: u ? u.secondary : (it.secondary_unit || null),
      unit_conversion_ratio: u ? u.ratio : (num(it.unit_conversion_ratio) || 1),
      default_vendor_id: it.default_vendor_id || null, min_stock_level: item.min ?? null, max_stock_level: item.max ?? null,
      reorder_quantity: num(it.reorder_quantity) || 10, last_purchase_price: it.last_purchase_price ?? null,
      notes: it.notes || null, status: it.status || 'Active', branches: it.branches,
      convert_purchases: u?.convert || false, pack_unit: u?.packUnit || null, pack_quantity: u?.packQuantity || null, pack_size: u?.packSize || null,
      consumption_unit: u?.useUnit || null, consumption_factor: u?.useFactor || null, purchase_unit_none: u?.none || false
    };
  });

  const columns = `item_code, name, arabic_name, urdu_name, category_id, primary_unit, secondary_unit, unit_conversion_ratio,
    default_vendor_id, min_stock_level, max_stock_level, reorder_quantity, last_purchase_price, notes, status, branches,
    convert_purchases, pack_unit, pack_quantity, pack_size, consumption_unit, consumption_factor, purchase_unit_none`;
  const inserted = (await client.query(`
    INSERT INTO store_items (${columns})
    SELECT ${columns} FROM json_to_recordset($1::json) AS r(
      n INT, item_code TEXT, name TEXT, arabic_name TEXT, urdu_name TEXT, category_id INT, primary_unit TEXT, secondary_unit TEXT,
      unit_conversion_ratio NUMERIC, default_vendor_id INT, min_stock_level NUMERIC, max_stock_level NUMERIC, reorder_quantity NUMERIC,
      last_purchase_price NUMERIC, notes TEXT, status TEXT, branches JSONB, convert_purchases BOOLEAN, pack_unit TEXT, pack_quantity NUMERIC,
      pack_size NUMERIC, consumption_unit TEXT, consumption_factor NUMERIC, purchase_unit_none BOOLEAN)
    ORDER BY n RETURNING *`, [JSON.stringify(rows)])).rows;
  const byCode = new Map(inserted.map(r => [r.item_code, r]));
  const result = rows.map(r => byCode.get(r.item_code));

  // Stock rows in the active store locations of each item's branches
  const stores = (await client.query('SELECT id, branch FROM store_locations WHERE is_active = true')).rows;
  const stock = [];
  result.forEach((saved_, i) => {
    const { levels, branches } = items[i];
    for (const s of stores) {
      if (/^Branch [123]$/.test(s.branch) && !branches.includes(s.branch)) continue;
      const level = { min: levelOf(levels, s.branch, 'min', levels.item.min ?? null), max: levelOf(levels, s.branch, 'max', levels.item.max ?? null) };
      const error = orderError(level, ` in ${s.branch}`);
      if (error) throw fail(error);
      stock.push({ store_id: s.id, item_id: saved_.id, ...level });
    }
  });
  await client.query(`
    INSERT INTO store_inventory (store_id, item_id, current_stock, min_stock_level, max_stock_level)
    SELECT store_id, item_id, 0, min, max FROM json_to_recordset($1::json) AS r(store_id INT, item_id INT, min NUMERIC, max NUMERIC)
    ON CONFLICT (store_id, item_id) DO NOTHING`, [JSON.stringify(stock)]);
  return result;
}

module.exports = { MAX_NAME, MAX_CODE, checkItemUnits, unitList, nameKey, codeKey, lastNumber, nextItemCode, lockItemCreation, createItems };
