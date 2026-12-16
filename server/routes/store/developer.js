// Store Settings → Developer Settings → Store Management Data Controls.
//
// Four destructive operations on Store Management data only (store_* tables). No other
// module's table references these tables, and nothing here touches users or any of them.
// Each operation: Admin / Developer only (checked against the users table, not just the
// token), its own confirmation phrase, one at a time, one transaction, one audit record.
const express = require('express');
const router = express.Router();
const pool = require('../../db');
const { requireStoreRoles, isFullAccessRole } = require('../../middleware/storeAuth');
const { recordActivityLog } = require('../activityLogs');
const { DEFAULT_STORES_SQL, DEFAULTS_CLEARED_KEY } = require('./schema');
const { removeFiles } = require('./purchaseFiles');

const AUDIT_ACTIONS = {
  'reset-all': 'DEV_RESET_ALL_STORE_RECORDS',
  'delete-items': 'DEV_DELETE_ALL_ITEMS',
  'delete-suppliers': 'DEV_DELETE_ALL_SUPPLIERS',
  'clear-data': 'DEV_CLEAR_ALL_STORE_DATA'
};

// Every Store Management table, children before parents.
const STORE_TABLES = [
  'store_purchase_attachments', 'store_purchase_items', 'store_vendor_transactions', 'store_purchases',
  'store_stock_entry_drafts', 'store_stock_entry_items', 'store_stock_entries', 'store_stock_history',
  'store_inventory', 'store_item_requests', 'store_item_menu_items',
  'store_external_item_mappings', 'store_vendor_items', 'store_items',
  'store_vendors', 'store_categories', 'store_units', 'store_locations', 'store_settings'
];

const wipe = async (client, tables) => {
  const deleted = {};
  for (const t of tables) deleted[t] = (await client.query(`DELETE FROM ${t}`)).rowCount;
  return deleted;
};

const OPERATIONS = {
  'reset-all': {
    phrase: 'RESET ALL STORE RECORDS',
    label: 'Reset All Store Management Records',
    async run(client) {
      const deleted = await wipe(client, STORE_TABLES);
      // Every branch needs its store to work at all, so a fresh set is created, as on a new install
      await client.query(DEFAULT_STORES_SQL);
      // Without this the default categories and units would come back on the next server start
      await client.query(
        `INSERT INTO store_settings (key, value, description) VALUES ($1, 'true'::jsonb, 'Default categories and units were cleared by a full reset')`,
        [DEFAULTS_CLEARED_KEY]
      );
      return deleted;
    }
  },

  'delete-items': {
    phrase: 'DELETE ALL ITEMS',
    label: 'Delete All Items',
    async run(client) {
      // Received purchases stay complete: each line keeps the item's name and code
      await client.query(`
        UPDATE store_purchase_items pi SET item_name = si.name, item_code = si.item_code, item_id = NULL
        FROM store_items si, store_purchases p
        WHERE si.id = pi.item_id AND p.id = pi.purchase_id AND p.status <> 'Draft'
      `);
      // A draft has not been received yet, so lines of items that no longer exist are dropped
      const draftLines = await client.query(`
        DELETE FROM store_purchase_items pi USING store_purchases p
        WHERE p.id = pi.purchase_id AND p.status = 'Draft'
      `);
      await client.query(`UPDATE store_purchases SET subtotal = 0, tax_amount = 0, total_amount = 0, updated_at = NOW() WHERE status = 'Draft'`);
      const deleted = await wipe(client, [
        'store_stock_entry_drafts', 'store_stock_entry_items', 'store_stock_entries', 'store_stock_history', 'store_inventory',
        'store_item_menu_items', 'store_external_item_mappings', 'store_vendor_items', 'store_items'
      ]);
      return { ...deleted, draft_purchase_lines: draftLines.rowCount };
    }
  },

  'delete-suppliers': {
    phrase: 'DELETE ALL SUPPLIERS',
    label: 'Delete All Suppliers',
    async run(client) {
      // Purchases and the bill / payment records keep the supplier's name instead of the link
      await client.query(`
        UPDATE store_purchases p SET vendor_name = v.name, vendor_id = NULL FROM store_vendors v WHERE v.id = p.vendor_id
      `);
      await client.query(`
        UPDATE store_vendor_transactions t SET vendor_name = v.name, vendor_id = NULL FROM store_vendors v WHERE v.id = t.vendor_id
      `);
      // Items and item requests lose the link through ON DELETE SET NULL
      return wipe(client, ['store_vendor_items', 'store_vendors']);
    }
  },

  'clear-data': {
    phrase: 'CLEAR ALL STORE DATA',
    label: 'Clear All Store Data',
    async run(client) {
      const deleted = await wipe(client, [
        'store_purchase_attachments', 'store_purchase_items', 'store_vendor_transactions', 'store_purchases',
        'store_stock_entry_drafts', 'store_stock_entry_items', 'store_stock_entries', 'store_stock_history'
      ]);
      const reset = await client.query(`
        UPDATE store_inventory
        SET current_stock = 0, last_closing_stock = 0, last_received_stock = 0, last_consumption = 0,
            last_entry_date = NULL, last_entry_shift = NULL, updated_at = NOW()
      `);
      // Supplier balances are the sum of the bills and payments that were just cleared
      await client.query('UPDATE store_vendors SET current_balance = 0, updated_at = NOW() WHERE current_balance <> 0');
      return { ...deleted, stock_rows_set_to_zero: reset.rowCount };
    }
  }
};

