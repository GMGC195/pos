const pool = require('../../db');
const { addMasterLists } = require('./masterLists');
const { USERS_ADD_ITEMS_SQL } = require('./itemPermission');

let schemaEnsured = false;
let schemaError = null;

// Units with a Sub-Unit (1 KG = 1000 G), branch assignments for suppliers and store items
// (all three branches by default, so existing rows stay visible everywhere), Urdu names,
// store item ↔ POS menu item links. Purchases already carry payment_status and the vendor
// ledger (store_vendor_transactions / current_balance), and stock-entry drafts use the
// existing Draft status, so neither needs a schema change.
const STORE_UPDATE_2026_12_SQL = `
  ALTER TABLE store_units ADD COLUMN IF NOT EXISTS sub_unit VARCHAR(50);
  ALTER TABLE store_units ADD COLUMN IF NOT EXISTS sub_unit_factor NUMERIC(14,4);
  UPDATE store_units SET sub_unit = 'G', sub_unit_factor = 1000
    WHERE UPPER(short_code) = 'KG' AND sub_unit IS NULL
      AND EXISTS (SELECT 1 FROM store_units g WHERE UPPER(g.short_code) = 'G');
  UPDATE store_units SET sub_unit = 'ML', sub_unit_factor = 1000
    WHERE UPPER(short_code) = 'L' AND sub_unit IS NULL
      AND EXISTS (SELECT 1 FROM store_units m WHERE UPPER(m.short_code) = 'ML');

  ALTER TABLE store_vendors ADD COLUMN IF NOT EXISTS branches JSONB NOT NULL
    DEFAULT '["Branch 1","Branch 2","Branch 3"]'::jsonb;

  ALTER TABLE store_items ADD COLUMN IF NOT EXISTS branches JSONB NOT NULL
    DEFAULT '["Branch 1","Branch 2","Branch 3"]'::jsonb;
  ALTER TABLE store_items ADD COLUMN IF NOT EXISTS urdu_name VARCHAR(200);

  CREATE TABLE IF NOT EXISTS store_item_menu_items (
    id SERIAL PRIMARY KEY,
    store_item_id INTEGER NOT NULL REFERENCES store_items(id) ON DELETE CASCADE,
    menu_item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE (store_item_id, menu_item_id)
  );
  CREATE INDEX IF NOT EXISTS idx_store_item_menu_items_menu ON store_item_menu_items(menu_item_id);

  -- Stock ledger: a stock-count row moves the inventory once (stock_applied), edits move it
  -- by the difference only. Rows of entries already Submitted / Reopened were applied by
  -- the old submit, so they are marked applied once, when the column is first added.
  DO $stock$
  BEGIN
    IF NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = 'store_stock_entry_items' AND column_name = 'stock_applied'
    ) THEN
      ALTER TABLE store_stock_entry_items ADD COLUMN stock_applied BOOLEAN NOT NULL DEFAULT FALSE;
      ALTER TABLE store_stock_entry_items ADD COLUMN IF NOT EXISTS applied_at TIMESTAMPTZ;
      UPDATE store_stock_entry_items sei
      SET stock_applied = TRUE, applied_at = COALESCE(se.submitted_at, se.updated_at, se.created_at)
      FROM store_stock_entries se
      WHERE se.id = sei.entry_id AND se.status IN ('Submitted', 'Reopened');
    END IF;
  END
  $stock$;
  ALTER TABLE store_stock_entry_items ADD COLUMN IF NOT EXISTS applied_at TIMESTAMPTZ;

  -- Month-wise stock: the business date of every stock movement.
  ALTER TABLE store_stock_history ADD COLUMN IF NOT EXISTS business_date DATE;
  UPDATE store_stock_history sh SET business_date = p.invoice_date
    FROM store_purchases p
    WHERE sh.business_date IS NULL AND sh.movement_type = 'PURCHASE_RECEIPT' AND p.purchase_number = sh.reference_id;
  UPDATE store_stock_history sh SET business_date = se.entry_date
    FROM store_stock_entries se
    WHERE sh.business_date IS NULL AND sh.movement_type = 'SHIFT_CONSUMPTION' AND se.entry_number = sh.reference_id;
  UPDATE store_stock_history SET business_date = (created_at AT TIME ZONE 'Asia/Riyadh')::date
    WHERE business_date IS NULL;
  CREATE INDEX IF NOT EXISTS idx_store_stock_history_store_item ON store_stock_history(store_id, item_id);
`;

