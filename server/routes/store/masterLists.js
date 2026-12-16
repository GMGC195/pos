// Standard restaurant categories and units: the one list that every install gets. Added by the
// server start and by the Hostinger migrations (see addMissingMasterLists in schema.js).

// [name, icon, names that mean the same]
const CATEGORIES = [
  ['Vegetables', 'Carrot', ['Vegetable', 'Vegetables & Fresh']],
  ['Fruits', 'Apple', ['Fruit']],
  ['Meat', 'Beef', ['Meats', 'Meat & Poultry']],
  ['Seafood', 'Fish', ['Fish', 'Fish & Seafood']],
  ['Dairy Products', 'Milk', ['Dairy']],
  ['Spices & Masala', 'Flame', ['Spices', 'Masala', 'Spices & Sauces']],
  ['Rice & Grains', 'Wheat', ['Rice', 'Grains']],
  ['Cooking Oil & Ghee', 'Droplet', ['Cooking Oil', 'Oil', 'Oil & Ghee']],
  ['Beverages', 'CupSoda', ['Beverage', 'Drinks']],
  ['Tea & Coffee', 'Coffee', ['Tea', 'Coffee']],
  ['Bakery Items', 'Croissant', ['Bakery']],
  ['Frozen Items', 'Snowflake', ['Frozen', 'Frozen Food']],
  ['Sauces & Condiments', 'Soup', ['Sauces', 'Condiments']],
  ['Dry Fruits & Nuts', 'Nut', ['Dry Fruits', 'Nuts']],
  ['Desserts & Sweets', 'Cake', ['Desserts', 'Sweets']],
  ['Disposable Items', 'Trash2', ['Disposable', 'Disposables']],
  ['Packaging Materials', 'Package', ['Packaging', 'Packaging Material']],
  ['Cleaning Supplies', 'Sparkles', ['Cleaning', 'Cleaning & Chemical']],
  ['Kitchen Supplies', 'Utensils', []],
  ['Kitchen Equipment', 'ChefHat', []],
  ['Maintenance & Repair', 'Wrench', ['Maintenance']],
  ['Stationery', 'PenTool', ['Stationary']],
  ['Staff Supplies', 'Users', []],
  ['Gas & Fuel', 'Fuel', ['Gas', 'Fuel']],
  ['Miscellaneous', 'MoreHorizontal', ['Other', 'Misc']]
];

// [code, name, codes / names that mean the same, sub-unit, how many sub-units make one]
// A unit has one sub-unit: MTR → MM (1000) is reached through CM.
const UNITS = [
  ['PCS', 'Pieces', ['PC', 'Piece', 'Pices']],
  ['KG', 'Kilogram', ['KGS', 'Kilograms', 'Kilo'], 'GM', 1000],
  ['GM', 'Gram', ['G', 'GMS', 'Grams'], 'MG', 1000],
  ['MG', 'Milligram', ['Milligrams']],
  ['TON', 'Metric Ton', ['TONNE', 'MT'], 'KG', 1000],
  ['LTR', 'Liter', ['L', 'LT', 'Litre', 'Liters'], 'ML', 1000],
  ['ML', 'Milliliter', ['Millilitre']],
  ['GAL', 'Gallon', ['Gallons']],
  ['MTR', 'Meter', ['M', 'Metre'], 'CM', 100],
  ['CM', 'Centimeter', ['Centimetre'], 'MM', 10],
  ['MM', 'Millimeter', ['Millimetre']],
  ['FT', 'Feet', ['Foot'], 'IN', 12],
  ['IN', 'Inch', ['Inches']],
  ['SQFT', 'Square Feet', ['Square Foot']],
  ['SQM', 'Square Meter', ['Square Metre']],
  ['BOX', 'Box', ['Boxes']],
  ['PACK', 'Pack', ['PKT', 'PK', 'Packet']],
  ['CTN', 'Carton', ['Cartons']],
  ['BAG', 'Bag', ['Bags']],
  ['ROLL', 'Roll', ['Rolls']],
  ['BTL', 'Bottle', ['Bottles']],
  ['CAN', 'Can', ['TIN', 'Cans']],
  ['JAR', 'Jar', ['Jars']],
  ['TUB', 'Tub', ['Tubs']],
  ['TRAY', 'Tray', ['Trays']],
  ['DOZEN', 'Dozen', ['DOZ', 'DZ'], 'PCS', 12],
  ['PAIR', 'Pair', ['Pairs']],
  ['SET', 'Set', ['Sets']],
  ['SACHET', 'Sachet', ['Sachets']],
  ['BUNDLE', 'Bundle', ['BDL', 'Bundles']]
];