// The account must still exist and still be an Admin / Developer: a login token stays valid
// for days after a role was changed.
async function findDeveloper(db, userId) {
  if (!userId) return null;
  const r = await db.query('SELECT id, username, role FROM users WHERE id = $1', [userId]);
  const u = r.rows[0];
  return u && isFullAccessRole(String(u.role || '').trim().toLowerCase()) ? u : null;
}

router.use(requireStoreRoles(['admin', 'developer']));
router.use(async (req, res, next) => {
  try {
    if (!(await findDeveloper(pool, req.user.id))) {
      return res.status(403).json({ error: 'Access denied: only an Admin or Developer account can use Developer Settings.' });
    }
    next();
  } catch (err) {
    console.error('Error checking developer access:', err);
    res.status(500).json({ error: 'Failed to check access' });
  }
});

// -------------------------------------------------------------
// GET /api/store/developer (What each operation would affect + the last operations)
// -------------------------------------------------------------
router.get('/', async (req, res) => {
  try {
    const counts = await pool.query(`
      SELECT
        (SELECT COUNT(*) FROM store_items)::int AS items,
        (SELECT COUNT(*) FROM store_vendors)::int AS suppliers,
        (SELECT COALESCE(SUM(current_balance), 0) FROM store_vendors)::float AS supplier_balance,
        (SELECT COUNT(*) FROM store_categories)::int AS categories,
        (SELECT COUNT(*) FROM store_units)::int AS units,
        (SELECT COUNT(*) FROM store_purchases)::int AS purchases,
        (SELECT COUNT(*) FROM store_stock_entries)::int AS stock_entries,
        (SELECT COUNT(*) FROM store_stock_history)::int AS stock_history,
        (SELECT COUNT(*) FROM store_item_requests)::int AS requests,
        (SELECT COUNT(*) FROM store_inventory WHERE current_stock <> 0)::int AS stocked
    `);
    const log = await pool.query(`
      SELECT id, entity_name AS operation, performed_by, new_data->>'role' AS role, created_at
      FROM activity_logs WHERE module = 'Store' AND action = ANY($1)
      ORDER BY id DESC LIMIT 10
    `, [Object.values(AUDIT_ACTIONS)]);
    res.json({
      counts: counts.rows[0],
      phrases: Object.fromEntries(Object.entries(OPERATIONS).map(([id, op]) => [id, op.phrase])),
      log: log.rows
    });
  } catch (err) {
    console.error('Error loading developer settings:', err);
    res.status(500).json({ error: 'Failed to load Developer Settings' });
  }
});

// -------------------------------------------------------------
// POST /api/store/developer/:operation { confirm: '<phrase>' }
// -------------------------------------------------------------
router.post('/:operation', async (req, res) => {
  const id = req.params.operation;
  if (!Object.prototype.hasOwnProperty.call(OPERATIONS, id)) return res.status(404).json({ error: 'Unknown operation' });
  const op = OPERATIONS[id];
  if (String(req.body?.confirm || '').trim() !== op.phrase) {
    return res.status(400).json({ error: `Type "${op.phrase}" to confirm.` });
  }

  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const lock = await client.query("SELECT pg_try_advisory_xact_lock(hashtext('store_developer_operation')) AS ok");
    if (!lock.rows[0].ok) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Another Developer Settings operation is already running. Nothing was changed.' });
    }
    // Purchases and counts being saved right now finish first; new ones wait until this is done
    await client.query("SET LOCAL lock_timeout = '15s'");
    await client.query(`LOCK TABLE ${[...STORE_TABLES].sort().join(', ')} IN EXCLUSIVE MODE`);

    const account = await findDeveloper(client, req.user.id);
    if (!account) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Access denied: only an Admin or Developer account can use Developer Settings.' });
    }

    const files = (await client.query('SELECT stored_name FROM store_purchase_attachments')).rows.map(r => r.stored_name);
    const deleted = await op.run(client);

    // No audit record, no reset
    const logged = await recordActivityLog(client, {
      module: 'Store',
      action: AUDIT_ACTIONS[id],
      entity_id: id,
      entity_name: op.label,
      description: `${op.label} performed by ${account.username} (${account.role})`,
      new_data: { user_id: account.id, role: account.role, deleted },
      performed_by: account.username,
      branch: 'All'
    });
    if (!logged) throw new Error('The audit record could not be written');

    await client.query('COMMIT');
    if (deleted.store_purchase_attachments !== undefined) removeFiles(files);
    res.json({ success: true, message: `${op.label}: completed.`, deleted });
  } catch (err) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    console.error(`Store developer operation ${id} failed:`, err);
    if (err.code === '55P03' || err.code === '40P01') {
      return res.status(409).json({ error: 'Store Management is busy saving other records. Nothing was changed; please try again.' });
    }
    res.status(500).json({ error: `${op.label} failed. Nothing was changed.` });
  } finally {
    if (client) client.release();
  }
});

module.exports = router;