// Stock engine: what each count included (covered_history_id), surplus / manual figures, the
// quantity before each purchase line, and 4-decimal prices. Adds and widens only.
const STORE_STOCK_ENGINE_SQL = `
  ALTER TABLE store_stock_entry_items ADD COLUMN IF NOT EXISTS covered_history_id BIGINT;
  ALTER TABLE store_stock_entry_items ADD COLUMN IF NOT EXISTS surplus_stock NUMERIC(12,3) NOT NULL DEFAULT 0;
  ALTER TABLE store_stock_entry_items ADD COLUMN IF NOT EXISTS manual_received NUMERIC(12,3) NOT NULL DEFAULT 0;
  ALTER TABLE store_stock_entry_items ADD COLUMN IF NOT EXISTS previous_manual BOOLEAN NOT NULL DEFAULT FALSE;
  ALTER TABLE store_purchase_items ADD COLUMN IF NOT EXISTS previous_quantity NUMERIC(12,3);
  -- An edit / delete of a receipt is a row of its own that points to the receipt's row.
  ALTER TABLE store_stock_history ADD COLUMN IF NOT EXISTS origin_id BIGINT;

  -- Existing counts included everything recorded up to the moment they were saved.
  UPDATE store_stock_entry_items sei
  SET covered_history_id = COALESCE((
    SELECT MAX(sh.id) FROM store_stock_history sh
    WHERE sh.store_id = se.store_id AND sh.item_id = sei.item_id AND sh.created_at <= sei.applied_at), 0)
  FROM store_stock_entries se
  WHERE se.id = sei.entry_id AND sei.stock_applied = TRUE AND sei.applied_at IS NOT NULL
    AND sei.covered_history_id IS NULL;

  -- Existing purchases: the quantity before each line is in its history row.
  UPDATE store_purchase_items pi
  SET previous_quantity = h.stock_before
  FROM store_purchases p, (
    SELECT store_id, item_id, reference_id, MIN(stock_before) AS stock_before
    FROM store_stock_history WHERE movement_type = 'PURCHASE_RECEIPT'
    GROUP BY store_id, item_id, reference_id
  ) h
  WHERE p.id = pi.purchase_id AND p.status = 'Received' AND pi.previous_quantity IS NULL
    AND h.store_id = p.store_id AND h.item_id = pi.item_id AND h.reference_id = p.purchase_number;

  -- Per-item prices keep 4 decimals (100 / 3 = 33.3333), so totals are not distorted.
  DO $prices$
  DECLARE c RECORD;
  BEGIN
    FOR c IN
      SELECT table_name, column_name FROM information_schema.columns
      WHERE table_schema = current_schema() AND numeric_scale = 2
        AND (table_name::text, column_name::text) IN (
          ('store_purchase_items', 'unit_price'), ('store_stock_history', 'unit_price'),
          ('store_stock_entry_items', 'unit_cost'), ('store_items', 'last_purchase_price'),
          ('store_vendor_items', 'last_quoted_price'))
    LOOP
      EXECUTE format('ALTER TABLE %I ALTER COLUMN %I TYPE NUMERIC(14,4)', c.table_name, c.column_name);
    END LOOP;
  END
  $prices$;
`;

// The store of each branch, as created on a new install.
const DEFAULT_STORES_SQL = `
  INSERT INTO store_locations (name, branch, code, store_type, description) VALUES
    ('Branch 1 Main Store', 'Branch 1', 'STR-B1-MAIN', 'Branch Store', 'Primary store for Branch 1'),
    ('Branch 2 Main Store', 'Branch 2', 'STR-B2-MAIN', 'Branch Store', 'Primary store for Branch 2'),
    ('Branch 3 Main Store', 'Branch 3', 'STR-B3-MAIN', 'Branch Store', 'Primary store for Branch 3'),
    ('Central Kitchen Main Store', 'Central Kitchen', 'STR-CK-MAIN', 'Central Store', 'Central Kitchen primary bulk store')
  ON CONFLICT (code) DO NOTHING;
`;

