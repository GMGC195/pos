// Standard Store Management categories (25), units (30) and fixed conversions (8).
// Adds only what is missing; saved names, codes, ids, conversions, items and stock are never
// changed. Records with another name but the same meaning (Dairy / Dairy Products, G / GM) are
// reported, not added. Safe to run any number of times, on new and existing databases.
//   npm run preview:store-lists    show what would be added (changes nothing)
//   npm run migrate:store-lists    create / update the store tables and add the missing records
// "npm run migrate:hostinger" includes this step, and the server does it once when it starts.
const pool = require('../db');
const { planMasterLists } = require('../routes/store/masterLists');
const { migrateStore, describeMasterLists } = require('../routes/store/schema');

async function preview() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN READ ONLY');
    const has = (await client.query("SELECT to_regclass('store_categories') IS NOT NULL AND to_regclass('store_units') IS NOT NULL AS ok")).rows[0].ok;
    const cats = has ? (await client.query('SELECT name FROM store_categories')).rows : [];
    const units = has ? (await client.query('SELECT name, short_code FROM store_units')).rows : [];
    await client.query('ROLLBACK');
    return planMasterLists(cats, units);
  } finally {
    client.release();
  }
}

async function run() {
  const apply = process.argv.includes('--apply');
  try {
    const plan = apply ? await migrateStore() : await preview();
    console.log(describeMasterLists(plan, apply ? 'added' : 'to add').join('\n'));
    if (!apply) console.log('Preview only: nothing was changed.');
  } catch (err) {
    console.error('Store lists were not added:', err.message);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

run();
