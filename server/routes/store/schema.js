const pool = require('../../db');

let schemaEnsured = false;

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

async function ensureStoreManagementSchema() {
  if (schemaEnsured) return;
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

    // 2. Default categories seed
    await pool.query(`
      INSERT INTO store_categories (name, description, icon, sort_order) VALUES
        ('Dairy', 'Milk, butter, cheeses, yogurts', 'Milk', 1),
        ('Dry Goods', 'Flour, rice, sugar, pulses, grains', 'Boxes', 2),
        ('Meat & Poultry', 'Mutton, beef, fresh chicken, mince', 'Beef', 3),
        ('Beverages', 'Soft drinks, juices, syrups, tea, coffee', 'Coffee', 4),
        ('Water', 'Bottled drinking water, mineral jugs', 'Droplet', 5),
        ('Packaging', 'Pizza boxes, takeout containers, bags, foil', 'Package', 6),
        ('Spices & Sauces', 'Masalas, cooking oil, sauces, pastes', 'Flame', 7),
        ('Vegetables & Fresh', 'Onions, tomatoes, greens, herbs', 'Carrot', 8),
        ('Cleaning & Chemical', 'Dishwash, sanitizers, floor cleaner', 'Sparkles', 9),
        ('Other', 'Miscellaneous store supplies', 'MoreHorizontal', 10)
      ON CONFLICT (name) DO NOTHING;
    `);

    // 3. Default units seed
    await pool.query(`
      INSERT INTO store_units (name, short_code, conversion_factor) VALUES
        ('Kilogram', 'KG', 1.0),
        ('Gram', 'G', 0.001),
        ('Liter', 'L', 1.0),
        ('Milliliter', 'ML', 0.001),
        ('Piece', 'PCS', 1.0),
        ('Box', 'BOX', 1.0),
        ('Carton', 'CTN', 1.0),
        ('Tin', 'TIN', 1.0),
        ('Bag', 'BAG', 1.0),
        ('Packet', 'PKT', 1.0)
      ON CONFLICT (short_code) DO NOTHING;
    `);

    // 4. Default Store Locations per known branch if empty
    const locCheck = await pool.query('SELECT COUNT(*) FROM store_locations');
    if (parseInt(locCheck.rows[0].count) === 0) {
      await pool.query(`
        INSERT INTO store_locations (name, branch, code, store_type, description) VALUES
          ('Branch 1 Main Store', 'Branch 1', 'STR-B1-MAIN', 'Branch Store', 'Primary store for Branch 1'),
          ('Branch 2 Main Store', 'Branch 2', 'STR-B2-MAIN', 'Branch Store', 'Primary store for Branch 2'),
          ('Branch 3 Main Store', 'Branch 3', 'STR-B3-MAIN', 'Branch Store', 'Primary store for Branch 3'),
          ('Central Kitchen Main Store', 'Central Kitchen', 'STR-CK-MAIN', 'Central Store', 'Central Kitchen primary bulk store')
        ON CONFLICT (code) DO NOTHING;
      `);
    }

    // 5. Idempotent column additions for Requisitions vendor integration & User multi-branch RBAC
    await pool.query(`
      ALTER TABLE store_item_requests ADD COLUMN IF NOT EXISTS suggested_vendor_id INTEGER REFERENCES store_vendors(id) ON DELETE SET NULL;
      ALTER TABLE store_item_requests ADD COLUMN IF NOT EXISTS source_module VARCHAR(50) DEFAULT 'Requisitions';
      ALTER TABLE store_item_requests ADD COLUMN IF NOT EXISTS assigned_vendor_id INTEGER REFERENCES store_vendors(id) ON DELETE SET NULL;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS assigned_branches JSONB DEFAULT '[]'::jsonb;
    `);

    // 6. Store Management update (Dec 2026) — additive only; same as
    //    migrations/20261215_store_management_updates.js
    await pool.query(STORE_UPDATE_2026_12_SQL);

    schemaEnsured = true;
    console.log('✅ Store Management independent schema verified and ready.');
  } catch (err) {
    console.warn('⚠️ Store Management schema verification note:', err.message);
  }
}

module.exports = { ensureStoreManagementSchema, STORE_UPDATE_2026_12_SQL };