// Set by a full reset (developer.js): the default categories and units are not added again.
const DEFAULTS_CLEARED_KEY = 'defaults_cleared';
// Set once the standard categories and units have been added to this database.
const MASTER_LISTS_KEY = 'standard_lists_2026_12';

// Developer Settings: suppliers and items can be deleted while received purchases keep their
// names. Adds columns and allows an empty link only.
const STORE_DEVELOPER_SQL = `
  ALTER TABLE store_purchases ADD COLUMN IF NOT EXISTS vendor_name VARCHAR(200);
  ALTER TABLE store_vendor_transactions ADD COLUMN IF NOT EXISTS vendor_name VARCHAR(200);
  ALTER TABLE store_purchase_items ADD COLUMN IF NOT EXISTS item_name VARCHAR(200);
  ALTER TABLE store_purchase_items ADD COLUMN IF NOT EXISTS item_code VARCHAR(50);
  ALTER TABLE store_purchases ALTER COLUMN vendor_id DROP NOT NULL;
  ALTER TABLE store_vendor_transactions ALTER COLUMN vendor_id DROP NOT NULL;
  ALTER TABLE store_purchase_items ALTER COLUMN item_id DROP NOT NULL;
`;

// Item-wise unit conversions. Items: secondary_unit × unit_conversion_ratio (existing columns)
// is the purchase unit, used only when convert_purchases is on (off for every existing item);
// pack_* is the optional step in between (1 CTN = 12 BTL, 1 BTL = 1 LTR).
// purchase_unit_none: the item has no purchase unit to show (otherwise: same as the stock unit).
// Purchase lines: quantity stays in the stock unit, purchase_* keeps what was bought.
// Minimum stock and cost price are optional: empty is NULL, never an assumed 5 or 0. Only the
// column defaults are dropped, saved values are not changed.
// Invoice pictures and PDFs of a purchase (the files are in server/uploads/store-invoices), and
// the key that stops one save from being recorded twice when it is sent again.
const STORE_PURCHASE_FILES_SQL = `
  CREATE TABLE IF NOT EXISTS store_purchase_attachments (
    id SERIAL PRIMARY KEY,
    purchase_id INTEGER NOT NULL REFERENCES store_purchases(id) ON DELETE CASCADE,
    file_name VARCHAR(255) NOT NULL,
    stored_name VARCHAR(120) UNIQUE NOT NULL,
    mime_type VARCHAR(100) NOT NULL,
    size_bytes INTEGER NOT NULL DEFAULT 0,
    uploaded_by_name VARCHAR(150),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS idx_store_pa_purchase ON store_purchase_attachments(purchase_id);
  ALTER TABLE store_purchases ADD COLUMN IF NOT EXISTS request_key VARCHAR(80);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_store_pur_request_key ON store_purchases(request_key) WHERE request_key IS NOT NULL;
  ALTER TABLE store_stock_history ADD COLUMN IF NOT EXISTS request_key VARCHAR(80);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_store_sh_request_key ON store_stock_history(request_key) WHERE request_key IS NOT NULL;
`;

// What a user typed on a counting sheet and has not saved yet, and where they stopped. It never
// counts as stock; saved rows are in store_stock_entry_items.
const STORE_COUNT_DRAFTS_SQL = `
  CREATE TABLE IF NOT EXISTS store_stock_entry_drafts (
    id SERIAL PRIMARY KEY,
    store_id INTEGER NOT NULL REFERENCES store_locations(id) ON DELETE CASCADE,
    entry_date DATE NOT NULL,
    shift VARCHAR(20) NOT NULL,
    user_name VARCHAR(150) NOT NULL,
    data JSONB NOT NULL,
    unfinished BOOLEAN NOT NULL DEFAULT TRUE,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (store_id, entry_date, shift, user_name)
  );
`;