const key = (v) => String(v || '').trim().toLowerCase().replace(/\s+/g, ' ');

// Two unit codes for the same measure (L / LTR, PKT / PACK)?
function sameMeaningUnit(a, b) {
  if (key(a) === key(b)) return true;
  return UNITS.some(([code, name, same]) => {
    const all = [code, name, ...same].map(key);
    return all.includes(key(a)) && all.includes(key(b));
  });
}

// Compare the lists with the saved records: { add, skip, flag } for each. Same name / code is
// skipped; a different name with the same meaning is flagged and never added.
function planMasterLists(existingCategories, existingUnits) {
  const plan = { categories: { add: [], skip: [], flag: [] }, units: { add: [], skip: [], flag: [] } };
  CATEGORIES.forEach(([name, icon, same], i) => {
    const row = { name, icon, sort_order: i + 1 };
    const names = existingCategories.map(c => c.name);
    const alike = names.find(n => same.some(s => key(s) === key(n)));
    if (names.some(n => key(n) === key(name))) plan.categories.skip.push(row);
    else if (alike) plan.categories.flag.push({ ...row, existing: alike });
    else plan.categories.add.push(row);
  });
  UNITS.forEach(([code, name, same, sub = null, factor = null]) => {
    const row = { code, name, sub_unit: sub, sub_unit_factor: factor };
    const alike = existingUnits.find(u => [name, ...same].some(s => key(s) === key(u.short_code) || key(s) === key(u.name)));
    if (existingUnits.some(u => key(u.short_code) === key(code))) plan.units.skip.push(row);
    else if (alike) plan.units.flag.push({ ...row, existing: `${alike.name} (${alike.short_code})` });
    else plan.units.add.push(row);
  });
  return plan;
}

// Add the missing records (inside the caller's transaction) and return the plan. Saved names,
// codes, ids and conversions are never changed; a conversion is added only to a unit that has
// none, and uses the saved code of the sub-unit (G when the store has G instead of GM).
async function addMasterLists(client) {
  await client.query('LOCK TABLE store_categories, store_units IN SHARE ROW EXCLUSIVE MODE');
  const cats = (await client.query('SELECT name FROM store_categories')).rows;
  const units = (await client.query('SELECT name, short_code FROM store_units')).rows;
  const plan = { ...planMasterLists(cats, units), conversions: [] };
  for (const c of plan.categories.add) {
    await client.query('INSERT INTO store_categories (name, icon, sort_order) VALUES ($1, $2, $3)', [c.name, c.icon, c.sort_order]);
  }
  for (const u of plan.units.add) {
    await client.query('INSERT INTO store_units (name, short_code, conversion_factor) VALUES ($1, $2, 1)', [u.name, u.code]);
  }
  const saved = (await client.query('SELECT id, name, short_code, sub_unit FROM store_units ORDER BY id')).rows;
  const find = (code) => saved.find(u => key(u.short_code) === key(code)) || saved.find(u => sameMeaningUnit(u.short_code, code));
  for (const [code, , , sub, factor] of UNITS) {
    const unit = sub && find(code);
    const child = sub && find(sub);
    if (!unit || !child || unit.sub_unit || unit.id === child.id) continue;
    await client.query('UPDATE store_units SET sub_unit = $1, sub_unit_factor = $2 WHERE id = $3', [child.short_code, factor, unit.id]);
    plan.conversions.push(`1 ${unit.short_code} = ${factor} ${child.short_code}`);
  }
  return plan;
}

module.exports = { CATEGORIES, UNITS, planMasterLists, addMasterLists, sameMeaningUnit };
