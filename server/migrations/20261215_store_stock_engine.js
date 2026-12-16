// Store stock engine (safe to run more than once; adds and widens columns only, deletes nothing):
//   store_stock_entry_items: covered_history_id, surplus_stock, manual_received, previous_manual
//   store_purchase_items:    previous_quantity (filled in from the stock history)
//   per-item price columns:  2 → 4 decimals
//   purchases, purchase lines, supplier transactions: saved supplier / item name, link may be empty
//   store_purchase_attachments: invoice pictures and PDFs of a purchase (new table)
//   store_stock_entry_drafts: unsaved rows of a counting sheet, per user (new table)
//   store_stock_history.price_confirmed: the price of a delivery was entered by the user
//   store_items, store_inventory: max_stock_level (maximum stock, also per branch)
//   purchases and stock history: request_key (the same save is never recorded twice)
//   items and purchase lines: purchase / pack / consumption units (off for existing items)
// Current stock, entries, purchases and history quantities are not changed.
//
// The server also applies this on start-up (routes/store/schema.js). To apply it up front:
//   cd server && npm run migrate:store-stock
const pool = require('../db');
const { STORE_UPDATE_2026_12_SQL, STORE_STOCK_ENGINE_SQL, STORE_DEVELOPER_SQL, STORE_UNIT_CONVERSION_SQL, STORE_PURCHASE_FILES_SQL, STORE_COUNT_DRAFTS_SQL, STORE_RECEIPT_PRICES_SQL, STORE_STOCK_LEVELS_SQL } = require('../routes/store/schema');

async function run() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(STORE_UPDATE_2026_12_SQL);
    await client.query(STORE_STOCK_ENGINE_SQL);
    await client.query(STORE_DEVELOPER_SQL);
    await client.query(STORE_UNIT_CONVERSION_SQL);
    await client.query(STORE_PURCHASE_FILES_SQL);
    await client.query(STORE_COUNT_DRAFTS_SQL);
    await client.query(STORE_RECEIPT_PRICES_SQL);
    await client.query(STORE_STOCK_LEVELS_SQL);
    await client.query('COMMIT');
    console.log('Store stock engine migration completed.');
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