// A delivery without a purchase invoice whose price was entered and confirmed by the user. Older
// ones only carry a copied price, so they are never used as price history.
const STORE_RECEIPT_PRICES_SQL = `
  ALTER TABLE store_stock_history ADD COLUMN IF NOT EXISTS price_confirmed BOOLEAN NOT NULL DEFAULT FALSE;
  CREATE INDEX IF NOT EXISTS idx_store_sh_origin ON store_stock_history(origin_id) WHERE origin_id IS NOT NULL;
`;

// Maximum stock next to the minimum: per branch on store_inventory, the default on store_items.
const STORE_STOCK_LEVELS_SQL = `
  ALTER TABLE store_items ADD COLUMN IF NOT EXISTS max_stock_level NUMERIC(12,3);
  ALTER TABLE store_inventory ADD COLUMN IF NOT EXISTS max_stock_level NUMERIC(12,3);
`;

const STORE_UNIT_CONVERSION_SQL = `
  ALTER TABLE store_units ADD COLUMN IF NOT EXISTS sub_unit VARCHAR(50);
  ALTER TABLE store_units ADD COLUMN IF NOT EXISTS sub_unit_factor NUMERIC(14,4);
  ALTER TABLE store_items ADD COLUMN IF NOT EXISTS convert_purchases BOOLEAN NOT NULL DEFAULT FALSE;
  ALTER TABLE store_items ADD COLUMN IF NOT EXISTS purchase_unit_none BOOLEAN NOT NULL DEFAULT FALSE;
  ALTER TABLE store_items ADD COLUMN IF NOT EXISTS pack_unit VARCHAR(50);
  ALTER TABLE store_items ADD COLUMN IF NOT EXISTS pack_quantity NUMERIC(12,4);
  ALTER TABLE store_items ADD COLUMN IF NOT EXISTS pack_size NUMERIC(12,4);
  ALTER TABLE store_items ADD COLUMN IF NOT EXISTS consumption_unit VARCHAR(50);
  ALTER TABLE store_items ADD COLUMN IF NOT EXISTS consumption_factor NUMERIC(16,4);
  ALTER TABLE store_purchase_items ADD COLUMN IF NOT EXISTS purchase_unit VARCHAR(50);
  ALTER TABLE store_purchase_items ADD COLUMN IF NOT EXISTS purchase_quantity NUMERIC(14,4);
  ALTER TABLE store_purchase_items ADD COLUMN IF NOT EXISTS purchase_factor NUMERIC(12,4);
  ALTER TABLE store_items ALTER COLUMN min_stock_level DROP DEFAULT;
  ALTER TABLE store_items ALTER COLUMN last_purchase_price DROP DEFAULT;
  ALTER TABLE store_inventory ALTER COLUMN min_stock_level DROP DEFAULT;
`;

// One check at a time: the start-up call and the first requests share it, so two runs can
// never deadlock each other. A failed check is tried again on the next request.
let running = null;
function ensureStoreManagementSchema() {
  if (schemaEnsured) return Promise.resolve();
  if (!running) running = verifySchema().finally(() => { running = null; });
  return running;
}

// Adds the missing standard categories, units and conversions in one transaction, and notes it.
// The server start does this once per database (onlyOnce), so a record that is deleted later is
// not added again by a restart, and never after a full reset. The migrations always check.
async function addMissingMasterLists({ onlyOnce = false } = {}) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (onlyOnce) {
      const done = await client.query('SELECT 1 FROM store_settings WHERE key = ANY($1::text[])', [[DEFAULTS_CLEARED_KEY, MASTER_LISTS_KEY]]);
      if (done.rows.length > 0) {
        await client.query('ROLLBACK');
        return null;
      }
    }
    const plan = await addMasterLists(client);
    await client.query(
      `INSERT INTO store_settings (key, value, description) VALUES ($1, 'true'::jsonb, 'Standard categories, units and conversions were added')
       ON CONFLICT (key) DO NOTHING`,
      [MASTER_LISTS_KEY]
    );
    await client.query('COMMIT');
    return plan;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// For the migration scripts: create / update the Store Management tables, add the missing
