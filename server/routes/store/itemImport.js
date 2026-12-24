// Bulk import of store items: rows of the Excel / CSV template, or rows read by OCR.
//   POST /api/store/items/import/preview  checks every row and saves nothing
//   POST /api/store/items/import          checks again and saves all rows, or none of them
const express = require('express');
const pool = require('../../db');
const { requireStoreRoles, normalizeBranch, CANONICAL_BRANCHES } = require('../../middleware/storeAuth');
const { recordActivityLog } = require('../activityLogs');
const { requireAddItems } = require('./itemPermission');
const { CATEGORIES, sameMeaningUnit } = require('./masterLists');
const { num, r3, r4, sameUnit, fixedFactor } = require('./stockMath');
const { MAX_NAME, MAX_CODE, checkItemUnits, unitList, nameKey, codeKey, lastNumber, lockItemCreation, createItems } = require('./itemRecords');

const router = express.Router();
// Importing creates items: the "Allow User to Add Items" permission (Admin / Developer by default).
const ADMIN = requireAddItems;
const MAX_ROWS = 5000;
const NAMES = ['name', 'urdu_name', 'arabic_name'];

const clean = (v) => (v === null || v === undefined ? '' : String(v)).normalize('NFC').replace(/[​‎‏﻿]/g, '').replace(/\s+/g, ' ').trim();

/** 'en', 'ur' or 'ar' by the letters of a name; '' when it has no letters. */
function languageOf(text) {
  if (/[؀-ۿݐ-ݿﭐ-ﻼ]/.test(text)) return /[ٹڈڑںےۓہھگچپژکی]/.test(text) ? 'ur' : 'ar';
  return /\p{L}/u.test(text) ? 'en' : '';
}

/** A number of a sheet: 1,250 and Arabic digits are read; null when empty, NaN when it is not one. */
function readNumber(raw) {
  let t = clean(raw).replace(/[٠-٩]/g, d => d.charCodeAt(0) - 0x660).replace(/[۰-۹]/g, d => d.charCodeAt(0) - 0x6F0).replace(/٫/g, '.').replace(/٬/g, ',');
  if (!t) return null;
  if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(t)) t = t.replace(/,/g, '');
  return /^\d+(\.\d+)?$|^\.\d+$/.test(t) ? Number(t) : NaN;
}

const findUnit = (units, text) => units.find(u => sameUnit(u.short_code, text)) || units.find(u => sameUnit(u.name, text))
  || units.find(u => sameMeaningUnit(u.short_code, text));

// The saved category with this name, or with a name that means the same (Vegetable → Vegetables).
function findCategory(categories, text) {
  const same = (name) => categories.find(c => nameKey(c.name) === nameKey(name));
  const group = CATEGORIES.find(([name, , others]) => [name, ...others].some(n => nameKey(n) === nameKey(text)));
  return same(text) || (group && [group[0], ...group[2]].map(same).find(Boolean));
}

async function loadLists(db) {
  const units = await unitList(db);
  const categories = (await db.query('SELECT id, name FROM store_categories ORDER BY sort_order, id')).rows;
  const items = (await db.query('SELECT item_code, name, urdu_name, arabic_name, status FROM store_items')).rows;
  return { units, categories, items, last: await lastNumber(db) };
}

/**
 * Check the rows against the saved lists and against each other. Each result has the cleaned
 * `values`, the `errors` [{ field, message, fix }], `notes`, and the `record` for createItems
 * (null when there is an error). row.auto lists names that were translated, not given.
 */
