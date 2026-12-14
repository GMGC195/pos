// Store Management updates, December 2026 (safe to run more than once; adds only, deletes nothing):
//   1. Units: store_units.sub_unit + sub_unit_factor (e.g. KG → G, 1 KG = 1000 G).
//      KG→G and L→ML are filled in only where no sub-unit is set yet.
//   2. Suppliers: store_vendors.branches (JSONB list of branches the supplier serves).
//      Existing suppliers get all three branches, so nothing disappears from any dropdown.
//   3. Items: store_items.branches (same default) and store_items.urdu_name.
//   4. Items ↔ POS menu items: new link table store_item_menu_items.
//   5. Stock ledger: store_stock_entry_items.stock_applied / applied_at (a count moves the stock
//      once; edits move it by the difference). Rows of entries already Submitted / Reopened were
//      applied by the old submit and are marked applied, once. Drafts are applied when next saved.
//   6. Month-wise stock: store_stock_history.business_date (invoice / entry / adjustment date),
//      filled in for existing history rows.
// Existing inventory, purchase, stock entry and branch data are not touched.
// Purchases "Payment Done", Stock History items and the Admin Switch View need no schema change.
//
// The server also applies this on start-up (routes/store/schema.js); this script lets you
// apply it up front. Hostinger (SSH / terminal):
//   cd server && npm run migrate:store-2026-12
//   (or: node migrations/20261215_store_management_updates.js)
const pool = require('../db');
const { STORE_UPDATE_2026_12_SQL } = require('../routes/store/schema');

async function run() {
  const client = await pool.connect();
  try {
    const existing = await client.query(`
      SELECT table_name FROM information_schema.tables
      WHERE table_schema = current_schema()
        AND table_name IN ('store_units', 'store_vendors', 'store_items', 'items')
    `);
    const have = new Set(existing.rows.map(r => r.table_name));
    const missing = ['store_units', 'store_vendors', 'store_items', 'items'].filter(t => !have.has(t));
    if (missing.length > 0) {
      console.error(`Missing table(s): ${missing.join(', ')}.`);
      console.error('Start the server once (it creates the Store Management schema), then run this again.');
      process.exitCode = 1;
      return;
    }

    await client.query('BEGIN');
    await client.query(STORE_UPDATE_2026_12_SQL);
    await client.query('COMMIT');

    const check = await client.query(`
      SELECT
        (SELECT COUNT(*) FROM store_units WHERE sub_unit IS NOT NULL)::int AS units_with_sub_unit,
        (SELECT COUNT(*) FROM store_vendors)::int AS vendors,
        (SELECT COUNT(*) FROM store_items)::int AS items,
        (SELECT COUNT(*) FROM store_item_menu_items)::int AS menu_links,
        (SELECT COUNT(*) FROM store_stock_entry_items WHERE stock_applied)::int AS applied_rows,
        (SELECT COUNT(*) FROM store_stock_history WHERE business_date IS NULL)::int AS undated_history
    `);
    const c = check.rows[0];
    console.log('✓ store_units.sub_unit / sub_unit_factor present (' + c.units_with_sub_unit + ' unit(s) with a sub-unit)');
    console.log('✓ store_vendors.branches present (' + c.vendors + ' supplier(s))');
    console.log('✓ store_items.branches / urdu_name present (' + c.items + ' item(s))');
    console.log('✓ store_item_menu_items present (' + c.menu_links + ' link(s))');
    console.log('✓ stock ledger columns present (' + c.applied_rows + ' submitted count row(s) marked applied)');
    console.log('✓ store_stock_history.business_date present (' + c.undated_history + ' row(s) without a date)');
    console.log('Migration completed successfully.');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Migration failed (nothing was changed):', err.message);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

run();