// records, and stop with the real error if anything fails.
async function migrateStore() {
  schemaError = null;
  await verifySchema({ addLists: false });
  if (schemaError) throw schemaError;
  return addMissingMasterLists();
}

/** Lines that describe what addMissingMasterLists did (or would do). */
function describeMasterLists(plan, verb = 'added') {
  const lines = ['categories', 'units'].flatMap(kind => [
    `${kind}: ${plan[kind].add.length} ${verb}, ${plan[kind].skip.length} already there, ${plan[kind].flag.length} to review`,
    ...plan[kind].flag.map(f => `  review: "${f.name}" was not added, the store already has "${f.existing}"`)
  ]);
  if (plan.conversions) lines.push(`conversions: ${plan.conversions.length} added`, ...plan.conversions.map(c => `  ${c}`));
  return lines;
}

async function verifySchema({ addLists = true } = {}) {
  try {
    // 1. Core Tables
    await pool.query(`
      CREATE TABLE IF NOT EXISTS store_locations (
        id SERIAL PRIMARY KEY,
        name VARCHAR(100) NOT NULL,
        branch VARCHAR(100) NOT NULL,
        code VARCHAR(50) UNIQUE,
        store_type VARCHAR(50) DEFAULT 'Branch Store',
        description TEXT,
        is_active BOOLEAN DEFAULT TRUE,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_store_loc_branch ON store_locations(branch);

      CREATE TABLE IF NOT EXISTS store_categories (
        id SERIAL PRIMARY KEY,
        name VARCHAR(100) UNIQUE NOT NULL,
        description TEXT,
        icon VARCHAR(50) DEFAULT 'Package',
        sort_order INT DEFAULT 0,
        is_active BOOLEAN DEFAULT TRUE,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS store_units (
        id SERIAL PRIMARY KEY,
        name VARCHAR(50) NOT NULL,
        short_code VARCHAR(20) UNIQUE NOT NULL,
        base_unit VARCHAR(20),
        conversion_factor NUMERIC(12,4) DEFAULT 1.0,
        is_active BOOLEAN DEFAULT TRUE,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS store_vendors (
        id SERIAL PRIMARY KEY,
        name VARCHAR(200) NOT NULL,
        contact_person VARCHAR(150),
        phone VARCHAR(50),
        whatsapp VARCHAR(50),
        email VARCHAR(150),
        address TEXT,
        tax_number VARCHAR(50),
        payment_terms VARCHAR(50) DEFAULT 'Cash',
        current_balance NUMERIC(12,2) DEFAULT 0,
        status VARCHAR(20) DEFAULT 'Active',
        notes TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_store_vendors_name ON store_vendors(name);

      CREATE TABLE IF NOT EXISTS store_items (
        id SERIAL PRIMARY KEY,
        item_code VARCHAR(50) UNIQUE NOT NULL,
        name VARCHAR(200) NOT NULL,
        arabic_name VARCHAR(200),
        category_id INTEGER REFERENCES store_categories(id) ON DELETE SET NULL,
        primary_unit VARCHAR(50) NOT NULL DEFAULT 'KG',
        secondary_unit VARCHAR(50),
        unit_conversion_ratio NUMERIC(12,4) DEFAULT 1.0,
        default_vendor_id INTEGER REFERENCES store_vendors(id) ON DELETE SET NULL,
        min_stock_level NUMERIC(12,3) DEFAULT 5.0,
        reorder_quantity NUMERIC(12,3) DEFAULT 10.0,
        last_purchase_price NUMERIC(12,2) DEFAULT 0,
        status VARCHAR(20) DEFAULT 'Active',
        notes TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_store_items_code ON store_items(item_code);

      CREATE TABLE IF NOT EXISTS store_vendor_items (
        id SERIAL PRIMARY KEY,
        vendor_id INTEGER REFERENCES store_vendors(id) ON DELETE CASCADE,
        item_id INTEGER REFERENCES store_items(id) ON DELETE CASCADE,
        vendor_item_code VARCHAR(100),
        last_quoted_price NUMERIC(12,2),
        created_at TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE(vendor_id, item_id)
      );

      CREATE TABLE IF NOT EXISTS store_inventory (
        id SERIAL PRIMARY KEY,
        store_id INTEGER REFERENCES store_locations(id) ON DELETE CASCADE,
        item_id INTEGER REFERENCES store_items(id) ON DELETE CASCADE,
        current_stock NUMERIC(12,3) NOT NULL DEFAULT 0,
        min_stock_level NUMERIC(12,3) DEFAULT 5.0,
        last_closing_stock NUMERIC(12,3) DEFAULT 0,
        last_received_stock NUMERIC(12,3) DEFAULT 0,
        last_consumption NUMERIC(12,3) DEFAULT 0,
        last_entry_date DATE,
        last_entry_shift VARCHAR(20),
        updated_at TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE(store_id, item_id)
      );
      CREATE INDEX IF NOT EXISTS idx_store_inv_store ON store_inventory(store_id);
      CREATE INDEX IF NOT EXISTS idx_store_inv_item ON store_inventory(item_id);

      CREATE TABLE IF NOT EXISTS store_stock_entries (
        id SERIAL PRIMARY KEY,
        entry_number VARCHAR(50) UNIQUE NOT NULL,
        store_id INTEGER REFERENCES store_locations(id) ON DELETE CASCADE,
        branch VARCHAR(100) NOT NULL,
        entry_date DATE NOT NULL,
        shift VARCHAR(20) NOT NULL,
        status VARCHAR(20) DEFAULT 'Draft',
        total_items INTEGER DEFAULT 0,
        total_consumption_value NUMERIC(12,2) DEFAULT 0,
        submitted_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        submitted_by_name VARCHAR(150),
        submitted_at TIMESTAMPTZ,
        reopened_by_name VARCHAR(150),
        reopened_at TIMESTAMPTZ,
        reopen_reason TEXT,
        notes TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE(store_id, entry_date, shift)
      );

      CREATE TABLE IF NOT EXISTS store_stock_entry_items (
        id SERIAL PRIMARY KEY,
        entry_id INTEGER REFERENCES store_stock_entries(id) ON DELETE CASCADE,
        item_id INTEGER REFERENCES store_items(id) ON DELETE CASCADE,
        unit VARCHAR(50) NOT NULL,
        previous_stock NUMERIC(12,3) NOT NULL DEFAULT 0,
        received_stock NUMERIC(12,3) NOT NULL DEFAULT 0,
        in_hand_stock NUMERIC(12,3) NOT NULL DEFAULT 0,
        calculated_consumption NUMERIC(12,3) NOT NULL DEFAULT 0,
        unit_cost NUMERIC(12,2) DEFAULT 0,
        total_cost NUMERIC(12,2) DEFAULT 0,
        notes TEXT,
        UNIQUE(entry_id, item_id)
      );

      CREATE TABLE IF NOT EXISTS store_stock_history (
        id SERIAL PRIMARY KEY,
        store_id INTEGER REFERENCES store_locations(id) ON DELETE CASCADE,
        item_id INTEGER REFERENCES store_items(id) ON DELETE CASCADE,
        movement_type VARCHAR(50) NOT NULL,
        reference_id VARCHAR(100),
        quantity_change NUMERIC(12,3) NOT NULL,
        stock_before NUMERIC(12,3) NOT NULL,
        stock_after NUMERIC(12,3) NOT NULL,
        unit_price NUMERIC(12,2) DEFAULT 0,
        total_value NUMERIC(12,2) DEFAULT 0,
        performed_by_name VARCHAR(150),
        reason TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS store_purchases (
        id SERIAL PRIMARY KEY,
        purchase_number VARCHAR(50) UNIQUE NOT NULL,
        vendor_id INTEGER REFERENCES store_vendors(id) ON DELETE RESTRICT,
        store_id INTEGER REFERENCES store_locations(id) ON DELETE CASCADE,
        branch VARCHAR(100) NOT NULL,
        invoice_number VARCHAR(100),
        invoice_date DATE NOT NULL,
        delivery_date DATE,
        subtotal NUMERIC(12,2) NOT NULL DEFAULT 0,
        tax_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
        total_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
        payment_method VARCHAR(50) DEFAULT 'Cash',
        payment_status VARCHAR(30) DEFAULT 'Unpaid',
        status VARCHAR(30) DEFAULT 'Received',
        received_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        received_by_name VARCHAR(150),
        notes TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS store_purchase_items (
        id SERIAL PRIMARY KEY,
        purchase_id INTEGER REFERENCES store_purchases(id) ON DELETE CASCADE,
        item_id INTEGER REFERENCES store_items(id) ON DELETE RESTRICT,
        quantity NUMERIC(12,3) NOT NULL,
        unit VARCHAR(50) NOT NULL,
        unit_price NUMERIC(12,2) NOT NULL,
        tax_rate NUMERIC(5,2) DEFAULT 0,
        tax_amount NUMERIC(12,2) DEFAULT 0,
        total_price NUMERIC(12,2) NOT NULL,
        expiry_date DATE,
        batch_number VARCHAR(100),
        notes TEXT
      );

      CREATE TABLE IF NOT EXISTS store_vendor_transactions (
        id SERIAL PRIMARY KEY,
        vendor_id INTEGER REFERENCES store_vendors(id) ON DELETE CASCADE,
        purchase_id INTEGER REFERENCES store_purchases(id) ON DELETE SET NULL,
        transaction_type VARCHAR(30) NOT NULL,
        amount NUMERIC(12,2) NOT NULL,
        payment_method VARCHAR(50) DEFAULT 'Cash',
        reference_number VARCHAR(100),
        performed_by_name VARCHAR(150),
        comments TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS store_item_requests (
        id SERIAL PRIMARY KEY,
        request_number VARCHAR(50) UNIQUE NOT NULL,
        store_id INTEGER REFERENCES store_locations(id) ON DELETE CASCADE,
        branch VARCHAR(100) NOT NULL,
        item_name VARCHAR(200) NOT NULL,
        category_id INTEGER REFERENCES store_categories(id) ON DELETE SET NULL,
        unit VARCHAR(50) NOT NULL,
        required_quantity NUMERIC(12,3) NOT NULL DEFAULT 1,
        min_stock NUMERIC(12,3) DEFAULT 5,
        suggested_vendor VARCHAR(200),
        estimated_price NUMERIC(12,2),
        requested_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        requested_by_name VARCHAR(150),
        reason TEXT,
        status VARCHAR(20) DEFAULT 'Pending',
        reviewed_by_name VARCHAR(150),
        reviewed_at TIMESTAMPTZ,
        rejection_reason TEXT,
        approved_item_id INTEGER REFERENCES store_items(id) ON DELETE SET NULL,
        vendor_id INTEGER REFERENCES store_vendors(id) ON DELETE SET NULL,
        request_source VARCHAR(50) DEFAULT 'Requisitions',
        created_at TIMESTAMPTZ DEFAULT NOW()
      );

      ALTER TABLE store_item_requests ADD COLUMN IF NOT EXISTS vendor_id INTEGER REFERENCES store_vendors(id) ON DELETE SET NULL;
      ALTER TABLE store_item_requests ADD COLUMN IF NOT EXISTS request_source VARCHAR(50) DEFAULT 'Requisitions';
      ALTER TABLE users ADD COLUMN IF NOT EXISTS assigned_branches JSONB DEFAULT '[]'::jsonb;

      CREATE TABLE IF NOT EXISTS store_external_item_mappings (
        id SERIAL PRIMARY KEY,
        store_item_id INTEGER REFERENCES store_items(id) ON DELETE CASCADE,
        external_stock_id INTEGER,
        external_item_id INTEGER,
        mapping_type VARCHAR(50) DEFAULT 'MANUAL',
        conversion_multiplier NUMERIC(12,4) DEFAULT 1.0,
        is_sync_enabled BOOLEAN DEFAULT FALSE,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE(store_item_id)
      );

      CREATE TABLE IF NOT EXISTS store_settings (
        id SERIAL PRIMARY KEY,
        key VARCHAR(100) UNIQUE NOT NULL,
        value JSONB NOT NULL,
        description TEXT,
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );

      ALTER TABLE users ADD COLUMN IF NOT EXISTS assigned_branches JSONB DEFAULT '[]'::jsonb;
      ALTER TABLE store_item_requests ADD COLUMN IF NOT EXISTS vendor_id INTEGER REFERENCES store_vendors(id) ON DELETE SET NULL;
      ALTER TABLE store_item_requests ADD COLUMN IF NOT EXISTS request_source VARCHAR(50) DEFAULT 'Requisitions';
      ALTER TABLE store_stock_entry_items ADD COLUMN IF NOT EXISTS handover_stock NUMERIC(12,3) DEFAULT 0;
      ALTER TABLE store_stock_entry_items ADD COLUMN IF NOT EXISTS excess_consumption NUMERIC(12,3) DEFAULT 0;
      ALTER TABLE store_purchases ADD COLUMN IF NOT EXISTS completed_categories JSONB DEFAULT '[]'::jsonb;
      ALTER TABLE store_purchases ADD COLUMN IF NOT EXISTS last_active_category VARCHAR(150) DEFAULT 'All';
    `);

    await pool.query(STORE_UNIT_CONVERSION_SQL);

    // 2. Standard categories, units and conversions: only what is missing, once per database
    if (addLists) {
      const plan = await addMissingMasterLists({ onlyOnce: true });
      if (plan) console.log(`Store standard lists:\n${describeMasterLists(plan).join('\n')}`);
    }

    // 4. Default Store Locations per known branch if empty
    const locCheck = await pool.query('SELECT COUNT(*) FROM store_locations');
    if (parseInt(locCheck.rows[0].count) === 0) {
      await pool.query(DEFAULT_STORES_SQL);
    }

    // 5. Idempotent column additions for Requisitions vendor integration & User multi-branch RBAC
    await pool.query(`
      ALTER TABLE store_item_requests ADD COLUMN IF NOT EXISTS suggested_vendor_id INTEGER REFERENCES store_vendors(id) ON DELETE SET NULL;
      ALTER TABLE store_item_requests ADD COLUMN IF NOT EXISTS source_module VARCHAR(50) DEFAULT 'Requisitions';
      ALTER TABLE store_item_requests ADD COLUMN IF NOT EXISTS assigned_vendor_id INTEGER REFERENCES store_vendors(id) ON DELETE SET NULL;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS assigned_branches JSONB DEFAULT '[]'::jsonb;
    `);
    // "Allow User to Add Items" (routes/store/itemPermission.js): NULL = role default
    await pool.query(USERS_ADD_ITEMS_SQL);

    // 6. Store Management update (Dec 2026) — additive only; same as
    //    migrations/20261215_store_management_updates.js
    await pool.query(STORE_UPDATE_2026_12_SQL);
    await pool.query(STORE_STOCK_ENGINE_SQL);
    await pool.query(STORE_DEVELOPER_SQL);
    await pool.query(STORE_PURCHASE_FILES_SQL);
    await pool.query(STORE_COUNT_DRAFTS_SQL);
    await pool.query(STORE_RECEIPT_PRICES_SQL);
    await pool.query(STORE_STOCK_LEVELS_SQL);

    schemaEnsured = true;
    console.log('✅ Store Management independent schema verified and ready.');
  } catch (err) {
    schemaError = err;
    console.warn('⚠️ Store Management schema verification note:', err.message);
  }
}

module.exports = {
  ensureStoreManagementSchema,
  migrateStore,
  describeMasterLists,
  STORE_UPDATE_2026_12_SQL,
  STORE_STOCK_ENGINE_SQL,
  STORE_DEVELOPER_SQL,
  STORE_UNIT_CONVERSION_SQL,
  STORE_PURCHASE_FILES_SQL,
  STORE_COUNT_DRAFTS_SQL,
  STORE_RECEIPT_PRICES_SQL,
  STORE_STOCK_LEVELS_SQL,
  DEFAULT_STORES_SQL,
  DEFAULTS_CLEARED_KEY
};