function checkRows(lists, rows) {
  const codes = new Map(lists.items.map(i => [codeKey(i.item_code), `item ${i.name} (${i.item_code})`]));
  const names = Object.fromEntries(NAMES.map(f => [f, new Map(lists.items.filter(i => i.status !== 'Archived' && i[f]).map(i => [nameKey(i[f]), `${i.name} (${i.item_code})`]))]));
  const results = rows.map((row, i) => {
    const v = Object.fromEntries(['item_code', ...NAMES, 'category', 'primary_unit', 'secondary_unit', 'conversion_ratio', 'min_stock', 'max_stock', 'branches', 'status']
      .map(f => [f, clean(row?.[f])]));
    const auto = Array.isArray(row?.auto) ? row.auto.filter(f => NAMES.includes(f)) : [];
    const errors = [];
    const notes = [];
    const bad = (field, message, fix) => errors.push({ field, message, fix });
    const rowNo = num(row?.row_no) || i + 1;

    // A name in the wrong language column is moved when its own column is empty
    const move = (from, to, label) => { if (!v[to]) { v[to] = v[from]; v[from] = ''; notes.push(`The name was moved to the ${label} column.`); } };
    if (v.name && ['ur', 'ar'].includes(languageOf(v.name))) {
      if (languageOf(v.name) === 'ur') move('name', 'urdu_name', 'Urdu'); else move('name', 'arabic_name', 'Arabic');
    }
    for (const f of ['urdu_name', 'arabic_name']) if (v[f] && languageOf(v[f]) === 'en') move(f, 'name', 'English');
    if (!NAMES.some(f => v[f])) bad('name', 'The item has no name.', 'Enter the name in English, Urdu or Arabic.');
    for (const f of NAMES) if (v[f].length > MAX_NAME) bad(f, `The name is longer than ${MAX_NAME} characters.`, 'Shorten the name.');

    const where = `row ${rowNo}`;
    if (v.item_code) {
      const other = codes.get(codeKey(v.item_code));
      if (other) bad('item_code', `Item Code ${v.item_code} is already used by ${other}.`, 'Use another code, or leave it empty for an automatic one.');
      else codes.set(codeKey(v.item_code), where);
      if (v.item_code.length > MAX_CODE) bad('item_code', `The code is longer than ${MAX_CODE} characters.`, 'Shorten the code.');
    }
    const twin = NAMES.map(f => v[f] && (f === 'name' || !auto.includes(f)) && names[f].get(nameKey(v[f]))).find(Boolean);
    if (twin) bad('name', `This item already exists: ${twin}.`, 'Remove the row, or change the name if it is another item.');
    for (const f of NAMES) if (v[f] && !names[f].has(nameKey(v[f]))) names[f].set(nameKey(v[f]), where);

    const category = v.category && findCategory(lists.categories, v.category);
    if (!v.category) bad('category', 'The category is empty.', 'Choose one of the saved categories.');
    else if (!category) bad('category', `Category "${v.category}" does not exist.`, 'Choose one of the saved categories, or add it in Store Settings first.');
    else v.category = category.name;

    const unit = v.primary_unit && findUnit(lists.units, v.primary_unit);
    if (!v.primary_unit) bad('primary_unit', 'The primary unit is empty.', 'Choose one of the saved units.');
    else if (!unit) bad('primary_unit', `Unit "${v.primary_unit}" does not exist.`, 'Choose one of the saved units, or add it in Store Settings first.');
    else v.primary_unit = unit.short_code;

    const ratio = readNumber(v.conversion_ratio);
    if (Number.isNaN(ratio) || ratio === 0) bad('conversion_ratio', `Conversion Ratio "${v.conversion_ratio}" is not a number above 0.`, 'Enter how many primary units are in one secondary unit.');
    const second = v.secondary_unit && findUnit(lists.units, v.secondary_unit);
    let units = null;
    if (v.secondary_unit && !second) bad('secondary_unit', `Unit "${v.secondary_unit}" does not exist.`, 'Choose one of the saved units, or leave it empty.');
    else if (second && unit) {
      v.secondary_unit = second.short_code;
      if (sameUnit(second.short_code, unit.short_code)) bad('secondary_unit', 'The secondary unit is the same as the primary unit.', 'Leave Secondary Unit and Conversion Ratio empty.');
      else {
        const fixed = fixedFactor(lists.units, second.short_code, unit.short_code);
        if (fixed && ratio && r4(fixed) !== r4(ratio)) bad('conversion_ratio', `1 ${second.short_code} is always ${r4(fixed)} ${unit.short_code}, not ${ratio}.`, `Enter ${r4(fixed)}, or leave it empty.`);
        else if (!fixed && ratio === null) bad('conversion_ratio', 'The conversion ratio is empty.', `Enter how many ${unit.short_code} are in one ${second.short_code}.`);
        else if (!Number.isNaN(ratio) && ratio !== 0) {
          units = checkItemUnits(lists.units, { convert_purchases: true, secondary_unit: second.short_code, unit_conversion_ratio: ratio }, unit.short_code);
          if (units.error) bad('secondary_unit', units.error, 'Correct the secondary unit and its ratio.');
          else v.conversion_ratio = String(units.ratio);
        }
      }
    } else if (!v.secondary_unit && ratio !== null && !Number.isNaN(ratio) && ratio !== 1) {
      bad('secondary_unit', 'There is a conversion ratio but no secondary unit.', 'Enter the secondary unit, or leave both empty.');
    }

    const level = { min: readNumber(v.min_stock), max: readNumber(v.max_stock) };
    for (const [key, field, label] of [['min', 'min_stock', 'Minimum Stock'], ['max', 'max_stock', 'Maximum Stock']]) {
      if (Number.isNaN(level[key]) || level[key] >= 1e9) bad(field, `${label} "${v[field]}" is not a number of 0 or more.`, 'Enter a number, or leave it empty.');
      else if (level[key] !== null) { level[key] = r3(level[key]); v[field] = String(level[key]); }
    }
    if (level.min > level.max && level.max !== null) bad('min_stock', `Minimum Stock (${level.min}) is more than Maximum Stock (${level.max}).`, 'Minimum Stock must be at most Maximum Stock.');

    let branches = [...CANONICAL_BRANCHES];
    if (v.branches && !/^all( branches)?$/i.test(v.branches)) {
      const list = v.branches.split(/[,;|/&+\n،]+/).map(b => b.trim()).filter(Boolean);
      const unknown = list.filter(b => !CANONICAL_BRANCHES.includes(normalizeBranch(b)));
      if (unknown.length > 0 || list.length === 0) bad('branches', `Branch "${unknown.join(', ') || v.branches}" does not exist.`, `Use ${CANONICAL_BRANCHES.join(', ')} with commas, or leave it empty for all branches.`);
      else branches = CANONICAL_BRANCHES.filter(b => list.some(x => normalizeBranch(x) === b));
    }

    const status = { '': 'Active', enabled: 'Active', disabled: 'Inactive' }[v.status.toLowerCase()];
    if (!status) bad('status', `Status "${v.status}" is not valid.`, 'Use Enabled or Disabled, or leave it empty for Enabled.');
    const missing = NAMES.filter(f => !v[f]);
    return {
      row_no: rowNo, values: v, auto, errors, notes, missing_names: errors.some(e => e.field === 'name') ? [] : missing, branches,
      status: status === 'Inactive' ? 'Disabled' : 'Enabled',
      record: errors.length > 0 ? null : {
        item_code: v.item_code, name: v.name || v.urdu_name || v.arabic_name, urdu_name: v.urdu_name, arabic_name: v.arabic_name,
        category_id: category.id, primary_unit: unit.short_code, units, branches, status,
        levels: { all: level, branches: {}, item: level }
      }
    };
  });
  // Automatic codes only after every code typed in the file is known
  let { last } = lists;
  for (const r of results) {
    if (!r.record) continue;
    if (!r.values.name) r.notes.push('There is no English name yet: the name above is used until you add one.');
    if (r.values.item_code) continue;
    do { last += 1; } while (codes.has(`str-${last}`));
    r.generated_code = `STR-${last}`;
  }
  return results;
}

