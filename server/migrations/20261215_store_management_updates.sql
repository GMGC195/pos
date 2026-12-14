-- Store Management updates, December 2026 (same as 20261215_store_management_updates.js).
-- Safe to run more than once; adds only, deletes nothing. For phpPgAdmin / psql on Hostinger.
BEGIN;

-- 1. Units: sub-unit (e.g. KG -> G, 1 KG = 1000 G)
ALTER TABLE store_units ADD COLUMN IF NOT EXISTS sub_unit VARCHAR(50);
ALTER TABLE store_units ADD COLUMN IF NOT EXISTS sub_unit_factor NUMERIC(14,4);
UPDATE store_units SET sub_unit = 'G', sub_unit_factor = 1000
  WHERE UPPER(short_code) = 'KG' AND sub_unit IS NULL
    AND EXISTS (SELECT 1 FROM store_units g WHERE UPPER(g.short_code) = 'G');
UPDATE store_units SET sub_unit = 'ML', sub_unit_factor = 1000
  WHERE UPPER(short_code) = 'L' AND sub_unit IS NULL
    AND EXISTS (SELECT 1 FROM store_units m WHERE UPPER(m.short_code) = 'ML');

-- 2. Suppliers: branches served (existing suppliers keep all three)
ALTER TABLE store_vendors ADD COLUMN IF NOT EXISTS branches JSONB NOT NULL
  DEFAULT '["Branch 1","Branch 2","Branch 3"]'::jsonb;

-- 3. Items: branches + Urdu name
ALTER TABLE store_items ADD COLUMN IF NOT EXISTS branches JSONB NOT NULL
  DEFAULT '["Branch 1","Branch 2","Branch 3"]'::jsonb;
ALTER TABLE store_items ADD COLUMN IF NOT EXISTS urdu_name VARCHAR(200);

-- 4. Store items <-> POS menu items
CREATE TABLE IF NOT EXISTS store_item_menu_items (
  id SERIAL PRIMARY KEY,
  store_item_id INTEGER NOT NULL REFERENCES store_items(id) ON DELETE CASCADE,
  menu_item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE (store_item_id, menu_item_id)
);
CREATE INDEX IF NOT EXISTS idx_store_item_menu_items_menu ON store_item_menu_items(menu_item_id);

-- 5. Stock ledger: a count row moves the stock once; edits move it by the difference.
--    Rows of Submitted / Reopened entries were applied by the old submit: marked once.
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

-- 6. Month-wise stock: business date of every stock movement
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

COMMIT;