const answer = (results) => ({
  total: results.length, valid: results.filter(r => r.record).length, invalid: results.filter(r => !r.record).length,
  rows: results.map(({ record, ...r }) => ({ ...r, valid: !!record }))
});
const rowsOf = (req) => {
  const { rows } = req.body || {};
  if (!Array.isArray(rows) || rows.length === 0) return { error: 'The file has no item rows.' };
  if (rows.length > MAX_ROWS) return { error: `At most ${MAX_ROWS} items can be imported at a time. Split the file.` };
  return { rows };
};

router.post('/preview', ADMIN, async (req, res) => {
  const { rows, error } = rowsOf(req);
  if (error) return res.status(400).json({ error });
  try {
    return res.json(answer(checkRows(await loadLists(pool), rows)));
  } catch (err) {
    console.error('Error checking an item import:', err);
    return res.status(500).json({ error: 'The rows could not be checked' });
  }
});

router.post('/', ADMIN, async (req, res) => {
  const { rows, error } = rowsOf(req);
  if (error) return res.status(400).json({ error });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await lockItemCreation(client);
    const results = checkRows(await loadLists(client), rows);
    if (results.some(r => !r.record)) {
      await client.query('ROLLBACK');
      const first = results.find(r => !r.record);
      return res.status(409).json({ ...answer(results), error: `Nothing was saved. Row ${first.row_no}: ${first.errors[0].message}` });
    }
    const items = await createItems(client, results.map(r => r.record));
    const user = req.user?.username || 'Admin';
    await recordActivityLog(client, {
      module: 'Store', action: 'ITEMS_IMPORTED', entity_id: items[0].id, entity_name: `${items.length} items`,
      description: `Imported ${items.length} item(s): ${items.slice(0, 5).map(i => i.item_code).join(', ')}${items.length > 5 ? ', …' : ''}`, performed_by: user, branch: 'All'
    });
    await client.query('COMMIT');
    return res.status(201).json({ success: true, count: items.length, items: items.map(i => ({ id: i.id, item_code: i.item_code, name: i.name })) });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    if (!err.status) console.error('Error importing items:', err);
    return res.status(err.status || 500).json({ error: err.status ? err.message : 'The items could not be imported. Nothing was saved.' });
  } finally {
    client.release();
  }
});

module.exports = { router, checkRows, languageOf, readNumber, findUnit, clean };
