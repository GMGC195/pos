const express = require('express');
const router = express.Router();
const pool = require('../db');
const { authenticateToken, blockSalaryPayOperator } = require('../middleware/auth');

// Security Guard: Operator and Salary Pay Operator are strictly blocked from Internal Branch
router.use(blockSalaryPayOperator);
router.use((req, res, next) => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];
  if (token) {
    try {
      const jwt = require('jsonwebtoken');
      const decoded = jwt.decode(token);
      const role = decoded?.role?.trim().toLowerCase();
      if (role === 'operator' || role === 'salary pay operator') {
        return res.status(403).json({ error: 'Access denied: Operators do not have access to Internal Branch' });
      }
    } catch (e) {}
  }
  next();
});

// Auto-verify and ensure required columns exist to protect against missing-column errors
let schemaEnsured = false;
async function ensureInternalBranchSchema() {
  if (schemaEnsured) return;
  try {
    await pool.query(`
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS delivery_day VARCHAR(50) DEFAULT 'Today';
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS cancellation_reason TEXT;
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS cancelled_by VARCHAR(150);
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ;
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS delivery_minutes INTEGER DEFAULT 30;
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS original_delivery_minutes INTEGER DEFAULT 30;
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS needed_by_time VARCHAR(50);
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS original_needed_by_time VARCHAR(50);
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS proposed_needed_by_time VARCHAR(50);
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS time_status VARCHAR(50) DEFAULT 'Normal';
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS time_modified_by VARCHAR(150);
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS time_modified_at TIMESTAMPTZ;
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS time_modification_reason TEXT;
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS request_type VARCHAR(50) DEFAULT 'Transfer Request';
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS priority VARCHAR(20) DEFAULT 'Normal';
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS accepted_by_name VARCHAR(150);
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS accepted_at TIMESTAMPTZ;
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS accepted_by_user_id INTEGER;
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS dispatched_by_name VARCHAR(150);
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS dispatched_at TIMESTAMPTZ;
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS dispatched_by_user_id INTEGER;
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS received_by_name VARCHAR(150);
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS received_at TIMESTAMPTZ;
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS received_by_user_id INTEGER;
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS requested_by_name VARCHAR(150);
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS requested_by_user_id INTEGER;
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS processing_started_at TIMESTAMPTZ;
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS processing_started_by_user_id INTEGER;
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS processing_started_by_name VARCHAR(150);
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS ready_for_dispatch_at TIMESTAMPTZ;
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS ready_by_name VARCHAR(150);
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS handover_by_name VARCHAR(150);
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS handover_to_name VARCHAR(150);
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS original_delivery_at TIMESTAMPTZ;
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS time_extended_at TIMESTAMPTZ;
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS time_extended_by_name VARCHAR(150);
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS time_extend_reason TEXT;
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS discrepancy_reason TEXT;
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS extension_status VARCHAR(30) DEFAULT 'None';
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS pending_extension_minutes INTEGER;
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS pending_extension_reason TEXT;
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS pending_extension_requested_by INTEGER;
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS pending_extension_requested_by_name VARCHAR(150);
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS pending_extension_requested_at TIMESTAMPTZ;
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS total_extended_minutes INTEGER DEFAULT 0;
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS extension_reviewed_by_name VARCHAR(150);
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS extension_reviewed_at TIMESTAMPTZ;
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS extension_rejection_reason TEXT;

      CREATE TABLE IF NOT EXISTS internal_branch_handover_users (
        id SERIAL PRIMARY KEY,
        name VARCHAR(150) NOT NULL,
        phone VARCHAR(50),
        role VARCHAR(80) DEFAULT 'Driver',
        vehicle_no VARCHAR(50),
        branch VARCHAR(50) DEFAULT 'All',
        is_active BOOLEAN DEFAULT TRUE,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );

      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS quantity_history JSONB DEFAULT '[]'::jsonb;
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS item_status VARCHAR(50) DEFAULT 'Pending';
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS accepted_qty NUMERIC(12,2) DEFAULT NULL;
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS rejected_qty NUMERIC(12,2) DEFAULT 0;
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS rejection_reason TEXT DEFAULT NULL;
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS modification_reason TEXT DEFAULT NULL;
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS accepted_by_name VARCHAR(150) DEFAULT NULL;
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS accepted_at TIMESTAMPTZ DEFAULT NULL;
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS needed_by_time VARCHAR(50) DEFAULT NULL;
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS original_needed_by_time VARCHAR(50) DEFAULT NULL;
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS proposed_needed_by_time VARCHAR(50) DEFAULT NULL;
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS time_status VARCHAR(50) DEFAULT 'Normal';
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS time_modified_by VARCHAR(150) DEFAULT NULL;
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS time_modified_at TIMESTAMPTZ DEFAULT NULL;
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS time_modification_reason TEXT DEFAULT NULL;
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS needed_by_date VARCHAR(50) DEFAULT NULL;
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS priority VARCHAR(50) DEFAULT 'Normal';
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS dispatched_qty NUMERIC(12,2) DEFAULT NULL;
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS sent_qty NUMERIC(12,2) DEFAULT 0;
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS received_qty NUMERIC(12,2) DEFAULT NULL;
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS rejected_by_name VARCHAR(150) DEFAULT NULL;
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS rejected_at TIMESTAMPTZ DEFAULT NULL;
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS pending_receive_qty NUMERIC(12,2) DEFAULT 0;
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS pending_dispatch_qty NUMERIC(12,2) DEFAULT 0;
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS rejected_receive_qty NUMERIC(12,2) DEFAULT 0;
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS receive_rejection_reason TEXT DEFAULT NULL;
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS receive_rejected_by_name VARCHAR(150) DEFAULT NULL;
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS receive_rejected_at TIMESTAMPTZ DEFAULT NULL;
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS is_additional BOOLEAN DEFAULT FALSE;
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS remarks TEXT;
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS image_url TEXT;
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS price NUMERIC(10,2);
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS sku VARCHAR(100);
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS barcode VARCHAR(100);
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS confirmed_qty NUMERIC(12,3);
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS quantity_change_reason TEXT;
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS variance_qty NUMERIC(12,2);
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS received_by_name VARCHAR(150) DEFAULT NULL;
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS received_at TIMESTAMPTZ DEFAULT NULL;
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS dispatched_by_name VARCHAR(150) DEFAULT NULL;
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS dispatched_at TIMESTAMPTZ DEFAULT NULL;
    `);
    schemaEnsured = true;
  } catch (err) {
    console.warn('Auto-verify schema note:', err.message);
  }
}
// Trigger on module startup
ensureInternalBranchSchema();
// And protect routes if database was not connected on initial file load
router.use(async (req, res, next) => {
  if (!schemaEnsured) {
    await ensureInternalBranchSchema();
  }
  next();
});

// Default standard branches including Central Kitchen and Other
const STANDARD_BRANCHES = ['Branch 1', 'Branch 2', 'Branch 3', 'Central Kitchen', 'Other'];

// Helper to determine if user has full administrative visibility (strictly admin and developer)
function isSuperUser(user) {
  const role = user?.role?.trim().toLowerCase();
  return role === 'admin' || role === 'developer';
}

function hasMinimumReasonWords(reason) {
  return String(reason || '').trim().split(/\s+/).filter(Boolean).length >= 3;
}

// Activity logging helper
async function logTransferActivity(client, { transferId, action, fromBranch, toBranch, user, details, userRole, previousValue, newValue, reason, metadata = {} }) {
  try {
    const performedById = user?.id || null;
    const performedByName = user?.name || user?.username || 'System';
    const role = userRole || user?.role || 'Staff';
    await client.query(`
      INSERT INTO internal_branch_activity_logs (
        transfer_id, action, from_branch, to_branch, performed_by_id, performed_by_name, user_role, previous_value, new_value, reason, details, metadata, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, CURRENT_TIMESTAMP)
    `, [
      transferId,
      action,
      fromBranch,
      toBranch,
      performedById,
      performedByName,
      role,
      previousValue !== undefined && previousValue !== null ? String(previousValue) : null,
      newValue !== undefined && newValue !== null ? String(newValue) : null,
      reason ? String(reason) : null,
      details,
      JSON.stringify(metadata)
    ]);
  } catch (err) {
    console.warn('Failed to log transfer activity:', err.message);
  }
}

// Receipt history per item. received_qty on an item is the running total, so each receive also
// writes { item_id, before, after } for every item whose total changed into the activity log
// (metadata.receipts). That keeps who received how much, and when, after the next receive.
async function snapshotReceived(db, transferId) {
  const r = await db.query('SELECT id, dish_name, uom, received_qty FROM internal_branch_transfer_items WHERE transfer_id = $1', [transferId]);
  return new Map(r.rows.map(row => [Number(row.id), { dish_name: row.dish_name, uom: row.uom, qty: Number(row.received_qty || 0) }]));
}
function receiptChanges(before, after) {
  const out = [];
  for (const [id, now] of after) {
    const was = before.get(id)?.qty || 0;
    if (Math.abs(now.qty - was) > 0.0001) out.push({ item_id: id, dish_name: now.dish_name, uom: now.uom, before: was, after: now.qty, qty: Math.round((now.qty - was) * 1000) / 1000 });
  }
  return out;
}

// System notification helper
async function createBranchNotification(client, { targetBranch, message, type = 'INTERNAL_TRANSFER' }) {
  try {
    await client.query(`
      INSERT INTO notifications (message, type, target_roles, created_at)
      VALUES ($1, $2, $3, CURRENT_TIMESTAMP)
    `, [message, type, JSON.stringify(['admin', 'developer', targetBranch])]);
  } catch (err) {
    console.warn('Failed to insert notification:', err.message);
  }
}

// Full transfer fetcher with item details
async function fetchFullTransfer(id) {
  try {
    const tRes = await pool.query(`SELECT * FROM internal_branch_transfers WHERE id = $1`, [id]);
    if (tRes.rows.length === 0) return null;
    const transfer = tRes.rows[0];
    const itemsRes = await pool.query(`
      SELECT ti.*, 
        COALESCE(ti.image_url, i.image_url) as image_url, 
        COALESCE(ti.price, i.price) as price,
        COALESCE(ti.sku, i.short_code, CONCAT('SKU-', ti.item_id)) as sku,
        COALESCE(ti.barcode, '') as barcode,
        COALESCE(i.short_code, '') as short_code
      FROM internal_branch_transfer_items ti 
      LEFT JOIN items i ON ti.item_id = i.id
      WHERE ti.transfer_id = $1 
      ORDER BY ti.id ASC
    `, [transfer.id]);
    return {
      ...transfer,
      items: itemsRes.rows
    };
  } catch (err) {
    console.error('fetchFullTransfer error:', err);
    return null;
  }
}

// GET /api/internal-branch/branches - List all available branches
router.get('/branches', authenticateToken, async (req, res) => {
  try {
    const dbBranchesRes = await pool.query(`
      SELECT DISTINCT branch FROM users 
      WHERE branch IS NOT NULL AND branch != '' AND branch != 'All'
    `).catch(() => ({ rows: [] }));

    const dbBranches = dbBranchesRes.rows.map(r => r.branch);
    const combined = Array.from(new Set([...STANDARD_BRANCHES, ...dbBranches])).filter(Boolean);
    
    // Remove 'Restaurant 1', 'Restaurant 2', 'Restaurant 3' as requested by user
    const filtered = combined.filter(b => {
      const lower = String(b).trim().toLowerCase();
      return !lower.includes('restaurant');
    });

    // Ensure 'Other' is at the end
    const withoutOther = filtered.filter(b => b.toLowerCase() !== 'other');
    res.json([...withoutOther, 'Other']);
  } catch (err) {
    console.error('Error fetching branches:', err);
    res.json(STANDARD_BRANCHES);
  }
});

// GET /api/internal-branch/handover-users - Fetch list of registered handover drivers / reps
router.get('/handover-users', authenticateToken, async (req, res) => {
  try {
    await ensureInternalBranchSchema();
    const result = await pool.query(`
      SELECT id, name, phone, role, vehicle_no, branch, created_at
      FROM internal_branch_handover_users
      WHERE is_active = TRUE
      ORDER BY name ASC
    `);

    // Also get distinct past handover_to_name from transfers to include any existing historical names
    const pastRes = await pool.query(`
      SELECT DISTINCT TRIM(handover_to_name) as name
      FROM internal_branch_transfers
      WHERE handover_to_name IS NOT NULL AND TRIM(handover_to_name) != ''
      LIMIT 100
    `).catch(() => ({ rows: [] }));

    // Also fetch employees who might be drivers or active staff
    const empRes = await pool.query(`
      SELECT id, name, phone, role
      FROM employees
      WHERE status = 'Active' AND (LOWER(role) LIKE '%driver%' OR LOWER(role) LIKE '%delivery%' OR LOWER(role) LIKE '%rider%')
      LIMIT 50
    `).catch(() => ({ rows: [] }));

    const userNames = new Set(result.rows.map(r => r.name.toLowerCase().trim()));
    const combined = [...result.rows];

    // Merge employees
    empRes.rows.forEach(e => {
      if (e.name && !userNames.has(e.name.toLowerCase().trim())) {
        userNames.add(e.name.toLowerCase().trim());
        combined.push({
          id: `emp_${e.id}`,
          name: e.name,
          phone: e.phone || '',
          role: e.role || 'Driver',
          vehicle_no: '',
          branch: 'All',
          is_employee: true
        });
      }
    });

    // Merge past transfer handover names
    pastRes.rows.forEach(p => {
      if (p.name && !userNames.has(p.name.toLowerCase().trim())) {
        userNames.add(p.name.toLowerCase().trim());
        combined.push({
          id: `past_${p.name}`,
          name: p.name,
          phone: '',
          role: 'Driver / Staff Rep',
          vehicle_no: '',
          branch: 'All',
          is_past: true
        });
      }
    });

    res.json(combined);
  } catch (err) {
    console.error('Error fetching handover users:', err);
    res.status(500).json({ error: 'Failed to fetch handover users' });
  }
});

// POST /api/internal-branch/handover-users - Register a new handover driver / rep
router.post('/handover-users', authenticateToken, async (req, res) => {
  try {
    await ensureInternalBranchSchema();
    const { name, phone, role, vehicle_no, branch } = req.body;
    if (!name || !name.trim()) {
      return res.status(400).json({ error: 'Driver / staff name is required' });
    }

    const cleanName = name.trim();
    const cleanPhone = phone?.trim() || '';
    const cleanRole = role?.trim() || 'Driver';
    const cleanVehicle = vehicle_no?.trim() || '';
    const cleanBranch = branch?.trim() || req.user?.branch || 'All';

    // Check if user already exists
    const existing = await pool.query(`
      SELECT * FROM internal_branch_handover_users
      WHERE LOWER(TRIM(name)) = LOWER(TRIM($1))
    `, [cleanName]);

    if (existing.rows.length > 0) {
      const upd = await pool.query(`
        UPDATE internal_branch_handover_users
        SET is_active = TRUE,
            phone = CASE WHEN $2 != '' THEN $2 ELSE phone END,
            role = CASE WHEN $3 != '' THEN $3 ELSE role END,
            vehicle_no = CASE WHEN $4 != '' THEN $4 ELSE vehicle_no END,
            branch = CASE WHEN $5 != '' THEN $5 ELSE branch END
        WHERE id = $1
        RETURNING *
      `, [existing.rows[0].id, cleanPhone, cleanRole, cleanVehicle, cleanBranch]);
      return res.json(upd.rows[0]);
    }

    const insertRes = await pool.query(`
      INSERT INTO internal_branch_handover_users (name, phone, role, vehicle_no, branch)
      VALUES ($1, $2, $3, $4, $5)
      RETURNING *
    `, [cleanName, cleanPhone, cleanRole, cleanVehicle, cleanBranch]);

    res.status(201).json(insertRes.rows[0]);
  } catch (err) {
    console.error('Error registering handover user:', err);
    res.status(500).json({ error: 'Failed to register handover user' });
  }
});

// DELETE /api/internal-branch/handover-users/:id - Remove / Deactivate registered handover driver
router.delete('/handover-users/:id', authenticateToken, async (req, res) => {
  try {
    await ensureInternalBranchSchema();
    const { id } = req.params;
    if (String(id).startsWith('past_') || String(id).startsWith('emp_')) {
      return res.json({ message: 'Historical or employee entry ignored' });
    }
    await pool.query(`UPDATE internal_branch_handover_users SET is_active = FALSE WHERE id = $1`, [id]);
    res.json({ message: 'Handover user deactivated successfully' });
  } catch (err) {
    console.error('Error deactivating handover user:', err);
    res.status(500).json({ error: 'Failed to delete handover user' });
  }
});

// Menu items visible in the Internal Branch (INB). INB is on by default; an
// item is excluded only when INB was switched off for it (the
// '!Internal Branch' marker in available_branches, see routes/items.js).
const INB_VISIBLE_SQL = `NOT (i.available_branches IS NOT NULL AND jsonb_typeof(i.available_branches::jsonb) = 'array' AND i.available_branches::jsonb ? '!Internal Branch')`;

// GET /api/internal-branch/dishes - Centralized menu dishes with smart popularity ranking (fail-safe)
router.get('/dishes', authenticateToken, async (req, res) => {
  try {
    const { search } = req.query;

    // 1. Try popularity-enriched query
    try {
      let query = `
        WITH pop_groups AS MATERIALIZED (
          SELECT
            COALESCE(ti.item_id, 0) as item_id,
            LOWER(TRIM(ti.dish_name)) as dish_name_clean,
            COUNT(*)::int as request_count,
            SUM(COALESCE(ti.requested_qty, 1))::float as total_requested_qty
          FROM internal_branch_transfer_items ti
          WHERE ti.dish_name IS NOT NULL AND TRIM(ti.dish_name) != ''
          GROUP BY ti.item_id, LOWER(TRIM(ti.dish_name))
        )
        SELECT 
          i.id, 
          i.name, 
          i.price, 
          i.image_url, 
          i.available_branches, 
          i.size_options,
          COALESCE(
            (SELECT json_agg(c.name) FROM categories c JOIN item_categories ic ON c.id = ic.category_id WHERE ic.item_id = i.id),
            (SELECT json_agg(c.name) FROM categories c WHERE c.id = i.category_id),
            '[]'::json
          ) as category_names,
          COALESCE(pop.request_count, 0) as request_count,
          COALESCE(pop.total_requested_qty, 0) as total_requested_qty
        FROM items i 
        -- One popularity row per item: requests matched by id or by name are
        -- summed, so an item never appears twice in the list.
        LEFT JOIN LATERAL (
          SELECT
            SUM(g.request_count)::int as request_count,
            SUM(g.total_requested_qty)::float as total_requested_qty
          FROM pop_groups g
          WHERE i.id = g.item_id OR LOWER(TRIM(i.name)) = g.dish_name_clean
        ) pop ON TRUE
        WHERE i.name IS NOT NULL AND TRIM(i.name) != ''
          AND ${INB_VISIBLE_SQL}
      `;
      const params = [];
      if (search && search.trim()) {
        params.push(`%${search.trim()}%`);
        query += ` AND i.name ILIKE $${params.length}`;
      }
      query += ` ORDER BY COALESCE(pop.request_count, 0) DESC, COALESCE(pop.total_requested_qty, 0) DESC, i.name ASC LIMIT 500`;

      const result = await pool.query(query, params);
      return res.json(result.rows);
    } catch (innerErr) {
      console.warn('Popularity query fallback for dishes:', innerErr.message);
      // 2. Safe fallback query without transfer items table or item_categories
      let fallbackQuery = `
        SELECT 
          i.id, 
          i.name, 
          i.price, 
          i.image_url, 
          i.available_branches, 
          i.size_options,
          COALESCE(
            (SELECT json_agg(c.name) FROM categories c WHERE c.id = i.category_id),
            '[]'::json
          ) as category_names,
          0 as request_count,
          0 as total_requested_qty
        FROM items i
        WHERE i.name IS NOT NULL AND TRIM(i.name) != ''
          AND ${INB_VISIBLE_SQL}
      `;
      const fallbackParams = [];
      if (search && search.trim()) {
        fallbackParams.push(`%${search.trim()}%`);
        fallbackQuery += ` AND i.name ILIKE $${fallbackParams.length}`;
      }
      fallbackQuery += ` ORDER BY i.name ASC LIMIT 500`;

      const fallbackResult = await pool.query(fallbackQuery, fallbackParams);
      return res.json(fallbackResult.rows);
    }
  } catch (err) {
    console.error('Error fetching dishes:', err);
    res.status(500).json({ error: 'Failed to fetch dishes' });
  }
});

// GET /api/internal-branch/product-popularity - Fast lookup map of frequently requested dishes
router.get('/product-popularity', authenticateToken, async (req, res) => {
  try {
    let popRes = { rows: [] };
    try {
      popRes = await pool.query(`
        SELECT 
          COALESCE(ti.item_id, 0) as item_id,
          LOWER(TRIM(ti.dish_name)) as dish_name_clean,
          COUNT(*)::int as request_count,
          COALESCE(SUM(ti.requested_qty), 0)::float as total_requested_qty
        FROM internal_branch_transfer_items ti
        WHERE ti.dish_name IS NOT NULL AND TRIM(ti.dish_name) != ''
        GROUP BY ti.item_id, LOWER(TRIM(ti.dish_name))
        ORDER BY request_count DESC, total_requested_qty DESC
      `);
    } catch (tblErr) {
      console.warn('internal_branch_transfer_items not ready for popularity, returning empty map:', tblErr.message);
    }

    const byId = {};
    const byName = {};
    for (const r of popRes.rows) {
      const data = {
        request_count: r.request_count,
        total_requested_qty: r.total_requested_qty
      };
      if (r.item_id) byId[r.item_id] = data;
      if (r.dish_name_clean) byName[r.dish_name_clean] = data;
    }

    res.json({ by_id: byId, by_name: byName });
  } catch (err) {
    console.error('Error fetching product popularity:', err);
    res.json({ by_id: {}, by_name: {} });
  }
});

// Helper to generate unique daily Transfer ID (e.g. TRF-20261107-0001)
async function generateTransferId(client) {
  const todayStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const prefix = `TRF-${todayStr}-`;
  
  const res = await client.query(`
    SELECT transfer_id FROM internal_branch_transfers 
    WHERE transfer_id LIKE $1 
    ORDER BY id DESC LIMIT 1
  `, [`${prefix}%`]);

  let nextSeq = 1;
  if (res.rows.length > 0) {
    const lastId = res.rows[0].transfer_id;
    const parts = lastId.split('-');
    const lastSeq = parseInt(parts[parts.length - 1], 10);
    if (!isNaN(lastSeq)) {
      nextSeq = lastSeq + 1;
    }
  }

  const paddedSeq = String(nextSeq).padStart(4, '0');
  return `${prefix}${paddedSeq}`;
}

// POST /api/internal-branch/transfers - Create a new transfer request
router.post('/transfers', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { 
      to_branch, needed_by_time, delivery_day, delivery_minutes, notes, items, is_external,
      request_type, priority 
    } = req.body;
    let from_branch = req.body.from_branch;

    const finalRequestType = (request_type && request_type.trim()) ? request_type.trim() : 'Transfer Request';
    const finalPriority = (priority && priority.trim()) ? priority.trim() : 'Normal';
    const finalDeliveryDay = (delivery_day && String(delivery_day).trim()) ? String(delivery_day).trim() : 'Today';

    // Detect user branch
    const userBranch = req.user.branch;
    const superUser = isSuperUser(req.user);

    if (!superUser || !from_branch) {
      from_branch = userBranch || 'Branch 1';
    }

    if (!to_branch) {
      return res.status(400).json({ error: 'Destination (Request To) branch is required.' });
    }

    if (from_branch.trim().toLowerCase() === to_branch.trim().toLowerCase()) {
      return res.status(400).json({ error: 'Origin and Destination branch cannot be the same.' });
    }

    if (!items || !Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: 'At least one dish row is required.' });
    }

    // Validate dish rows & check for duplicates
    const seenItemIds = new Set();
    const seenNames = new Set();
    for (const [idx, item] of items.entries()) {
      if (!item.dish_name || !item.dish_name.trim()) {
        return res.status(400).json({ error: `Dish name is required for row #${idx + 1}.` });
      }
      const cleanName = item.dish_name.trim().toLowerCase();
      const itemIdStr = item.item_id ? String(item.item_id) : null;
      if ((itemIdStr && seenItemIds.has(itemIdStr)) || seenNames.has(cleanName)) {
        return res.status(400).json({ error: 'This menu item is already added. Duplicate items are not allowed.' });
      }
      if (itemIdStr) seenItemIds.add(itemIdStr);
      seenNames.add(cleanName);

      const qty = Number(item.requested_qty);
      if (!Number.isFinite(qty) || qty <= 0) {
        return res.status(400).json({ error: `Requested quantity for "${item.dish_name}" must be a positive number.` });
      }
      if (!item.uom) {
        return res.status(400).json({ error: `Unit of Measurement is required for "${item.dish_name}".` });
      }
    }

    const standardBranches = ['branch 1', 'branch 2', 'branch 3', 'central kitchen'];
    const isExternalBranch = Boolean(
      is_external ||
      !standardBranches.includes((to_branch || '').trim().toLowerCase()) ||
      !standardBranches.includes((from_branch || '').trim().toLowerCase())
    );

    await client.query('BEGIN');

    // Duplicate submission suppression (within 4 seconds from same origin to same destination)
    const dupCheck = await client.query(`
      SELECT id, transfer_id FROM internal_branch_transfers
      WHERE from_branch = $1 AND to_branch = $2 AND request_date >= CURRENT_TIMESTAMP - INTERVAL '4 seconds'
      LIMIT 1
    `, [from_branch, to_branch]);

    if (dupCheck.rows.length > 0) {
      await client.query('ROLLBACK');
      return res.status(409).json({ 
        error: 'A transfer request with identical branches was just submitted. Please wait a few seconds.' 
      });
    }

    const transferId = await generateTransferId(client);
    const requestedByName = req.user.name || req.user.username || 'Staff';

    // Calculate expected delivery timestamp
    const mins = parseInt(delivery_minutes !== undefined ? delivery_minutes : (req.body?.delivery_minutes || 30), 10) || 30;
    const expectedDeliveryAt = new Date(Date.now() + mins * 60 * 1000);

    const insertTransferRes = await client.query(`
      INSERT INTO internal_branch_transfers (
        transfer_id, from_branch, to_branch, requested_by_user_id, requested_by_name,
        request_date, needed_by_time, delivery_minutes, expected_delivery_at, status, notes, is_external,
        original_delivery_minutes, original_needed_by_time, total_extended_minutes, extension_status,
        request_type, priority, delivery_day
      ) VALUES ($1, $2, $3, $4, $5, CURRENT_TIMESTAMP, $6, $7, $8, 'Pending', $9, $10, $7, $6, 0, 'None', $11, $12, $13)
      RETURNING *
    `, [
      transferId,
      from_branch,
      to_branch,
      req.user.id || null,
      requestedByName,
      needed_by_time || 'ASAP',
      mins,
      expectedDeliveryAt,
      notes || null,
      isExternalBranch,
      finalRequestType,
      finalPriority,
      finalDeliveryDay
    ]);

    const createdTransfer = insertTransferRes.rows[0];

    const insertedItems = [];
    for (const item of items) {
      const itemSku = (item.sku && String(item.sku).trim()) || (item.short_code && String(item.short_code).trim()) || (item.item_id ? `SKU-${item.item_id}` : null);
      const itemBarcode = (item.barcode && String(item.barcode).trim()) || null;

      const itemRes = await client.query(`
        INSERT INTO internal_branch_transfer_items (
          transfer_id, item_id, dish_name, uom, requested_qty, confirmed_qty, remarks, image_url, price, sku, barcode, needed_by_time, needed_by_date, priority
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
        RETURNING *
      `, [
        createdTransfer.id,
        item.item_id || null,
        item.dish_name.trim(),
        item.uom.trim(),
        Number(item.requested_qty),
        Number(item.requested_qty), // Default confirmed_qty equals requested_qty
        item.remarks ? item.remarks.trim() : null,
        item.image_url || null,
        item.price ? parseFloat(item.price) : null,
        itemSku,
        itemBarcode,
        item.needed_by_time || createdTransfer.needed_by_time || null,
        item.needed_by_date || null,
        item.priority || createdTransfer.priority || 'Normal'
      ]);
      insertedItems.push(itemRes.rows[0]);
    }

    // Record activity log
    await logTransferActivity(client, {
      transferId: createdTransfer.id,
      action: 'REQUEST_CREATED',
      fromBranch: from_branch,
      toBranch: to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: null,
      newValue: `${mins} mins`,
      reason: notes || null,
      details: `Request created with ${items.length} item(s). Expected delivery in ${mins} minutes.`,
      metadata: { itemsCount: items.length, deliveryMinutes: mins, neededBy: needed_by_time }
    });

    // Notify receiving branch
    await createBranchNotification(client, {
      targetBranch: to_branch,
      message: `🔔 New Internal Khata Request #${transferId} from ${from_branch} (${items.length} items, needed in ${mins}m).`,
      type: 'INTERNAL_TRANSFER_NEW'
    });

    await client.query('COMMIT');

    const responsePayload = {
      ...createdTransfer,
      items: insertedItems
    };

    if (req.io) {
      req.io.emit('internal_transfer_created', responsePayload);
    }

    res.status(201).json(responsePayload);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error creating transfer request:', err);
    res.status(500).json({ error: err.message || 'Failed to create transfer request' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/admin-status - Admin/developer audited status override
router.put('/transfers/:id/admin-status', authenticateToken, async (req, res) => {
  if (!isSuperUser(req.user)) {
    return res.status(403).json({ error: 'Only admins and developers can override transfer status.' });
  }

  const { status } = req.body;
  const reason = String(req.body.reason || '').trim();
  const allowedStatuses = ['Pending', 'Accepted', 'Ready to Process', 'Dispatched', 'Received', 'Completed', 'Cancelled', 'Rejected'];
  if (!allowedStatuses.includes(status)) {
    return res.status(400).json({ error: 'Select a valid transfer status.' });
  }
  if (!hasMinimumReasonWords(reason)) {
    return res.status(400).json({ error: 'A reason of at least three words is required.' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const transferRes = await client.query('SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE', [req.params.id]);
    if (transferRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }

    const transfer = transferRes.rows[0];
    if (transfer.status === status) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Transfer is already in that status.' });
    }

    const previousItems = await client.query(`
      SELECT id, dish_name, item_status, accepted_qty, confirmed_qty, sent_qty, dispatched_qty,
             received_qty, pending_receive_qty, rejected_qty, variance_qty
      FROM internal_branch_transfer_items WHERE transfer_id = $1 ORDER BY id
    `, [transfer.id]);
    const beforeDispatch = ['Pending', 'Accepted', 'Ready to Process'].includes(status);
    const itemStatus = status === 'Received' || status === 'Completed' ? 'Fully Received' : status;
    const editorName = req.user.name || req.user.username || 'Admin';

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET item_status = $1::text,
          accepted_qty = CASE WHEN $2::text = 'Pending' THEN NULL WHEN $2::text IN ('Accepted', 'Ready to Process') THEN COALESCE(accepted_qty, requested_qty) ELSE accepted_qty END,
          confirmed_qty = CASE WHEN $2::text = 'Pending' THEN NULL WHEN $2::text IN ('Accepted', 'Ready to Process') THEN COALESCE(confirmed_qty, accepted_qty, requested_qty) ELSE confirmed_qty END,
          rejected_qty = CASE WHEN $2::text = 'Pending' THEN 0 ELSE rejected_qty END,
              sent_qty = CASE WHEN $3 THEN NULL WHEN $2::text IN ('Dispatched', 'Received', 'Completed') THEN COALESCE(sent_qty, confirmed_qty, accepted_qty, requested_qty) ELSE sent_qty END,
              dispatched_qty = CASE WHEN $3 THEN NULL WHEN $2::text IN ('Dispatched', 'Received', 'Completed') THEN COALESCE(dispatched_qty, sent_qty, confirmed_qty, accepted_qty, requested_qty) ELSE dispatched_qty END,
              pending_dispatch_qty = CASE WHEN $3 THEN NULL WHEN $2::text IN ('Dispatched', 'Received', 'Completed') THEN 0 ELSE pending_dispatch_qty END,
              received_qty = CASE WHEN $3 THEN NULL WHEN $2::text = 'Dispatched' THEN 0 WHEN $2::text IN ('Received', 'Completed') THEN COALESCE(dispatched_qty, sent_qty, confirmed_qty, accepted_qty, requested_qty) ELSE received_qty END,
              pending_receive_qty = CASE WHEN $3 THEN NULL WHEN $2::text = 'Dispatched' THEN COALESCE(dispatched_qty, sent_qty, confirmed_qty, accepted_qty, requested_qty) WHEN $2::text IN ('Received', 'Completed') THEN 0 ELSE pending_receive_qty END,
          variance_qty = CASE WHEN $3 THEN NULL WHEN $2::text = 'Dispatched' OR $2::text IN ('Received', 'Completed') THEN 0 ELSE variance_qty END,
              rejected_receive_qty = CASE WHEN $3 THEN NULL ELSE rejected_receive_qty END,
              dispatched_by_name = CASE WHEN $3 THEN NULL WHEN $2::text = 'Dispatched' THEN COALESCE(dispatched_by_name, $5) ELSE dispatched_by_name END,
              dispatched_at = CASE WHEN $3 THEN NULL WHEN $2::text = 'Dispatched' THEN COALESCE(dispatched_at, CURRENT_TIMESTAMP) ELSE dispatched_at END,
              received_by_name = CASE WHEN $3 OR $2::text = 'Dispatched' THEN NULL WHEN $2::text IN ('Received', 'Completed') THEN COALESCE(received_by_name, $5) ELSE received_by_name END,
              received_at = CASE WHEN $3 OR $2::text = 'Dispatched' THEN NULL WHEN $2::text IN ('Received', 'Completed') THEN COALESCE(received_at, CURRENT_TIMESTAMP) ELSE received_at END
      WHERE transfer_id = $4
            `, [itemStatus, status, beforeDispatch, transfer.id, editorName]);

    const updatedRes = await client.query(`
      UPDATE internal_branch_transfers
      SET status = $1::text,
          dispatched_at = CASE WHEN $2 THEN NULL WHEN $1::text = 'Dispatched' THEN COALESCE(dispatched_at, CURRENT_TIMESTAMP) ELSE dispatched_at END,
          received_at = CASE WHEN $2 OR $1::text = 'Dispatched' THEN NULL WHEN $1::text IN ('Received', 'Completed') THEN COALESCE(received_at, CURRENT_TIMESTAMP) ELSE received_at END,
              dispatched_by_user_id = CASE WHEN $2 THEN NULL WHEN $1::text = 'Dispatched' THEN COALESCE(dispatched_by_user_id, $4) ELSE dispatched_by_user_id END,
              dispatched_by_name = CASE WHEN $2 THEN NULL WHEN $1::text = 'Dispatched' THEN COALESCE(dispatched_by_name, $5) ELSE dispatched_by_name END,
              received_by_user_id = CASE WHEN $2 OR $1::text = 'Dispatched' THEN NULL WHEN $1::text IN ('Received', 'Completed') THEN COALESCE(received_by_user_id, $4) ELSE received_by_user_id END,
              received_by_name = CASE WHEN $2 OR $1::text = 'Dispatched' THEN NULL WHEN $1::text IN ('Received', 'Completed') THEN COALESCE(received_by_name, $5) ELSE received_by_name END,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $3 RETURNING *
            `, [status, beforeDispatch, transfer.id, req.user.id || null, editorName]);

    await logTransferActivity(client, {
      transferId: transfer.id,
      action: 'ADMIN_STATUS_OVERRIDE',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: transfer.status,
      newValue: status,
      reason,
      details: `Transfer status changed from "${transfer.status}" to "${status}" by ${editorName} (${req.user.role}). Reason: ${reason}`,
      metadata: { previousItems: previousItems.rows }
    });

    await createBranchNotification(client, {
      targetBranch: transfer.from_branch,
      message: `Transfer #${transfer.transfer_id} status changed from ${transfer.status} to ${status} by ${editorName} (${req.user.role}). Reason: ${reason}`,
      type: 'INTERNAL_TRANSFER_STATUS_CHANGED'
    });

    await client.query('COMMIT');
    const updated = await fetchFullTransfer(transfer.id);
    if (req.io && updated) req.io.emit('internal_transfer_updated', updated);
    res.json(updated || updatedRes.rows[0]);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error overriding transfer status:', err);
    res.status(500).json({ error: err.message || 'Failed to update transfer status.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/items/:itemId/modify-time - Supplying branch updates item need-by time
router.put('/transfers/:id/items/:itemId/modify-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id, itemId } = req.params;
    const { needed_by_time, reason } = req.body;

    if (!needed_by_time || !String(needed_by_time).trim()) {
      return res.status(400).json({ error: 'New Need By Time is required.' });
    }

    await client.query('BEGIN');

    const itRes = await client.query(`SELECT * FROM internal_branch_transfer_items WHERE id = $1 AND transfer_id = $2 FOR UPDATE`, [itemId, id]);
    if (itRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer item not found.' });
    }
    const currentItem = itRes.rows[0];

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];

    const origTime = currentItem.original_needed_by_time || currentItem.needed_by_time || transfer.needed_by_time || 'ASAP';
    const modifierName = req.user.name || req.user.username || 'Supplying Staff';

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP
      WHERE id = $5 AND transfer_id = $6
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, itemId, id]);

    await client.query(`
      UPDATE internal_branch_transfers
      SET time_status = 'Time Updated',
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `, [id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ITEM_TIME_MODIFIED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: origTime,
      newValue: String(needed_by_time).trim(),
      reason: reason || 'Delivery time modified by supplying branch',
      details: `Item "${currentItem.dish_name}" need-by time changed from "${origTime}" to "${String(needed_by_time).trim()}" by ${modifierName}. Approval Required.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_updated', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error modifying item time:', err);
    res.status(500).json({ error: 'Failed to modify item need-by time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/modify-all-times - Supplying branch updates need-by time for all items
router.put('/transfers/:id/modify-all-times', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    const { needed_by_time, reason } = req.body;

    if (!needed_by_time || !String(needed_by_time).trim()) {
      return res.status(400).json({ error: 'New Need By Time is required.' });
    }

    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];
    const modifierName = req.user.name || req.user.username || 'Supplying Staff';
    const origTime = transfer.original_needed_by_time || transfer.needed_by_time || 'ASAP';

    await client.query(`
      UPDATE internal_branch_transfers
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $5
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, id]);

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP
      WHERE transfer_id = $5
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ALL_TIMES_MODIFIED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: origTime,
      newValue: String(needed_by_time).trim(),
      reason: reason || 'All items delivery time modified by supplying branch',
      details: `All items need-by time changed to "${String(needed_by_time).trim()}" by ${modifierName}. Approval Required.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_updated', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error modifying all times:', err);
    res.status(500).json({ error: 'Failed to modify all items need-by time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/items/:itemId/approve-time - Requesting branch approves modified item time
router.put('/transfers/:id/items/:itemId/approve-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id, itemId } = req.params;
    await client.query('BEGIN');

    const itRes = await client.query(`SELECT * FROM internal_branch_transfer_items WHERE id = $1 AND transfer_id = $2 FOR UPDATE`, [itemId, id]);
    if (itRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Item not found.' });
    }
    const item = itRes.rows[0];
    const newTime = item.proposed_needed_by_time || item.needed_by_time;
    const approverName = req.user.name || req.user.username || 'Requesting Branch';

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          time_modified_at = CURRENT_TIMESTAMP
      WHERE id = $1 AND transfer_id = $2
    `, [itemId, id]);

    const pendingTimes = await client.query(`
      SELECT COUNT(*) as count FROM internal_branch_transfer_items
      WHERE transfer_id = $1 AND time_status = 'Time Updated'
    `, [id]);

    if (parseInt(pendingTimes.rows[0].count) === 0) {
      await client.query(`
        UPDATE internal_branch_transfers
        SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
            time_status = 'Approved',
            updated_at = CURRENT_TIMESTAMP
        WHERE id = $1
      `, [id]);
    }

    await logTransferActivity(client, {
      transferId: id,
      action: 'ITEM_TIME_APPROVED',
      fromBranch: req.user.branch,
      toBranch: '',
      user: req.user,
      userRole: req.user.role,
      previousValue: item.original_needed_by_time,
      newValue: newTime,
      reason: 'Modified time approved by requesting branch',
      details: `Item "${item.dish_name}" modified need-by time (${newTime}) approved by ${approverName}.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_approved', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error approving item time:', err);
    res.status(500).json({ error: 'Failed to approve item time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/approve-time - Requesting branch approves all modified times
router.put('/transfers/:id/approve-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];
    const newTime = transfer.proposed_needed_by_time || transfer.needed_by_time;
    const approverName = req.user.name || req.user.username || 'Requesting Branch';

    await client.query(`
      UPDATE internal_branch_transfers
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `, [id]);

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          time_modified_at = CURRENT_TIMESTAMP
      WHERE transfer_id = $1
    `, [id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ALL_TIMES_APPROVED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: transfer.original_needed_by_time,
      newValue: newTime,
      reason: 'Modified delivery time approved by requesting branch',
      details: `All items modified need-by time (${newTime}) approved by ${approverName}.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_approved', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error approving all times:', err);
    res.status(500).json({ error: 'Failed to approve transfer time.' });
  } finally {
    client.release();
  }
});

// GET /api/internal-branch/transfers - Query transfers with filtering, branch direction & role isolation
router.get('/transfers', authenticateToken, async (req, res) => {
  try {
    const { 
      status, from_branch, to_branch, branch, branch_direction,
      sent_by, received_by, sent_by_user, received_by_user, request_type, priority,
      period, from_date, to_date, dish_name, search, tab 
    } = req.query;

    const superUser = isSuperUser(req.user);
    const userBranch = req.user.branch;

    let query = `
      SELECT t.*,
        COALESCE(
          (
            SELECT json_agg(
              json_build_object(
                'id', ti.id,
                'item_id', ti.item_id,
                'dish_name', ti.dish_name,
                'uom', ti.uom,
                'requested_qty', ti.requested_qty,
                'confirmed_qty', ti.confirmed_qty,
                'accepted_qty', ti.accepted_qty,
                'rejected_qty', ti.rejected_qty,
                'sent_qty', ti.sent_qty,
                'dispatched_qty', ti.dispatched_qty,
                'received_qty', ti.received_qty,
                'pending_receive_qty', ti.pending_receive_qty,
                'variance_qty', ti.variance_qty,
                'item_status', COALESCE(ti.item_status, 'Pending'),
                'rejection_reason', ti.rejection_reason,
                'modification_reason', ti.modification_reason,
                'quantity_history', COALESCE(ti.quantity_history, '[]'::jsonb),
                'accepted_by_name', COALESCE(ti.accepted_by_name, t.accepted_by_name),
                'accepted_at', COALESCE(ti.accepted_at, t.updated_at),
                'rejected_by_name', ti.rejected_by_name,
                'rejected_at', ti.rejected_at,
                'dispatched_by_name', COALESCE(ti.dispatched_by_name, t.dispatched_by_name),
                'dispatched_at', COALESCE(ti.dispatched_at, t.dispatched_at),
                'received_by_name', COALESCE(ti.received_by_name, ti.receive_rejected_by_name, t.received_by_name),
                'received_at', COALESCE(ti.received_at, t.received_at),
                'needed_by_time', ti.needed_by_time,
                'original_needed_by_time', ti.original_needed_by_time,
                'proposed_needed_by_time', ti.proposed_needed_by_time,
                'time_status', COALESCE(ti.time_status, 'Normal'),
                'time_modified_by', ti.time_modified_by,
                'time_modified_at', ti.time_modified_at,
                'time_modification_reason', ti.time_modification_reason,
                'needed_by_date', ti.needed_by_date,
                'priority', COALESCE(ti.priority, 'Normal'),
                'remarks', ti.remarks,
                'quantity_change_reason', ti.quantity_change_reason,
                'is_additional', COALESCE(ti.is_additional, false),
                'sku', COALESCE(ti.sku, i.short_code, CONCAT('SKU-', ti.item_id)),
                'barcode', COALESCE(ti.barcode, ''),
                'short_code', COALESCE(i.short_code, ''),
                'image_url', COALESCE(ti.image_url, i.image_url),
                'price', COALESCE(ti.price, i.price)
              ) ORDER BY ti.id ASC
            )
            FROM internal_branch_transfer_items ti
            LEFT JOIN items i ON ti.item_id = i.id
            WHERE ti.transfer_id = t.id
          ),
          '[]'::json
        ) as items,
        (SELECT COUNT(*) FROM internal_branch_transfer_items ti WHERE ti.transfer_id = t.id) as item_count
      FROM internal_branch_transfers t
      WHERE 1=1
    `;
    const params = [];

    // Active target branch for tab routing: For superUsers (admin/developer/management), allow filtering by branch query; for cashiers/staff, strictly force their assigned branch!
    const effectiveBranch = superUser 
      ? ((branch && branch !== 'All') ? branch : null)
      : (userBranch && userBranch !== 'All' ? userBranch : 'Branch 1');
    const targetBranch = effectiveBranch;

    // Tab-specific branch & status routing
    if (tab === 'incoming') {
      // Incoming Requests: Only requests destined for the active branch and NOT sent by the active branch itself
      if (targetBranch) {
        params.push(targetBranch);
        query += ` AND LOWER(TRIM(t.to_branch)) = LOWER(TRIM($${params.length}))`;
        params.push(targetBranch);
        query += ` AND LOWER(TRIM(t.from_branch)) != LOWER(TRIM($${params.length}))`;
      } else {
        // Admin viewing 'All': show all incoming transfers where from_branch != to_branch
        query += ` AND LOWER(TRIM(t.from_branch)) != LOWER(TRIM(t.to_branch))`;
      }

      // Origin filter (Sent By)
      const originBranch = sent_by || from_branch;
      if (originBranch && originBranch !== 'All') {
        if (originBranch === 'Other') {
          if (req.query.sent_by_custom && req.query.sent_by_custom.trim()) {
            params.push(`%${req.query.sent_by_custom.trim()}%`);
            query += ` AND t.from_branch ILIKE $${params.length}`;
          } else {
            query += ` AND LOWER(TRIM(t.from_branch)) NOT IN ('branch 1', 'branch 2', 'branch 3', 'central kitchen')`;
          }
        } else {
          params.push(originBranch);
          query += ` AND LOWER(TRIM(t.from_branch)) = LOWER(TRIM($${params.length}))`;
        }
      }

      // Incoming Requests: Active requests until receiving is fully completed
      if (!status || status === 'All') {
        query += ` AND t.status NOT IN ('Received', 'Fully Received', 'Completed', 'Complete', 'Cancelled')`;
      }
    } else if (tab === 'pending_receivals' || tab === 'receivals') {
      // Pending Receivals: Dedicated section for the requesting branch awaiting dispatched goods
      if (targetBranch) {
        params.push(targetBranch);
        query += ` AND LOWER(TRIM(t.from_branch)) = LOWER(TRIM($${params.length}))`;
        params.push(targetBranch);
        query += ` AND LOWER(TRIM(t.to_branch)) != LOWER(TRIM($${params.length}))`;
      }

      // Supplying branch filter
      const supplyingBranch = received_by || to_branch;
      if (supplyingBranch && supplyingBranch !== 'All') {
        params.push(supplyingBranch);
        query += ` AND LOWER(TRIM(t.to_branch)) = LOWER(TRIM($${params.length}))`;
      }

      // Only in-transit / dispatched awaiting receival confirmation
      if (!status || status === 'All') {
        query += ` AND t.status IN ('Dispatched', 'In-Transit', 'Partially Received', 'Partially Dispatched')`;
      }
    } else if (tab === 'sent_requests' || tab === 'sent' || tab === 'transfer_request') {
      // Sent Requests: Dedicated section for the requesting branch tracking its sent requests until completed
      if (targetBranch) {
        params.push(targetBranch);
        query += ` AND LOWER(TRIM(t.from_branch)) = LOWER(TRIM($${params.length}))`;
      }

      // Supplying branch filter (To Branch)
      const supplyingBranch = received_by || to_branch;
      if (supplyingBranch && supplyingBranch !== 'All') {
        params.push(supplyingBranch);
        query += ` AND LOWER(TRIM(t.to_branch)) = LOWER(TRIM($${params.length}))`;
      }

      // Active / in-progress until receiving completed:
      if (!status || status === 'All') {
        query += ` AND t.status NOT IN ('Completed', 'Complete', 'Received', 'Fully Received', 'Cancelled')`;
      }
    } else if (tab === 'today') {
      // Dedicated Today Requests Tab: all requests created for today across all statuses
      query += ` AND (COALESCE(t.request_date, t.created_at) AT TIME ZONE 'Asia/Riyadh')::date = (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Riyadh')::date`;
      if (!superUser) {
        params.push(userBranch);
        params.push(userBranch);
        query += ` AND (LOWER(TRIM(t.from_branch)) = LOWER(TRIM($${params.length - 1})) OR LOWER(TRIM(t.to_branch)) = LOWER(TRIM($${params.length})))`;
      } else if (effectiveBranch && effectiveBranch !== 'All') {
        params.push(effectiveBranch);
        params.push(effectiveBranch);
        query += ` AND (LOWER(TRIM(t.from_branch)) = LOWER(TRIM($${params.length - 1})) OR LOWER(TRIM(t.to_branch)) = LOWER(TRIM($${params.length})))`;
      }
    } else {
      // Master Logs & General Tab: Role isolation
      if (!superUser) {
        params.push(effectiveBranch);
        params.push(effectiveBranch);
        query += ` AND (LOWER(TRIM(t.from_branch)) = LOWER(TRIM($${params.length - 1})) OR LOWER(TRIM(t.to_branch)) = LOWER(TRIM($${params.length})))`;
      } else if (effectiveBranch) {
        // Superuser selected specific branch filter
        const direction = (branch_direction || 'all').toLowerCase();
        if (direction === 'sent') {
          params.push(effectiveBranch);
          query += ` AND LOWER(TRIM(t.from_branch)) = LOWER(TRIM($${params.length}))`;
        } else if (direction === 'received') {
          params.push(effectiveBranch);
          query += ` AND LOWER(TRIM(t.to_branch)) = LOWER(TRIM($${params.length}))`;
        } else {
          params.push(effectiveBranch);
          params.push(effectiveBranch);
          query += ` AND (LOWER(TRIM(t.from_branch)) = LOWER(TRIM($${params.length - 1})) OR LOWER(TRIM(t.to_branch)) = LOWER(TRIM($${params.length})))`;
        }
      }

      // Sent By (Origin Branch) filter
      const effSentBy = sent_by || from_branch;
      if (effSentBy && effSentBy !== 'All') {
        if (effSentBy === 'Other') {
          if (req.query.sent_by_custom && req.query.sent_by_custom.trim()) {
            params.push(`%${req.query.sent_by_custom.trim()}%`);
            query += ` AND t.from_branch ILIKE $${params.length}`;
          } else {
            query += ` AND t.from_branch NOT IN ('Branch 1', 'Branch 2', 'Branch 3', 'Central Kitchen')`;
          }
        } else {
          params.push(effSentBy);
          query += ` AND t.from_branch = $${params.length}`;
        }
      }

      // Received By (Destination Branch) filter
      const effRecBy = received_by || to_branch;
      if (effRecBy && effRecBy !== 'All') {
        if (effRecBy === 'Other') {
          if (req.query.received_by_custom && req.query.received_by_custom.trim()) {
            params.push(`%${req.query.received_by_custom.trim()}%`);
            query += ` AND t.to_branch ILIKE $${params.length}`;
          } else {
            query += ` AND t.to_branch NOT IN ('Branch 1', 'Branch 2', 'Branch 3', 'Central Kitchen')`;
          }
        } else {
          params.push(effRecBy);
          query += ` AND t.to_branch = $${params.length}`;
        }
      }
    }

    // Master Logs Tab: Only completed or cancelled/rejected requests (partially received requests NEVER appear in logs)
    if (tab === 'logs') {
      if (!status || status === 'All') {
        query += ` AND t.status IN ('Completed', 'Complete', 'Received', 'Fully Received', 'Cancelled', 'Rejected')`;
      } else {
        query += ` AND t.status NOT IN ('Pending', 'In Progress', 'Accepted', 'Partially Accepted', 'Dispatched', 'In-Transit', 'Partially Received', 'Partially Dispatched')`;
      }
    }

    // Status filter
    if (status && status !== 'All') {
      if (tab === 'incoming') {
        if (status === 'Pending') {
          query += ` AND (t.status = 'Pending' OR EXISTS (SELECT 1 FROM internal_branch_transfer_items ti WHERE ti.transfer_id = t.id AND (ti.item_status = 'Pending' OR ti.item_status IS NULL)))`;
        } else if (status === 'Accepted') {
          query += ` AND (t.status = 'Accepted' OR t.status = 'Partially Accepted' OR EXISTS (SELECT 1 FROM internal_branch_transfer_items ti WHERE ti.transfer_id = t.id AND ti.item_status = 'Accepted'))`;
        } else if (status === 'Ready to Process' || status === 'Ready for Dispatch' || status === 'Ready') {
          query += ` AND (t.status = 'Ready to Process' OR t.status = 'Partially Ready' OR t.status = 'Ready for Dispatch' OR EXISTS (SELECT 1 FROM internal_branch_transfer_items ti WHERE ti.transfer_id = t.id AND ti.item_status = 'Ready to Process'))`;
        } else if (status === 'Dispatched') {
          query += ` AND (t.status = 'Dispatched' OR t.status = 'Partially Dispatched' OR t.status = 'In-Transit')`;
        } else {
          params.push(status);
          query += ` AND t.status = $${params.length}`;
        }
      } else {
        params.push(status);
        query += ` AND t.status = $${params.length}`;
      }
    }

    // Request Type filter (All Types, Kitchen Request, Other Request, Branch Transfer)
    if (request_type && request_type !== 'All') {
      if (request_type === 'Branch Transfer' || request_type === 'Transfer Request') {
        query += ` AND (t.request_type = 'Branch Transfer' OR t.request_type = 'Transfer Request')`;
      } else if (request_type === 'Kitchen Request') {
        query += ` AND (t.request_type = 'Kitchen Request' OR t.to_branch ILIKE '%Kitchen%' OR t.from_branch ILIKE '%Kitchen%')`;
      } else if (request_type === 'Other Request') {
        query += ` AND (t.request_type = 'Other Request' OR t.to_branch = 'Other' OR t.from_branch = 'Other' OR t.is_external = TRUE)`;
      } else {
        params.push(request_type);
        query += ` AND t.request_type = $${params.length}`;
      }
    }

    // Priority filter (All, Normal, High, Urgent)
    if (priority && priority !== 'All') {
      params.push(priority);
      query += ` AND t.priority = $${params.length}`;
    }

    // Sent By User (Requester name or user ID)
    if (sent_by_user && sent_by_user.trim()) {
      params.push(`%${sent_by_user.trim()}%`);
      query += ` AND (t.requested_by_name ILIKE $${params.length} OR CAST(t.requested_by_user_id AS TEXT) = $${params.length})`;
    }

    // Received By User (Receiver name or user ID)
    if (received_by_user && received_by_user.trim()) {
      params.push(`%${received_by_user.trim()}%`);
      query += ` AND (t.received_by_name ILIKE $${params.length} OR CAST(t.received_by_user_id AS TEXT) = $${params.length})`;
    }

    // Date / Period filters
    if (period === 'today' || period === 'daily') {
      query += ` AND (t.request_date AT TIME ZONE 'Asia/Riyadh')::date = (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Riyadh')::date`;
    } else if (period === 'weekly') {
      query += ` AND t.request_date >= CURRENT_TIMESTAMP - INTERVAL '7 days'`;
    } else if (period === 'monthly') {
      query += ` AND t.request_date >= CURRENT_TIMESTAMP - INTERVAL '30 days'`;
    } else {
      if (from_date) {
        params.push(from_date);
        query += ` AND (t.request_date AT TIME ZONE 'Asia/Riyadh')::date >= $${params.length}::date`;
      }
      if (to_date) {
        params.push(to_date);
        query += ` AND (t.request_date AT TIME ZONE 'Asia/Riyadh')::date <= $${params.length}::date`;
      }
    }

    // Dish search filter
    if (dish_name && dish_name.trim()) {
      params.push(`%${dish_name.trim()}%`);
      query += ` AND EXISTS (
        SELECT 1 FROM internal_branch_transfer_items sub_ti 
        WHERE sub_ti.transfer_id = t.id AND sub_ti.dish_name ILIKE $${params.length}
      )`;
    }

    // General search filter
    if (search && search.trim()) {
      params.push(`%${search.trim()}%`);
      query += ` AND (
        t.transfer_id ILIKE $${params.length} 
        OR t.from_branch ILIKE $${params.length}
        OR t.to_branch ILIKE $${params.length}
        OR t.requested_by_name ILIKE $${params.length}
        OR EXISTS (
          SELECT 1 FROM internal_branch_transfer_items sub_ti 
          WHERE sub_ti.transfer_id = t.id AND sub_ti.dish_name ILIKE $${params.length}
        )
      )`;
    }

    let orderByClause = 'ORDER BY COALESCE(t.created_at, t.request_date) DESC, t.id DESC';
    if (tab === 'pending_receivals' || tab === 'receivals') {
      orderByClause = 'ORDER BY t.dispatched_at DESC NULLS LAST, COALESCE(t.updated_at, t.created_at) DESC, t.id DESC';
    } else if (tab === 'logs') {
      orderByClause = 'ORDER BY COALESCE(t.updated_at, t.created_at, t.request_date) DESC, t.id DESC';
    } else if (tab === 'incoming') {
      orderByClause = 'ORDER BY COALESCE(t.created_at, t.request_date) DESC, t.id DESC';
    } else if (tab === 'sent_requests' || tab === 'sent') {
      orderByClause = 'ORDER BY COALESCE(t.created_at, t.request_date) DESC, t.id DESC';
    }

    query += `
      GROUP BY t.id
      ${orderByClause}
      LIMIT 300
    `;

    const result = await pool.query(query, params);
    res.json(result.rows);
  } catch (err) {
    console.error('Error fetching transfers:', err);
    res.status(500).json({ error: 'Failed to fetch transfers', details: err.message });
  }
});

// GET /api/internal-branch/transfers/:id - Get single transfer details
router.get('/transfers/:id', authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;
    const tRes = await pool.query(`
      SELECT * FROM internal_branch_transfers WHERE id = $1 OR transfer_id = $1
    `, [id]);

    if (tRes.rows.length === 0) {
      return res.status(404).json({ error: 'Transfer not found' });
    }

    const transfer = tRes.rows[0];
    const itemsRes = await pool.query(`
      SELECT ti.*, 
        COALESCE(ti.image_url, i.image_url) as image_url, 
        COALESCE(ti.price, i.price) as price,
        COALESCE(ti.sku, i.short_code, CONCAT('SKU-', ti.item_id)) as sku,
        COALESCE(ti.barcode, '') as barcode,
        COALESCE(i.short_code, '') as short_code
      FROM internal_branch_transfer_items ti 
      LEFT JOIN items i ON ti.item_id = i.id
      WHERE ti.transfer_id = $1 
      ORDER BY ti.id ASC
    `, [transfer.id]);

    res.json({
      ...transfer,
      items: itemsRes.rows
    });
  } catch (err) {
    console.error('Error fetching transfer:', err);
    res.status(500).json({ error: 'Failed to fetch transfer' });
  }
});

// GET /api/internal-branch/transfers/:id/activity-logs - Get activity logs for a transfer
// GET /api/internal-branch/transfers/:id/receipt-history
// Per item: each time it was received (quantity this time, running total, who, role, when).
// From the activity log: metadata.receipts (exact); older receives are rebuilt from the totals
// those log lines carry; a total the log cannot explain is shown as one earlier receipt.
router.get('/transfers/:id/receipt-history', authenticateToken, async (req, res) => {
  try {
    const t = (await pool.query('SELECT id, from_branch, to_branch, received_by_name, received_at FROM internal_branch_transfers WHERE id = $1', [req.params.id])).rows[0];
    if (!t) return res.status(404).json({ error: 'Transfer not found' });
    const branch = String(req.user.branch || '').toLowerCase();
    if (!isSuperUser(req.user) && branch && branch !== 'all' && ![t.from_branch, t.to_branch].some(b => String(b || '').toLowerCase() === branch)) {
      return res.status(403).json({ error: 'Not allowed for your branch' });
    }
    const items = (await pool.query(`SELECT id, dish_name, uom, received_qty, received_by_name, received_at FROM internal_branch_transfer_items WHERE transfer_id = $1`, [t.id])).rows;
    const logs = (await pool.query(`
      SELECT action, performed_by_name, COALESCE(user_role, 'Staff') AS user_role, metadata, created_at
      FROM internal_branch_activity_logs
      WHERE transfer_id = $1 AND action IN ('PARCEL_RECEIVED', 'ITEM_RECEIVED')
      ORDER BY created_at ASC, id ASC`, [t.id])).rows;
    const byName = new Map(items.map(i => [String(i.dish_name || '').trim().toLowerCase(), i]));
    const totals = new Map(); // item id -> [{ after, by, role, at, exact, before }]
    const push = (id, e) => { if (!totals.has(id)) totals.set(id, []); totals.get(id).push(e); };
    for (const l of logs) {
      const m = l.metadata || {};
      const base = { by: l.performed_by_name, role: l.user_role, at: l.created_at };
      if (Array.isArray(m.receipts)) {
        m.receipts.forEach(rc => push(Number(rc.item_id), { ...base, after: Number(rc.after), before: Number(rc.before), exact: true }));
      } else if (l.action === 'ITEM_RECEIVED' && m.itemId) {
        push(Number(m.itemId), { ...base, after: Number(m.received_qty || 0) });
      } else if (Array.isArray(m.discrepancies)) {
        m.discrepancies.forEach(d => { const it = byName.get(String(d.dish_name || '').trim().toLowerCase()); if (it) push(Number(it.id), { ...base, after: Number(d.received_qty || 0) }); });
      }
    }
    const result = {};
    for (const it of items) {
      const events = totals.get(Number(it.id)) || [];
      const out = []; let last = 0;
      for (const e of events) {
        const before = e.exact ? e.before : last;
        const qty = Math.round((e.after - before) * 1000) / 1000;
        if (Math.abs(qty) > 0.0001) out.push({ qty, total: e.after, by: e.by, role: e.role, at: e.at });
        last = e.after;
      }
      const current = Number(it.received_qty || 0);
      if (current - last > 0.0001) {
        // received before these log lines existed (or not logged per item)
        out.unshift({ qty: Math.round((current - last) * 1000) / 1000, total: current - last, by: it.received_by_name || t.received_by_name || null, role: null, at: it.received_at || t.received_at || null, approximate: true });
      }
      result[it.id] = { dish_name: it.dish_name, uom: it.uom, received_total: current, receipts: out };
    }
    res.json(result);
  } catch (err) {
    console.error('Error reading receipt history:', err);
    res.status(500).json({ error: 'Failed to read receipt history' });
  }
});

router.get('/transfers/:id/activity-logs', authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;
    const logsRes = await pool.query(`
      SELECT 
        id,
        transfer_id,
        action,
        action AS action_type,
        details,
        details AS description,
        from_branch,
        to_branch,
        performed_by_id,
        performed_by_name,
        performed_by_name AS user_name,
        COALESCE(user_role, 'Staff') AS user_role,
        previous_value,
        new_value,
        reason,
        metadata,
        created_at
      FROM internal_branch_activity_logs 
      WHERE transfer_id = $1 
      ORDER BY created_at DESC
    `, [id]);
    res.json(logsRes.rows);
  } catch (err) {
    console.error('Error fetching transfer activity logs:', err);
    res.status(500).json({ error: 'Failed to fetch activity logs' });
  }
});

// Helper to recalculate overall transfer status based on item statuses
async function recalculateTransferStatus(client, transferId) {
  const itemsRes = await client.query(`
    SELECT id, dish_name, item_status, requested_qty, accepted_qty, rejected_qty, sent_qty, dispatched_qty, received_qty, pending_receive_qty, rejected_receive_qty
    FROM internal_branch_transfer_items
    WHERE transfer_id = $1
  `, [transferId]);

  const items = itemsRes.rows;
  if (items.length === 0) return 'Pending';

  const transferRes = await client.query(`SELECT status FROM internal_branch_transfers WHERE id = $1`, [transferId]);
  const currentStatus = transferRes.rows[0]?.status || 'Pending';

  // Check receiving status first if items were dispatched
  const dispatchedItems = items.filter(it => (parseFloat(it.dispatched_qty || it.sent_qty || 0) > 0));
  const hasRemainingUnfinishedItems = items.some(it => !['Received', 'Fully Received', 'Rejected'].includes(it.item_status));
  const allItemsRejected = items.every(it => it.item_status === 'Rejected');

  if (dispatchedItems.length > 0) {
    const allDispatchedReceived = dispatchedItems.every(it => it.item_status === 'Fully Received' || it.item_status === 'Received');
    const anyDispatchedReceived = dispatchedItems.some(it => parseFloat(it.received_qty || 0) > 0);
    const anyPendingReceive = dispatchedItems.some(it => it.item_status === 'Pending Receive' || parseFloat(it.pending_receive_qty || 0) > 0);

    if (allItemsRejected) {
      await client.query(`UPDATE internal_branch_transfers SET status = 'Rejected', updated_at = CURRENT_TIMESTAMP WHERE id = $1`, [transferId]);
      return 'Rejected';
    }

    // Only mark overall transfer as Completed if ALL items in the entire transfer are received/rejected
    if (allDispatchedReceived && !anyPendingReceive && !hasRemainingUnfinishedItems) {
      await client.query(`UPDATE internal_branch_transfers SET status = 'Completed', updated_at = CURRENT_TIMESTAMP WHERE id = $1`, [transferId]);
      return 'Completed';
    }
    if (anyDispatchedReceived || anyPendingReceive || (allDispatchedReceived && hasRemainingUnfinishedItems)) {
      await client.query(`UPDATE internal_branch_transfers SET status = 'Partially Received', updated_at = CURRENT_TIMESTAMP WHERE id = $1`, [transferId]);
      return 'Partially Received';
    }

    const allReadyDispatched = items.filter(it => !['Dispatched', 'Partially Dispatched', 'Received', 'Fully Received', 'Rejected'].includes(it.item_status)).length === 0;
    const finalDispStatus = allReadyDispatched ? 'Dispatched' : 'Partially Dispatched';
    await client.query(`UPDATE internal_branch_transfers SET status = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2`, [finalDispStatus, transferId]);
    return finalDispStatus;
  }

  // Pre-dispatch stage: Acceptance / Ready to Process / Rejection
  const readyItems = items.filter(it => it.item_status === 'Ready to Process');
  const acceptedItems = items.filter(it => it.item_status === 'Accepted' || it.item_status === 'Preparing');
  const rejectedItems = items.filter(it => it.item_status === 'Rejected');
  const pendingItems = items.filter(it => !it.item_status || it.item_status === 'Pending');

  let newStatus = 'Pending';
  if (rejectedItems.length === items.length) {
    newStatus = 'Rejected';
  } else if (readyItems.length > 0 && (readyItems.length + rejectedItems.length === items.length)) {
    newStatus = 'Ready to Process';
  } else if (acceptedItems.length > 0 && (acceptedItems.length + rejectedItems.length === items.length)) {
    newStatus = 'Accepted';
  } else if (readyItems.length > 0) {
    newStatus = 'Partially Ready';
  } else if (acceptedItems.length > 0) {
    newStatus = 'Partially Accepted';
  } else {
    newStatus = 'Pending';
  }

  await client.query(`UPDATE internal_branch_transfers SET status = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2`, [newStatus, transferId]);
  return newStatus;
}

// PUT /api/internal-branch/transfers/:id/items/:itemId/accept - Accept single item (supports quantity modification with mandatory reason)
router.put('/transfers/:id/items/:itemId/accept', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id, itemId } = req.params;
    const { accepted_qty, modification_reason } = req.body;
    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found' });
    }
    const transfer = tRes.rows[0];
    const superUser = isSuperUser(req.user);
    const userBranch = req.user.branch;

    if (!superUser && userBranch && userBranch !== 'All' && userBranch !== transfer.to_branch) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: `Unauthorized. Only supplying branch "${transfer.to_branch}" can accept items.` });
    }

    const userName = req.user.name || req.user.username || 'Kitchen Staff';

    const itemRes = await client.query(`
      SELECT * FROM internal_branch_transfer_items WHERE id = $1 AND transfer_id = $2 FOR UPDATE
    `, [itemId, id]);

    if (itemRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer item not found' });
    }

    const item = itemRes.rows[0];
    const reqQty = parseFloat(item.requested_qty || 0);
    const finalAcceptedQty = accepted_qty !== undefined && accepted_qty !== null && accepted_qty !== ''
      ? Number(accepted_qty)
      : reqQty;

    if (!Number.isFinite(finalAcceptedQty) || finalAcceptedQty < 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Accepted quantity must be a non-negative number.' });
    }

    // Validation: If accepted quantity differs from requested quantity (reduced or increased), mandatory reason is required
    const isModified = Math.abs(finalAcceptedQty - reqQty) > 0.0001;
    const cleanModReason = (modification_reason || '').trim();
    if (isModified && !hasMinimumReasonWords(cleanModReason)) {
      await client.query('ROLLBACK');
      return res.status(400).json({ 
        error: `A reason of at least three words is required when modifying the requested quantity from ${reqQty} to ${finalAcceptedQty} ${item.uom}.`
      });
    }

    let currentHistory = Array.isArray(item.quantity_history) ? item.quantity_history : [];
    if (typeof item.quantity_history === 'string') {
      try { currentHistory = JSON.parse(item.quantity_history); } catch(e) {}
    }
    if (isModified) {
      currentHistory.push({
        prev_qty: reqQty,
        new_qty: finalAcceptedQty,
        author: userName,
        timestamp: new Date().toISOString(),
        reason: cleanModReason
      });
    }

    const updateItemRes = await client.query(`
      UPDATE internal_branch_transfer_items
      SET item_status = 'Accepted',
          accepted_qty = $1,
          confirmed_qty = $1,
          rejected_qty = 0,
          rejection_reason = NULL,
          modification_reason = $2,
          accepted_by_name = $3,
          accepted_at = CURRENT_TIMESTAMP,
          quantity_history = $4
      WHERE id = $5 AND transfer_id = $6
      RETURNING *
    `, [finalAcceptedQty, isModified ? cleanModReason : null, userName, JSON.stringify(currentHistory), itemId, id]);

    const updatedItem = updateItemRes.rows[0];
    const overallStatus = await recalculateTransferStatus(client, id);

    const modDetails = isModified 
      ? ` (qty modified from ${reqQty} to ${finalAcceptedQty} ${item.uom}: "${cleanModReason}")` 
      : ` (${finalAcceptedQty} ${item.uom})`;

    await logTransferActivity(client, {
      transferId: transfer.id,
      action: 'ITEM_ACCEPTED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: item.item_status || 'Pending',
      newValue: 'Accepted',
      details: `Item "${item.dish_name}" accepted${modDetails} by ${userName}. Request status is now "${overallStatus}".`
    });

    await client.query('COMMIT');

    const fullItems = await pool.query(`
      SELECT ti.*,
        COALESCE(ti.sku, i.short_code, CONCAT('SKU-', ti.item_id)) as sku,
        COALESCE(ti.barcode, '') as barcode,
        COALESCE(i.short_code, '') as short_code,
        COALESCE(ti.image_url, i.image_url) as image_url,
        COALESCE(ti.price, i.price) as price
      FROM internal_branch_transfer_items ti
      LEFT JOIN items i ON ti.item_id = i.id
      WHERE ti.transfer_id = $1
      ORDER BY ti.id ASC
    `, [id]);
    const fullTransfer = await pool.query(`SELECT * FROM internal_branch_transfers WHERE id = $1`, [id]);

    const payload = { ...fullTransfer.rows[0], items: fullItems.rows };
    if (req.io) {
      req.io.emit('internal_transfer_item_accepted', { transferId: id, itemId, updatedItem, overallStatus, payload });
      req.io.emit('internal_transfer_updated', payload);
    }
    res.json(payload);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error accepting item:', err);
    res.status(500).json({ error: err.message || 'Failed to accept item' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/items/:itemId/modify-time - Supplying branch updates item need-by time
router.put('/transfers/:id/items/:itemId/modify-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id, itemId } = req.params;
    const { needed_by_time, reason } = req.body;

    if (!needed_by_time || !String(needed_by_time).trim()) {
      return res.status(400).json({ error: 'New Need By Time is required.' });
    }

    await client.query('BEGIN');

    const itRes = await client.query(`SELECT * FROM internal_branch_transfer_items WHERE id = $1 AND transfer_id = $2 FOR UPDATE`, [itemId, id]);
    if (itRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer item not found.' });
    }
    const currentItem = itRes.rows[0];

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];

    const origTime = currentItem.original_needed_by_time || currentItem.needed_by_time || transfer.needed_by_time || 'ASAP';
    const modifierName = req.user.name || req.user.username || 'Supplying Staff';

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP
      WHERE id = $5 AND transfer_id = $6
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, itemId, id]);

    await client.query(`
      UPDATE internal_branch_transfers
      SET time_status = 'Time Updated',
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `, [id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ITEM_TIME_MODIFIED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: origTime,
      newValue: String(needed_by_time).trim(),
      reason: reason || 'Delivery time modified by supplying branch',
      details: `Item "${currentItem.dish_name}" need-by time changed from "${origTime}" to "${String(needed_by_time).trim()}" by ${modifierName}. Approval Required.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_updated', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error modifying item time:', err);
    res.status(500).json({ error: 'Failed to modify item need-by time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/modify-all-times - Supplying branch updates need-by time for all items
router.put('/transfers/:id/modify-all-times', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    const { needed_by_time, reason } = req.body;

    if (!needed_by_time || !String(needed_by_time).trim()) {
      return res.status(400).json({ error: 'New Need By Time is required.' });
    }

    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];
    const modifierName = req.user.name || req.user.username || 'Supplying Staff';
    const origTime = transfer.original_needed_by_time || transfer.needed_by_time || 'ASAP';

    await client.query(`
      UPDATE internal_branch_transfers
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $5
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, id]);

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP
      WHERE transfer_id = $5
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ALL_TIMES_MODIFIED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: origTime,
      newValue: String(needed_by_time).trim(),
      reason: reason || 'All items delivery time modified by supplying branch',
      details: `All items need-by time changed to "${String(needed_by_time).trim()}" by ${modifierName}. Approval Required.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_updated', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error modifying all times:', err);
    res.status(500).json({ error: 'Failed to modify all items need-by time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/items/:itemId/approve-time - Requesting branch approves modified item time
router.put('/transfers/:id/items/:itemId/approve-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id, itemId } = req.params;
    await client.query('BEGIN');

    const itRes = await client.query(`SELECT * FROM internal_branch_transfer_items WHERE id = $1 AND transfer_id = $2 FOR UPDATE`, [itemId, id]);
    if (itRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Item not found.' });
    }
    const item = itRes.rows[0];
    const newTime = item.proposed_needed_by_time || item.needed_by_time;
    const approverName = req.user.name || req.user.username || 'Requesting Branch';

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          time_modified_at = CURRENT_TIMESTAMP
      WHERE id = $1 AND transfer_id = $2
    `, [itemId, id]);

    const pendingTimes = await client.query(`
      SELECT COUNT(*) as count FROM internal_branch_transfer_items
      WHERE transfer_id = $1 AND time_status = 'Time Updated'
    `, [id]);

    if (parseInt(pendingTimes.rows[0].count) === 0) {
      await client.query(`
        UPDATE internal_branch_transfers
        SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
            time_status = 'Approved',
            updated_at = CURRENT_TIMESTAMP
        WHERE id = $1
      `, [id]);
    }

    await logTransferActivity(client, {
      transferId: id,
      action: 'ITEM_TIME_APPROVED',
      fromBranch: req.user.branch,
      toBranch: '',
      user: req.user,
      userRole: req.user.role,
      previousValue: item.original_needed_by_time,
      newValue: newTime,
      reason: 'Modified time approved by requesting branch',
      details: `Item "${item.dish_name}" modified need-by time (${newTime}) approved by ${approverName}.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_approved', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error approving item time:', err);
    res.status(500).json({ error: 'Failed to approve item time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/approve-time - Requesting branch approves all modified times
router.put('/transfers/:id/approve-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];
    const newTime = transfer.proposed_needed_by_time || transfer.needed_by_time;
    const approverName = req.user.name || req.user.username || 'Requesting Branch';

    await client.query(`
      UPDATE internal_branch_transfers
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `, [id]);

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          time_modified_at = CURRENT_TIMESTAMP
      WHERE transfer_id = $1
    `, [id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ALL_TIMES_APPROVED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: transfer.original_needed_by_time,
      newValue: newTime,
      reason: 'Modified delivery time approved by requesting branch',
      details: `All items modified need-by time (${newTime}) approved by ${approverName}.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_approved', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error approving all times:', err);
    res.status(500).json({ error: 'Failed to approve transfer time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/items/:itemId/reject - Reject single item (mandatory rejection reason required)
router.put('/transfers/:id/items/:itemId/reject', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id, itemId } = req.params;
    const { rejection_reason } = req.body;

    const cleanReason = (rejection_reason || '').trim();
    if (!cleanReason) {
      return res.status(400).json({ error: 'A rejection reason is mandatory before rejecting an item.' });
    }

    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found' });
    }
    const transfer = tRes.rows[0];
    const superUser = isSuperUser(req.user);
    const userBranch = req.user.branch;

    if (!superUser && userBranch && userBranch !== 'All' && userBranch !== transfer.to_branch) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: `Unauthorized. Only supplying branch "${transfer.to_branch}" can reject items.` });
    }

    const userName = req.user.name || req.user.username || 'Kitchen Staff';

    const itemRes = await client.query(`
      SELECT * FROM internal_branch_transfer_items WHERE id = $1 AND transfer_id = $2 FOR UPDATE
    `, [itemId, id]);

    if (itemRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer item not found' });
    }

    const item = itemRes.rows[0];
    const reqQty = parseFloat(item.requested_qty || 0);

    const updateItemRes = await client.query(`
      UPDATE internal_branch_transfer_items
      SET item_status = 'Rejected',
          rejected_qty = $1,
          accepted_qty = 0,
          confirmed_qty = 0,
          rejection_reason = $2,
          rejected_by_name = $3,
          rejected_at = CURRENT_TIMESTAMP
      WHERE id = $4 AND transfer_id = $5
      RETURNING *
    `, [reqQty, cleanReason, userName, itemId, id]);

    const updatedItem = updateItemRes.rows[0];
    const overallStatus = await recalculateTransferStatus(client, id);

    await logTransferActivity(client, {
      transferId: transfer.id,
      action: 'ITEM_REJECTED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: item.item_status || 'Pending',
      newValue: 'Rejected',
      reason: cleanReason,
      details: `Item "${item.dish_name}" rejected by ${userName}. Reason: "${cleanReason}". Request status is now "${overallStatus}".`
    });

    await client.query('COMMIT');

    const fullItems = await pool.query(`
      SELECT ti.*,
        COALESCE(ti.sku, i.short_code, CONCAT('SKU-', ti.item_id)) as sku,
        COALESCE(ti.barcode, '') as barcode,
        COALESCE(i.short_code, '') as short_code,
        COALESCE(ti.image_url, i.image_url) as image_url,
        COALESCE(ti.price, i.price) as price
      FROM internal_branch_transfer_items ti
      LEFT JOIN items i ON ti.item_id = i.id
      WHERE ti.transfer_id = $1
      ORDER BY ti.id ASC
    `, [id]);
    const fullTransfer = await pool.query(`SELECT * FROM internal_branch_transfers WHERE id = $1`, [id]);

    const payload = { ...fullTransfer.rows[0], items: fullItems.rows };
    if (req.io) {
      req.io.emit('internal_transfer_item_rejected', { transferId: id, itemId, updatedItem, overallStatus, payload });
      req.io.emit('internal_transfer_updated', payload);
    }
    res.json(payload);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error rejecting item:', err);
    res.status(500).json({ error: err.message || 'Failed to reject item' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/items/:itemId/modify-time - Supplying branch updates item need-by time
router.put('/transfers/:id/items/:itemId/modify-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id, itemId } = req.params;
    const { needed_by_time, reason } = req.body;

    if (!needed_by_time || !String(needed_by_time).trim()) {
      return res.status(400).json({ error: 'New Need By Time is required.' });
    }

    await client.query('BEGIN');

    const itRes = await client.query(`SELECT * FROM internal_branch_transfer_items WHERE id = $1 AND transfer_id = $2 FOR UPDATE`, [itemId, id]);
    if (itRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer item not found.' });
    }
    const currentItem = itRes.rows[0];

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];

    const origTime = currentItem.original_needed_by_time || currentItem.needed_by_time || transfer.needed_by_time || 'ASAP';
    const modifierName = req.user.name || req.user.username || 'Supplying Staff';

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP
      WHERE id = $5 AND transfer_id = $6
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, itemId, id]);

    await client.query(`
      UPDATE internal_branch_transfers
      SET time_status = 'Time Updated',
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `, [id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ITEM_TIME_MODIFIED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: origTime,
      newValue: String(needed_by_time).trim(),
      reason: reason || 'Delivery time modified by supplying branch',
      details: `Item "${currentItem.dish_name}" need-by time changed from "${origTime}" to "${String(needed_by_time).trim()}" by ${modifierName}. Approval Required.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_updated', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error modifying item time:', err);
    res.status(500).json({ error: 'Failed to modify item need-by time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/modify-all-times - Supplying branch updates need-by time for all items
router.put('/transfers/:id/modify-all-times', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    const { needed_by_time, reason } = req.body;

    if (!needed_by_time || !String(needed_by_time).trim()) {
      return res.status(400).json({ error: 'New Need By Time is required.' });
    }

    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];
    const modifierName = req.user.name || req.user.username || 'Supplying Staff';
    const origTime = transfer.original_needed_by_time || transfer.needed_by_time || 'ASAP';

    await client.query(`
      UPDATE internal_branch_transfers
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $5
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, id]);

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP
      WHERE transfer_id = $5
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ALL_TIMES_MODIFIED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: origTime,
      newValue: String(needed_by_time).trim(),
      reason: reason || 'All items delivery time modified by supplying branch',
      details: `All items need-by time changed to "${String(needed_by_time).trim()}" by ${modifierName}. Approval Required.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_updated', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error modifying all times:', err);
    res.status(500).json({ error: 'Failed to modify all items need-by time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/items/:itemId/approve-time - Requesting branch approves modified item time
router.put('/transfers/:id/items/:itemId/approve-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id, itemId } = req.params;
    await client.query('BEGIN');

    const itRes = await client.query(`SELECT * FROM internal_branch_transfer_items WHERE id = $1 AND transfer_id = $2 FOR UPDATE`, [itemId, id]);
    if (itRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Item not found.' });
    }
    const item = itRes.rows[0];
    const newTime = item.proposed_needed_by_time || item.needed_by_time;
    const approverName = req.user.name || req.user.username || 'Requesting Branch';

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          time_modified_at = CURRENT_TIMESTAMP
      WHERE id = $1 AND transfer_id = $2
    `, [itemId, id]);

    const pendingTimes = await client.query(`
      SELECT COUNT(*) as count FROM internal_branch_transfer_items
      WHERE transfer_id = $1 AND time_status = 'Time Updated'
    `, [id]);

    if (parseInt(pendingTimes.rows[0].count) === 0) {
      await client.query(`
        UPDATE internal_branch_transfers
        SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
            time_status = 'Approved',
            updated_at = CURRENT_TIMESTAMP
        WHERE id = $1
      `, [id]);
    }

    await logTransferActivity(client, {
      transferId: id,
      action: 'ITEM_TIME_APPROVED',
      fromBranch: req.user.branch,
      toBranch: '',
      user: req.user,
      userRole: req.user.role,
      previousValue: item.original_needed_by_time,
      newValue: newTime,
      reason: 'Modified time approved by requesting branch',
      details: `Item "${item.dish_name}" modified need-by time (${newTime}) approved by ${approverName}.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_approved', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error approving item time:', err);
    res.status(500).json({ error: 'Failed to approve item time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/approve-time - Requesting branch approves all modified times
router.put('/transfers/:id/approve-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];
    const newTime = transfer.proposed_needed_by_time || transfer.needed_by_time;
    const approverName = req.user.name || req.user.username || 'Requesting Branch';

    await client.query(`
      UPDATE internal_branch_transfers
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `, [id]);

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          time_modified_at = CURRENT_TIMESTAMP
      WHERE transfer_id = $1
    `, [id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ALL_TIMES_APPROVED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: transfer.original_needed_by_time,
      newValue: newTime,
      reason: 'Modified delivery time approved by requesting branch',
      details: `All items modified need-by time (${newTime}) approved by ${approverName}.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_approved', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error approving all times:', err);
    res.status(500).json({ error: 'Failed to approve transfer time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/batch-process-items - Accept & Done batch processor (item-level independent decisions)
router.put('/transfers/:id/batch-process-items', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    const { decisions } = req.body; // Array of { item_id, action: 'Accept'|'Reject'|'Pending', accepted_qty, modification_reason, rejection_reason }

    if (!decisions || !Array.isArray(decisions) || decisions.length === 0) {
      return res.status(400).json({ error: 'No item decisions provided.' });
    }

    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found' });
    }
    const transfer = tRes.rows[0];
    const superUser = isSuperUser(req.user);
    const userBranch = req.user.branch;

    if (!superUser && userBranch && userBranch !== 'All' && userBranch !== transfer.to_branch) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: `Unauthorized. Only supplying branch "${transfer.to_branch}" can process items.` });
    }

    const userName = req.user.name || req.user.username || 'Kitchen Staff';
    const processedSummaries = [];

    for (const dec of decisions) {
      const itemId = dec.item_id || dec.id;
      const action = (dec.action || '').trim();

      if (!itemId || !['Accept', 'Reject', 'Pending'].includes(action)) {
        continue;
      }

      // If action is Pending, do NOT modify this item at all!
      if (action === 'Pending') {
        continue;
      }

      const itemRes = await client.query(`
        SELECT * FROM internal_branch_transfer_items WHERE id = $1 AND transfer_id = $2 FOR UPDATE
      `, [itemId, id]);

      if (itemRes.rows.length === 0) {
        continue;
      }

      const item = itemRes.rows[0];
      const reqQty = parseFloat(item.requested_qty || 0);

      if (action === 'Accept') {
        const finalAcceptedQty = dec.accepted_qty !== undefined && dec.accepted_qty !== null && dec.accepted_qty !== ''
          ? Number(dec.accepted_qty)
          : reqQty;

        if (!Number.isFinite(finalAcceptedQty) || finalAcceptedQty < 0) {
          await client.query('ROLLBACK');
          return res.status(400).json({ error: `Accepted quantity for "${item.dish_name}" must be a non-negative number.` });
        }

        const isModified = Math.abs(finalAcceptedQty - reqQty) > 0.0001;
        const cleanModReason = (dec.modification_reason || '').trim();
        if (isModified && !hasMinimumReasonWords(cleanModReason)) {
          await client.query('ROLLBACK');
          return res.status(400).json({
            error: `A reason of at least three words is required when modifying quantity for "${item.dish_name}" from ${reqQty} to ${finalAcceptedQty} ${item.uom}.`
          });
        }

        let currentHistory = Array.isArray(item.quantity_history) ? item.quantity_history : [];
        if (typeof item.quantity_history === 'string') {
          try { currentHistory = JSON.parse(item.quantity_history); } catch (e) {}
        }
        if (isModified) {
          currentHistory.push({
            prev_qty: reqQty,
            new_qty: finalAcceptedQty,
            author: userName,
            timestamp: new Date().toISOString(),
            reason: cleanModReason
          });
        }

        await client.query(`
          UPDATE internal_branch_transfer_items
          SET item_status = 'Accepted',
              accepted_qty = $1,
              confirmed_qty = $1,
              rejected_qty = 0,
              rejection_reason = NULL,
              modification_reason = $2,
              accepted_by_name = $3,
              accepted_at = CURRENT_TIMESTAMP,
              quantity_history = $4
          WHERE id = $5 AND transfer_id = $6
        `, [finalAcceptedQty, isModified ? cleanModReason : null, userName, JSON.stringify(currentHistory), itemId, id]);

        processedSummaries.push(`"${item.dish_name}" Accepted (${finalAcceptedQty} ${item.uom}${isModified ? ` mod: ${cleanModReason}` : ''})`);
      } else if (action === 'Reject') {
        const cleanRejReason = (dec.rejection_reason || '').trim();
        if (!cleanRejReason) {
          await client.query('ROLLBACK');
          return res.status(400).json({
            error: `A rejection reason is mandatory before rejecting "${item.dish_name}".`
          });
        }

        await client.query(`
          UPDATE internal_branch_transfer_items
          SET item_status = 'Rejected',
              rejected_qty = $1,
              accepted_qty = 0,
              confirmed_qty = 0,
              rejection_reason = $2,
              rejected_by_name = $3,
              rejected_at = CURRENT_TIMESTAMP
          WHERE id = $4 AND transfer_id = $5
        `, [reqQty, cleanRejReason, userName, itemId, id]);

        processedSummaries.push(`"${item.dish_name}" Rejected (Reason: ${cleanRejReason})`);
      }
    }

    const overallStatus = await recalculateTransferStatus(client, id);

    if (processedSummaries.length > 0) {
      await logTransferActivity(client, {
        transferId: transfer.id,
        action: 'BATCH_ITEMS_PROCESSED',
        fromBranch: transfer.from_branch,
        toBranch: transfer.to_branch,
        user: req.user,
        userRole: req.user.role,
        previousValue: transfer.status,
        newValue: overallStatus,
        details: `Accept and Done processed by ${userName}: ${processedSummaries.join('; ')}. Request status: "${overallStatus}".`
      });
    }

    await client.query('COMMIT');

    const fullItems = await pool.query(`
      SELECT ti.*,
        COALESCE(ti.sku, i.short_code, CONCAT('SKU-', ti.item_id)) as sku,
        COALESCE(ti.barcode, '') as barcode,
        COALESCE(i.short_code, '') as short_code,
        COALESCE(ti.image_url, i.image_url) as image_url,
        COALESCE(ti.price, i.price) as price
      FROM internal_branch_transfer_items ti
      LEFT JOIN items i ON ti.item_id = i.id
      WHERE ti.transfer_id = $1
      ORDER BY ti.id ASC
    `, [id]);
    const fullTransfer = await pool.query(`SELECT * FROM internal_branch_transfers WHERE id = $1`, [id]);

    const payload = { ...fullTransfer.rows[0], items: fullItems.rows };
    if (req.io) {
      req.io.emit('internal_transfer_updated', payload);
    }
    res.json(payload);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error in batch-process-items:', err);
    res.status(500).json({ error: err.message || 'Failed to batch process items' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/items/:itemId/modify-time - Supplying branch updates item need-by time
router.put('/transfers/:id/items/:itemId/modify-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id, itemId } = req.params;
    const { needed_by_time, reason } = req.body;

    if (!needed_by_time || !String(needed_by_time).trim()) {
      return res.status(400).json({ error: 'New Need By Time is required.' });
    }

    await client.query('BEGIN');

    const itRes = await client.query(`SELECT * FROM internal_branch_transfer_items WHERE id = $1 AND transfer_id = $2 FOR UPDATE`, [itemId, id]);
    if (itRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer item not found.' });
    }
    const currentItem = itRes.rows[0];

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];

    const origTime = currentItem.original_needed_by_time || currentItem.needed_by_time || transfer.needed_by_time || 'ASAP';
    const modifierName = req.user.name || req.user.username || 'Supplying Staff';

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP
      WHERE id = $5 AND transfer_id = $6
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, itemId, id]);

    await client.query(`
      UPDATE internal_branch_transfers
      SET time_status = 'Time Updated',
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `, [id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ITEM_TIME_MODIFIED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: origTime,
      newValue: String(needed_by_time).trim(),
      reason: reason || 'Delivery time modified by supplying branch',
      details: `Item "${currentItem.dish_name}" need-by time changed from "${origTime}" to "${String(needed_by_time).trim()}" by ${modifierName}. Approval Required.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_updated', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error modifying item time:', err);
    res.status(500).json({ error: 'Failed to modify item need-by time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/modify-all-times - Supplying branch updates need-by time for all items
router.put('/transfers/:id/modify-all-times', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    const { needed_by_time, reason } = req.body;

    if (!needed_by_time || !String(needed_by_time).trim()) {
      return res.status(400).json({ error: 'New Need By Time is required.' });
    }

    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];
    const modifierName = req.user.name || req.user.username || 'Supplying Staff';
    const origTime = transfer.original_needed_by_time || transfer.needed_by_time || 'ASAP';

    await client.query(`
      UPDATE internal_branch_transfers
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $5
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, id]);

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP
      WHERE transfer_id = $5
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ALL_TIMES_MODIFIED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: origTime,
      newValue: String(needed_by_time).trim(),
      reason: reason || 'All items delivery time modified by supplying branch',
      details: `All items need-by time changed to "${String(needed_by_time).trim()}" by ${modifierName}. Approval Required.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_updated', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error modifying all times:', err);
    res.status(500).json({ error: 'Failed to modify all items need-by time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/items/:itemId/approve-time - Requesting branch approves modified item time
router.put('/transfers/:id/items/:itemId/approve-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id, itemId } = req.params;
    await client.query('BEGIN');

    const itRes = await client.query(`SELECT * FROM internal_branch_transfer_items WHERE id = $1 AND transfer_id = $2 FOR UPDATE`, [itemId, id]);
    if (itRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Item not found.' });
    }
    const item = itRes.rows[0];
    const newTime = item.proposed_needed_by_time || item.needed_by_time;
    const approverName = req.user.name || req.user.username || 'Requesting Branch';

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          time_modified_at = CURRENT_TIMESTAMP
      WHERE id = $1 AND transfer_id = $2
    `, [itemId, id]);

    const pendingTimes = await client.query(`
      SELECT COUNT(*) as count FROM internal_branch_transfer_items
      WHERE transfer_id = $1 AND time_status = 'Time Updated'
    `, [id]);

    if (parseInt(pendingTimes.rows[0].count) === 0) {
      await client.query(`
        UPDATE internal_branch_transfers
        SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
            time_status = 'Approved',
            updated_at = CURRENT_TIMESTAMP
        WHERE id = $1
      `, [id]);
    }

    await logTransferActivity(client, {
      transferId: id,
      action: 'ITEM_TIME_APPROVED',
      fromBranch: req.user.branch,
      toBranch: '',
      user: req.user,
      userRole: req.user.role,
      previousValue: item.original_needed_by_time,
      newValue: newTime,
      reason: 'Modified time approved by requesting branch',
      details: `Item "${item.dish_name}" modified need-by time (${newTime}) approved by ${approverName}.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_approved', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error approving item time:', err);
    res.status(500).json({ error: 'Failed to approve item time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/approve-time - Requesting branch approves all modified times
router.put('/transfers/:id/approve-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];
    const newTime = transfer.proposed_needed_by_time || transfer.needed_by_time;
    const approverName = req.user.name || req.user.username || 'Requesting Branch';

    await client.query(`
      UPDATE internal_branch_transfers
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `, [id]);

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          time_modified_at = CURRENT_TIMESTAMP
      WHERE transfer_id = $1
    `, [id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ALL_TIMES_APPROVED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: transfer.original_needed_by_time,
      newValue: newTime,
      reason: 'Modified delivery time approved by requesting branch',
      details: `All items modified need-by time (${newTime}) approved by ${approverName}.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_approved', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error approving all times:', err);
    res.status(500).json({ error: 'Failed to approve transfer time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/clear-all - Cancel and clear all active/pending requests across branches (Transfer logs preserved)
router.put('/transfers/clear-all', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const superUser = isSuperUser(req.user);
    if (!superUser) {
      return res.status(403).json({ error: 'Unauthorized. Only Admin and Developer accounts can perform Clear All.' });
    }

    const { reason, cancellation_reason } = req.body;
    const authorName = req.user.name || req.user.username || 'Admin';
    const clearReason = (cancellation_reason || reason || '').trim() || 'Admin Clear All Active Transfers';

    await client.query('BEGIN');

    // 1. Fetch all active transfer IDs (NOT Completed, Cancelled, or Rejected)
    const activeRes = await client.query(`
      SELECT id, transfer_id, from_branch, to_branch, status 
      FROM internal_branch_transfers 
      WHERE status NOT IN ('Completed', 'Cancelled', 'Rejected')
      FOR UPDATE
    `);

    const clearedCount = activeRes.rows.length;

    if (clearedCount > 0) {
      const activeIds = activeRes.rows.map(r => r.id);

      // 2. Mark active transfers as Cancelled
      await client.query(`
        UPDATE internal_branch_transfers
        SET status = 'Cancelled',
            cancellation_reason = $1,
            cancelled_by = $2,
            cancelled_at = CURRENT_TIMESTAMP
        WHERE id = ANY($3::int[])
      `, [clearReason, authorName, activeIds]);

      // 3. Mark items of those transfers as Cancelled if not already finalized
      await client.query(`
        UPDATE internal_branch_transfer_items
        SET item_status = 'Cancelled',
            rejection_reason = COALESCE(rejection_reason, $1)
        WHERE transfer_id = ANY($2::int[]) 
          AND (item_status IS NULL OR item_status NOT IN ('Completed', 'Rejected'))
      `, [clearReason, activeIds]);

      // 4. Log transfer activity for audit trail
      for (const t of activeRes.rows) {
        await logTransferActivity(client, {
          transferId: t.id,
          action: 'CLEAR_ALL_CANCELLED',
          fromBranch: t.from_branch,
          toBranch: t.to_branch,
          user: req.user,
          userRole: req.user.role,
          previousValue: t.status,
          newValue: 'Cancelled',
          reason: clearReason,
          details: `Active transfer #${t.transfer_id} cleared by ${authorName}. Reason: "${clearReason}". Transfer logs preserved.`
        });
      }
    }

    await client.query('COMMIT');

    if (req.io) {
      req.io.emit('internal_transfer_cleared_all', { clearedCount, author: authorName });
      req.io.emit('internal_transfers_refresh');
    }

    res.json({ success: true, clearedCount, message: `Successfully cleared ${clearedCount} active transfer request(s).` });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error clearing active transfers:', err);
    res.status(500).json({ error: err.message || 'Failed to clear active transfers' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/items/:itemId/modify-time - Supplying branch updates item need-by time
router.put('/transfers/:id/items/:itemId/modify-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id, itemId } = req.params;
    const { needed_by_time, reason } = req.body;

    if (!needed_by_time || !String(needed_by_time).trim()) {
      return res.status(400).json({ error: 'New Need By Time is required.' });
    }

    await client.query('BEGIN');

    const itRes = await client.query(`SELECT * FROM internal_branch_transfer_items WHERE id = $1 AND transfer_id = $2 FOR UPDATE`, [itemId, id]);
    if (itRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer item not found.' });
    }
    const currentItem = itRes.rows[0];

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];

    const origTime = currentItem.original_needed_by_time || currentItem.needed_by_time || transfer.needed_by_time || 'ASAP';
    const modifierName = req.user.name || req.user.username || 'Supplying Staff';

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP
      WHERE id = $5 AND transfer_id = $6
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, itemId, id]);

    await client.query(`
      UPDATE internal_branch_transfers
      SET time_status = 'Time Updated',
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `, [id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ITEM_TIME_MODIFIED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: origTime,
      newValue: String(needed_by_time).trim(),
      reason: reason || 'Delivery time modified by supplying branch',
      details: `Item "${currentItem.dish_name}" need-by time changed from "${origTime}" to "${String(needed_by_time).trim()}" by ${modifierName}. Approval Required.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_updated', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error modifying item time:', err);
    res.status(500).json({ error: 'Failed to modify item need-by time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/modify-all-times - Supplying branch updates need-by time for all items
router.put('/transfers/:id/modify-all-times', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    const { needed_by_time, reason } = req.body;

    if (!needed_by_time || !String(needed_by_time).trim()) {
      return res.status(400).json({ error: 'New Need By Time is required.' });
    }

    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];
    const modifierName = req.user.name || req.user.username || 'Supplying Staff';
    const origTime = transfer.original_needed_by_time || transfer.needed_by_time || 'ASAP';

    await client.query(`
      UPDATE internal_branch_transfers
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $5
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, id]);

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP
      WHERE transfer_id = $5
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ALL_TIMES_MODIFIED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: origTime,
      newValue: String(needed_by_time).trim(),
      reason: reason || 'All items delivery time modified by supplying branch',
      details: `All items need-by time changed to "${String(needed_by_time).trim()}" by ${modifierName}. Approval Required.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_updated', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error modifying all times:', err);
    res.status(500).json({ error: 'Failed to modify all items need-by time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/items/:itemId/approve-time - Requesting branch approves modified item time
router.put('/transfers/:id/items/:itemId/approve-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id, itemId } = req.params;
    await client.query('BEGIN');

    const itRes = await client.query(`SELECT * FROM internal_branch_transfer_items WHERE id = $1 AND transfer_id = $2 FOR UPDATE`, [itemId, id]);
    if (itRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Item not found.' });
    }
    const item = itRes.rows[0];
    const newTime = item.proposed_needed_by_time || item.needed_by_time;
    const approverName = req.user.name || req.user.username || 'Requesting Branch';

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          time_modified_at = CURRENT_TIMESTAMP
      WHERE id = $1 AND transfer_id = $2
    `, [itemId, id]);

    const pendingTimes = await client.query(`
      SELECT COUNT(*) as count FROM internal_branch_transfer_items
      WHERE transfer_id = $1 AND time_status = 'Time Updated'
    `, [id]);

    if (parseInt(pendingTimes.rows[0].count) === 0) {
      await client.query(`
        UPDATE internal_branch_transfers
        SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
            time_status = 'Approved',
            updated_at = CURRENT_TIMESTAMP
        WHERE id = $1
      `, [id]);
    }

    await logTransferActivity(client, {
      transferId: id,
      action: 'ITEM_TIME_APPROVED',
      fromBranch: req.user.branch,
      toBranch: '',
      user: req.user,
      userRole: req.user.role,
      previousValue: item.original_needed_by_time,
      newValue: newTime,
      reason: 'Modified time approved by requesting branch',
      details: `Item "${item.dish_name}" modified need-by time (${newTime}) approved by ${approverName}.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_approved', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error approving item time:', err);
    res.status(500).json({ error: 'Failed to approve item time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/approve-time - Requesting branch approves all modified times
router.put('/transfers/:id/approve-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];
    const newTime = transfer.proposed_needed_by_time || transfer.needed_by_time;
    const approverName = req.user.name || req.user.username || 'Requesting Branch';

    await client.query(`
      UPDATE internal_branch_transfers
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `, [id]);

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          time_modified_at = CURRENT_TIMESTAMP
      WHERE transfer_id = $1
    `, [id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ALL_TIMES_APPROVED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: transfer.original_needed_by_time,
      newValue: newTime,
      reason: 'Modified delivery time approved by requesting branch',
      details: `All items modified need-by time (${newTime}) approved by ${approverName}.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_approved', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error approving all times:', err);
    res.status(500).json({ error: 'Failed to approve transfer time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/accept-all - Accept all pending items
router.put('/transfers/:id/accept-all', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found' });
    }
    const transfer = tRes.rows[0];
    const superUser = isSuperUser(req.user);
    const userBranch = req.user.branch;

    if (!superUser && userBranch && userBranch !== 'All' && userBranch !== transfer.to_branch) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: `Unauthorized. Only supplying branch "${transfer.to_branch}" can accept items.` });
    }

    const userName = req.user.name || req.user.username || 'Kitchen Staff';
    const { items: customItems, modification_reason } = req.body;

    if (customItems && Array.isArray(customItems) && customItems.length > 0) {
      for (const cit of customItems) {
        const itemAcceptedQty = cit.accepted_qty !== undefined && cit.accepted_qty !== null && cit.accepted_qty !== '' ? Number(cit.accepted_qty) : null;
        if (itemAcceptedQty !== null && (!Number.isFinite(itemAcceptedQty) || itemAcceptedQty < 0)) {
          await client.query('ROLLBACK');
          return res.status(400).json({ error: `Accepted quantity for item #${cit.id} must be a non-negative number.` });
        }
        const itemReason = (cit.modification_reason || modification_reason || '').trim() || null;
        
        // Fetch current item to append quantity history if modified
        const curRes = await client.query(`SELECT requested_qty, quantity_history FROM internal_branch_transfer_items WHERE id = $1 AND transfer_id = $2`, [cit.id, id]);
        let historyJson = '[]';
        if (curRes.rows.length > 0) {
          const cur = curRes.rows[0];
          let history = [];
          try {
            history = Array.isArray(cur.quantity_history) ? cur.quantity_history : (cur.quantity_history ? JSON.parse(cur.quantity_history) : []);
          } catch (e) { history = []; }
          const prevQ = parseFloat(cur.requested_qty || 0);
          if (itemAcceptedQty !== null && Math.abs(itemAcceptedQty - prevQ) > 0.0001) {
            if (!hasMinimumReasonWords(itemReason)) {
              await client.query('ROLLBACK');
              return res.status(400).json({ error: `A reason of at least three words is required when modifying quantity for item #${cit.id}.` });
            }
            history.push({
              prev_qty: prevQ,
              new_qty: itemAcceptedQty,
              author: userName,
              timestamp: new Date().toISOString(),
              reason: itemReason || 'Bulk accepted with modified quantity'
            });
          }
          historyJson = JSON.stringify(history);
        }

        await client.query(`
          UPDATE internal_branch_transfer_items
          SET item_status = 'Accepted',
              accepted_qty = COALESCE($1, requested_qty),
              modification_reason = $2,
              quantity_history = $3::jsonb,
              rejected_qty = 0,
              rejection_reason = NULL,
              accepted_by_name = $4,
              accepted_at = CURRENT_TIMESTAMP
          WHERE id = $5 AND transfer_id = $6
        `, [itemAcceptedQty, itemReason, historyJson, userName, cit.id, id]);
      }

      // Also accept any other pending items with requested_qty
      await client.query(`
        UPDATE internal_branch_transfer_items
        SET item_status = 'Accepted',
            accepted_qty = requested_qty,
            rejected_qty = 0,
            rejection_reason = NULL,
            accepted_by_name = $1,
            accepted_at = CURRENT_TIMESTAMP
        WHERE transfer_id = $2 AND (item_status = 'Pending' OR item_status IS NULL)
      `, [userName, id]);
    } else {
      await client.query(`
        UPDATE internal_branch_transfer_items
        SET item_status = 'Accepted',
            accepted_qty = requested_qty,
            rejected_qty = 0,
            rejection_reason = NULL,
            accepted_by_name = $1,
            accepted_at = CURRENT_TIMESTAMP
        WHERE transfer_id = $2 AND (item_status = 'Pending' OR item_status IS NULL)
      `, [userName, id]);
    }

    const overallStatus = await recalculateTransferStatus(client, id);

    await logTransferActivity(client, {
      transferId: transfer.id,
      action: 'ALL_ITEMS_ACCEPTED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: transfer.status,
      newValue: overallStatus,
      details: `All pending items accepted by ${userName}.`
    });

    await client.query('COMMIT');

    const fullItems = await pool.query(`
      SELECT ti.*,
        COALESCE(ti.sku, i.short_code, CONCAT('SKU-', ti.item_id)) as sku,
        COALESCE(ti.barcode, '') as barcode,
        COALESCE(i.short_code, '') as short_code,
        COALESCE(ti.image_url, i.image_url) as image_url,
        COALESCE(ti.price, i.price) as price
      FROM internal_branch_transfer_items ti
      LEFT JOIN items i ON ti.item_id = i.id
      WHERE ti.transfer_id = $1
      ORDER BY ti.id ASC
    `, [id]);
    const fullTransfer = await pool.query(`SELECT * FROM internal_branch_transfers WHERE id = $1`, [id]);

    const payload = { ...fullTransfer.rows[0], items: fullItems.rows };
    if (req.io) req.io.emit('internal_transfer_updated', payload);
    res.json(payload);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error accepting all items:', err);
    res.status(500).json({ error: err.message || 'Failed to accept all items' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/items/:itemId/modify-time - Supplying branch updates item need-by time
router.put('/transfers/:id/items/:itemId/modify-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id, itemId } = req.params;
    const { needed_by_time, reason } = req.body;

    if (!needed_by_time || !String(needed_by_time).trim()) {
      return res.status(400).json({ error: 'New Need By Time is required.' });
    }

    await client.query('BEGIN');

    const itRes = await client.query(`SELECT * FROM internal_branch_transfer_items WHERE id = $1 AND transfer_id = $2 FOR UPDATE`, [itemId, id]);
    if (itRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer item not found.' });
    }
    const currentItem = itRes.rows[0];

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];

    const origTime = currentItem.original_needed_by_time || currentItem.needed_by_time || transfer.needed_by_time || 'ASAP';
    const modifierName = req.user.name || req.user.username || 'Supplying Staff';

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP
      WHERE id = $5 AND transfer_id = $6
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, itemId, id]);

    await client.query(`
      UPDATE internal_branch_transfers
      SET time_status = 'Time Updated',
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `, [id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ITEM_TIME_MODIFIED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: origTime,
      newValue: String(needed_by_time).trim(),
      reason: reason || 'Delivery time modified by supplying branch',
      details: `Item "${currentItem.dish_name}" need-by time changed from "${origTime}" to "${String(needed_by_time).trim()}" by ${modifierName}. Approval Required.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_updated', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error modifying item time:', err);
    res.status(500).json({ error: 'Failed to modify item need-by time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/modify-all-times - Supplying branch updates need-by time for all items
router.put('/transfers/:id/modify-all-times', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    const { needed_by_time, reason } = req.body;

    if (!needed_by_time || !String(needed_by_time).trim()) {
      return res.status(400).json({ error: 'New Need By Time is required.' });
    }

    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];
    const modifierName = req.user.name || req.user.username || 'Supplying Staff';
    const origTime = transfer.original_needed_by_time || transfer.needed_by_time || 'ASAP';

    await client.query(`
      UPDATE internal_branch_transfers
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $5
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, id]);

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP
      WHERE transfer_id = $5
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ALL_TIMES_MODIFIED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: origTime,
      newValue: String(needed_by_time).trim(),
      reason: reason || 'All items delivery time modified by supplying branch',
      details: `All items need-by time changed to "${String(needed_by_time).trim()}" by ${modifierName}. Approval Required.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_updated', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error modifying all times:', err);
    res.status(500).json({ error: 'Failed to modify all items need-by time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/items/:itemId/approve-time - Requesting branch approves modified item time
router.put('/transfers/:id/items/:itemId/approve-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id, itemId } = req.params;
    await client.query('BEGIN');

    const itRes = await client.query(`SELECT * FROM internal_branch_transfer_items WHERE id = $1 AND transfer_id = $2 FOR UPDATE`, [itemId, id]);
    if (itRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Item not found.' });
    }
    const item = itRes.rows[0];
    const newTime = item.proposed_needed_by_time || item.needed_by_time;
    const approverName = req.user.name || req.user.username || 'Requesting Branch';

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          time_modified_at = CURRENT_TIMESTAMP
      WHERE id = $1 AND transfer_id = $2
    `, [itemId, id]);

    const pendingTimes = await client.query(`
      SELECT COUNT(*) as count FROM internal_branch_transfer_items
      WHERE transfer_id = $1 AND time_status = 'Time Updated'
    `, [id]);

    if (parseInt(pendingTimes.rows[0].count) === 0) {
      await client.query(`
        UPDATE internal_branch_transfers
        SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
            time_status = 'Approved',
            updated_at = CURRENT_TIMESTAMP
        WHERE id = $1
      `, [id]);
    }

    await logTransferActivity(client, {
      transferId: id,
      action: 'ITEM_TIME_APPROVED',
      fromBranch: req.user.branch,
      toBranch: '',
      user: req.user,
      userRole: req.user.role,
      previousValue: item.original_needed_by_time,
      newValue: newTime,
      reason: 'Modified time approved by requesting branch',
      details: `Item "${item.dish_name}" modified need-by time (${newTime}) approved by ${approverName}.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_approved', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error approving item time:', err);
    res.status(500).json({ error: 'Failed to approve item time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/approve-time - Requesting branch approves all modified times
router.put('/transfers/:id/approve-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];
    const newTime = transfer.proposed_needed_by_time || transfer.needed_by_time;
    const approverName = req.user.name || req.user.username || 'Requesting Branch';

    await client.query(`
      UPDATE internal_branch_transfers
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `, [id]);

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          time_modified_at = CURRENT_TIMESTAMP
      WHERE transfer_id = $1
    `, [id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ALL_TIMES_APPROVED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: transfer.original_needed_by_time,
      newValue: newTime,
      reason: 'Modified delivery time approved by requesting branch',
      details: `All items modified need-by time (${newTime}) approved by ${approverName}.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_approved', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error approving all times:', err);
    res.status(500).json({ error: 'Failed to approve transfer time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/reject-all - Reject all pending items
router.put('/transfers/:id/reject-all', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    const { rejection_reason } = req.body;
    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found' });
    }
    const transfer = tRes.rows[0];
    const superUser = isSuperUser(req.user);
    const userBranch = req.user.branch;

    if (!superUser && userBranch && userBranch !== 'All' && userBranch !== transfer.to_branch) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: `Unauthorized. Only supplying branch "${transfer.to_branch}" can reject items.` });
    }

    const userName = req.user.name || req.user.username || 'Kitchen Staff';
    const reasonText = rejection_reason?.trim() || 'Items unavailable at supplying branch';

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET item_status = 'Rejected',
          rejected_qty = requested_qty,
          accepted_qty = 0,
          rejection_reason = $1,
          rejected_by_name = $2,
          rejected_at = CURRENT_TIMESTAMP
      WHERE transfer_id = $3 AND (item_status = 'Pending' OR item_status IS NULL)
    `, [reasonText, userName, id]);

    const overallStatus = await recalculateTransferStatus(client, id);

    await logTransferActivity(client, {
      transferId: transfer.id,
      action: 'ALL_ITEMS_REJECTED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: transfer.status,
      newValue: overallStatus,
      reason: reasonText,
      details: `All pending items rejected by ${userName}. Reason: "${reasonText}".`
    });

    await client.query('COMMIT');

    const fullItems = await pool.query(`
      SELECT ti.*,
        COALESCE(ti.sku, i.short_code, CONCAT('SKU-', ti.item_id)) as sku,
        COALESCE(ti.barcode, '') as barcode,
        COALESCE(i.short_code, '') as short_code,
        COALESCE(ti.image_url, i.image_url) as image_url,
        COALESCE(ti.price, i.price) as price
      FROM internal_branch_transfer_items ti
      LEFT JOIN items i ON ti.item_id = i.id
      WHERE ti.transfer_id = $1
      ORDER BY ti.id ASC
    `, [id]);
    const fullTransfer = await pool.query(`SELECT * FROM internal_branch_transfers WHERE id = $1`, [id]);

    const payload = { ...fullTransfer.rows[0], items: fullItems.rows };
    if (req.io) req.io.emit('internal_transfer_updated', payload);
    res.json(payload);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error rejecting all items:', err);
    res.status(500).json({ error: err.message || 'Failed to reject all items' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/items/:itemId/modify-time - Supplying branch updates item need-by time
router.put('/transfers/:id/items/:itemId/modify-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id, itemId } = req.params;
    const { needed_by_time, reason } = req.body;

    if (!needed_by_time || !String(needed_by_time).trim()) {
      return res.status(400).json({ error: 'New Need By Time is required.' });
    }

    await client.query('BEGIN');

    const itRes = await client.query(`SELECT * FROM internal_branch_transfer_items WHERE id = $1 AND transfer_id = $2 FOR UPDATE`, [itemId, id]);
    if (itRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer item not found.' });
    }
    const currentItem = itRes.rows[0];

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];

    const origTime = currentItem.original_needed_by_time || currentItem.needed_by_time || transfer.needed_by_time || 'ASAP';
    const modifierName = req.user.name || req.user.username || 'Supplying Staff';

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP
      WHERE id = $5 AND transfer_id = $6
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, itemId, id]);

    await client.query(`
      UPDATE internal_branch_transfers
      SET time_status = 'Time Updated',
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `, [id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ITEM_TIME_MODIFIED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: origTime,
      newValue: String(needed_by_time).trim(),
      reason: reason || 'Delivery time modified by supplying branch',
      details: `Item "${currentItem.dish_name}" need-by time changed from "${origTime}" to "${String(needed_by_time).trim()}" by ${modifierName}. Approval Required.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_updated', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error modifying item time:', err);
    res.status(500).json({ error: 'Failed to modify item need-by time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/modify-all-times - Supplying branch updates need-by time for all items
router.put('/transfers/:id/modify-all-times', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    const { needed_by_time, reason } = req.body;

    if (!needed_by_time || !String(needed_by_time).trim()) {
      return res.status(400).json({ error: 'New Need By Time is required.' });
    }

    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];
    const modifierName = req.user.name || req.user.username || 'Supplying Staff';
    const origTime = transfer.original_needed_by_time || transfer.needed_by_time || 'ASAP';

    await client.query(`
      UPDATE internal_branch_transfers
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $5
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, id]);

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP
      WHERE transfer_id = $5
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ALL_TIMES_MODIFIED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: origTime,
      newValue: String(needed_by_time).trim(),
      reason: reason || 'All items delivery time modified by supplying branch',
      details: `All items need-by time changed to "${String(needed_by_time).trim()}" by ${modifierName}. Approval Required.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_updated', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error modifying all times:', err);
    res.status(500).json({ error: 'Failed to modify all items need-by time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/items/:itemId/approve-time - Requesting branch approves modified item time
router.put('/transfers/:id/items/:itemId/approve-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id, itemId } = req.params;
    await client.query('BEGIN');

    const itRes = await client.query(`SELECT * FROM internal_branch_transfer_items WHERE id = $1 AND transfer_id = $2 FOR UPDATE`, [itemId, id]);
    if (itRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Item not found.' });
    }
    const item = itRes.rows[0];
    const newTime = item.proposed_needed_by_time || item.needed_by_time;
    const approverName = req.user.name || req.user.username || 'Requesting Branch';

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          time_modified_at = CURRENT_TIMESTAMP
      WHERE id = $1 AND transfer_id = $2
    `, [itemId, id]);

    const pendingTimes = await client.query(`
      SELECT COUNT(*) as count FROM internal_branch_transfer_items
      WHERE transfer_id = $1 AND time_status = 'Time Updated'
    `, [id]);

    if (parseInt(pendingTimes.rows[0].count) === 0) {
      await client.query(`
        UPDATE internal_branch_transfers
        SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
            time_status = 'Approved',
            updated_at = CURRENT_TIMESTAMP
        WHERE id = $1
      `, [id]);
    }

    await logTransferActivity(client, {
      transferId: id,
      action: 'ITEM_TIME_APPROVED',
      fromBranch: req.user.branch,
      toBranch: '',
      user: req.user,
      userRole: req.user.role,
      previousValue: item.original_needed_by_time,
      newValue: newTime,
      reason: 'Modified time approved by requesting branch',
      details: `Item "${item.dish_name}" modified need-by time (${newTime}) approved by ${approverName}.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_approved', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error approving item time:', err);
    res.status(500).json({ error: 'Failed to approve item time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/approve-time - Requesting branch approves all modified times
router.put('/transfers/:id/approve-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];
    const newTime = transfer.proposed_needed_by_time || transfer.needed_by_time;
    const approverName = req.user.name || req.user.username || 'Requesting Branch';

    await client.query(`
      UPDATE internal_branch_transfers
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `, [id]);

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          time_modified_at = CURRENT_TIMESTAMP
      WHERE transfer_id = $1
    `, [id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ALL_TIMES_APPROVED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: transfer.original_needed_by_time,
      newValue: newTime,
      reason: 'Modified delivery time approved by requesting branch',
      details: `All items modified need-by time (${newTime}) approved by ${approverName}.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_approved', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error approving all times:', err);
    res.status(500).json({ error: 'Failed to approve transfer time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/start-processing - Receiving branch starts preparing
router.put('/transfers/:id/start-processing', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found' });
    }

    const transfer = tRes.rows[0];
    const superUser = isSuperUser(req.user);
    const userBranch = req.user.branch;

    if (!superUser && userBranch && userBranch !== 'All' && userBranch !== transfer.to_branch) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: `Unauthorized. Only supplying branch "${transfer.to_branch}" can start processing.` });
    }

    const userName = req.user.name || req.user.username || 'Kitchen Staff';

    const updateRes = await client.query(`
      UPDATE internal_branch_transfers
      SET status = 'In Progress',
          processing_started_at = CURRENT_TIMESTAMP,
          processing_started_by_user_id = $1,
          processing_started_by_name = $2,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $3
      RETURNING *
    `, [req.user.id || null, userName, transfer.id]);

    const updated = updateRes.rows[0];

    await logTransferActivity(client, {
      transferId: transfer.id,
      action: 'PROCESSING_STARTED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: 'Pending',
      newValue: 'In Progress',
      details: `Kitchen started preparing dishes for request #${transfer.transfer_id}.`
    });

    await createBranchNotification(client, {
      targetBranch: transfer.from_branch,
      message: `🍳 ${transfer.to_branch} has started preparing your request #${transfer.transfer_id}.`,
      type: 'INTERNAL_TRANSFER_IN_PROGRESS'
    });

    await client.query('COMMIT');

    if (req.io) {
      req.io.emit('internal_transfer_processing_started', updated);
    }

    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error starting transfer processing:', err);
    res.status(500).json({ error: err.message || 'Failed to start processing' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/items/:itemId/modify-time - Supplying branch updates item need-by time
router.put('/transfers/:id/items/:itemId/modify-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id, itemId } = req.params;
    const { needed_by_time, reason } = req.body;

    if (!needed_by_time || !String(needed_by_time).trim()) {
      return res.status(400).json({ error: 'New Need By Time is required.' });
    }

    await client.query('BEGIN');

    const itRes = await client.query(`SELECT * FROM internal_branch_transfer_items WHERE id = $1 AND transfer_id = $2 FOR UPDATE`, [itemId, id]);
    if (itRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer item not found.' });
    }
    const currentItem = itRes.rows[0];

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];

    const origTime = currentItem.original_needed_by_time || currentItem.needed_by_time || transfer.needed_by_time || 'ASAP';
    const modifierName = req.user.name || req.user.username || 'Supplying Staff';

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP
      WHERE id = $5 AND transfer_id = $6
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, itemId, id]);

    await client.query(`
      UPDATE internal_branch_transfers
      SET time_status = 'Time Updated',
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `, [id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ITEM_TIME_MODIFIED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: origTime,
      newValue: String(needed_by_time).trim(),
      reason: reason || 'Delivery time modified by supplying branch',
      details: `Item "${currentItem.dish_name}" need-by time changed from "${origTime}" to "${String(needed_by_time).trim()}" by ${modifierName}. Approval Required.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_updated', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error modifying item time:', err);
    res.status(500).json({ error: 'Failed to modify item need-by time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/modify-all-times - Supplying branch updates need-by time for all items
router.put('/transfers/:id/modify-all-times', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    const { needed_by_time, reason } = req.body;

    if (!needed_by_time || !String(needed_by_time).trim()) {
      return res.status(400).json({ error: 'New Need By Time is required.' });
    }

    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];
    const modifierName = req.user.name || req.user.username || 'Supplying Staff';
    const origTime = transfer.original_needed_by_time || transfer.needed_by_time || 'ASAP';

    await client.query(`
      UPDATE internal_branch_transfers
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $5
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, id]);

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP
      WHERE transfer_id = $5
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ALL_TIMES_MODIFIED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: origTime,
      newValue: String(needed_by_time).trim(),
      reason: reason || 'All items delivery time modified by supplying branch',
      details: `All items need-by time changed to "${String(needed_by_time).trim()}" by ${modifierName}. Approval Required.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_updated', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error modifying all times:', err);
    res.status(500).json({ error: 'Failed to modify all items need-by time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/items/:itemId/approve-time - Requesting branch approves modified item time
router.put('/transfers/:id/items/:itemId/approve-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id, itemId } = req.params;
    await client.query('BEGIN');

    const itRes = await client.query(`SELECT * FROM internal_branch_transfer_items WHERE id = $1 AND transfer_id = $2 FOR UPDATE`, [itemId, id]);
    if (itRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Item not found.' });
    }
    const item = itRes.rows[0];
    const newTime = item.proposed_needed_by_time || item.needed_by_time;
    const approverName = req.user.name || req.user.username || 'Requesting Branch';

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          time_modified_at = CURRENT_TIMESTAMP
      WHERE id = $1 AND transfer_id = $2
    `, [itemId, id]);

    const pendingTimes = await client.query(`
      SELECT COUNT(*) as count FROM internal_branch_transfer_items
      WHERE transfer_id = $1 AND time_status = 'Time Updated'
    `, [id]);

    if (parseInt(pendingTimes.rows[0].count) === 0) {
      await client.query(`
        UPDATE internal_branch_transfers
        SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
            time_status = 'Approved',
            updated_at = CURRENT_TIMESTAMP
        WHERE id = $1
      `, [id]);
    }

    await logTransferActivity(client, {
      transferId: id,
      action: 'ITEM_TIME_APPROVED',
      fromBranch: req.user.branch,
      toBranch: '',
      user: req.user,
      userRole: req.user.role,
      previousValue: item.original_needed_by_time,
      newValue: newTime,
      reason: 'Modified time approved by requesting branch',
      details: `Item "${item.dish_name}" modified need-by time (${newTime}) approved by ${approverName}.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_approved', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error approving item time:', err);
    res.status(500).json({ error: 'Failed to approve item time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/approve-time - Requesting branch approves all modified times
router.put('/transfers/:id/approve-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];
    const newTime = transfer.proposed_needed_by_time || transfer.needed_by_time;
    const approverName = req.user.name || req.user.username || 'Requesting Branch';

    await client.query(`
      UPDATE internal_branch_transfers
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `, [id]);

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          time_modified_at = CURRENT_TIMESTAMP
      WHERE transfer_id = $1
    `, [id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ALL_TIMES_APPROVED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: transfer.original_needed_by_time,
      newValue: newTime,
      reason: 'Modified delivery time approved by requesting branch',
      details: `All items modified need-by time (${newTime}) approved by ${approverName}.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_approved', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error approving all times:', err);
    res.status(500).json({ error: 'Failed to approve transfer time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/extend-delivery-time - Request extension of delivery time (sent for approval)
router.put('/transfers/:id/extend-delivery-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    const { additional_minutes, reason } = req.body;

    if (!reason || !reason.trim()) {
      return res.status(400).json({ error: 'Reason for requesting delivery time extension is mandatory.' });
    }

    const addMins = parseInt(additional_minutes, 10);
    if (isNaN(addMins) || addMins <= 0) {
      return res.status(400).json({ error: 'Valid extension minutes (greater than 0) are required.' });
    }

    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found' });
    }

    const transfer = tRes.rows[0];
    const superUser = isSuperUser(req.user);
    const userBranch = req.user.branch;

    if (!superUser && userBranch && userBranch !== 'All' && userBranch !== transfer.to_branch) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Unauthorized. Only supplying branch can request delivery time extension.' });
    }

    if (transfer.extension_status === 'Pending') {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'An extension request is already pending review for this transfer.' });
    }

    const userName = req.user.name || req.user.username || 'Kitchen Staff';

    const updateRes = await client.query(`
      UPDATE internal_branch_transfers
      SET extension_status = 'Pending',
          pending_extension_minutes = $1,
          pending_extension_reason = $2,
          pending_extension_requested_by = $3,
          pending_extension_requested_by_name = $4,
          pending_extension_requested_at = CURRENT_TIMESTAMP,
          time_extended_at = CURRENT_TIMESTAMP,
          time_extended_by_name = $4,
          time_extend_reason = $2,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $5
      RETURNING *
    `, [
      addMins,
      reason.trim(),
      req.user.id || null,
      userName,
      transfer.id
    ]);

    const updated = updateRes.rows[0];

    await logTransferActivity(client, {
      transferId: transfer.id,
      action: 'EXTENSION_REQUESTED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: `${transfer.delivery_minutes || 30} mins`,
      newValue: `+${addMins} mins (Pending Approval)`,
      reason: reason.trim(),
      details: `Extension of +${addMins}m requested by ${userName} (${transfer.to_branch}). Reason: ${reason.trim()}`,
      metadata: { requestedMinutes: addMins, reason: reason.trim() }
    });

    await createBranchNotification(client, {
      targetBranch: transfer.from_branch,
      message: `⏳ Extension Requested for Transfer #${transfer.transfer_id} by ${transfer.to_branch}: +${addMins}m. Reason: ${reason.trim()}`,
      type: 'INTERNAL_TRANSFER_EXTENSION_REQUESTED'
    });

    await client.query('COMMIT');

    if (req.io) {
      req.io.emit('internal_transfer_extension_requested', updated);
      req.io.emit('internal_transfer_updated', updated);
    }

    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error requesting delivery time extension:', err);
    res.status(500).json({ error: err.message || 'Failed to request delivery time extension' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/items/:itemId/modify-time - Supplying branch updates item need-by time
router.put('/transfers/:id/items/:itemId/modify-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id, itemId } = req.params;
    const { needed_by_time, reason } = req.body;

    if (!needed_by_time || !String(needed_by_time).trim()) {
      return res.status(400).json({ error: 'New Need By Time is required.' });
    }

    await client.query('BEGIN');

    const itRes = await client.query(`SELECT * FROM internal_branch_transfer_items WHERE id = $1 AND transfer_id = $2 FOR UPDATE`, [itemId, id]);
    if (itRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer item not found.' });
    }
    const currentItem = itRes.rows[0];

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];

    const origTime = currentItem.original_needed_by_time || currentItem.needed_by_time || transfer.needed_by_time || 'ASAP';
    const modifierName = req.user.name || req.user.username || 'Supplying Staff';

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP
      WHERE id = $5 AND transfer_id = $6
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, itemId, id]);

    await client.query(`
      UPDATE internal_branch_transfers
      SET time_status = 'Time Updated',
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `, [id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ITEM_TIME_MODIFIED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: origTime,
      newValue: String(needed_by_time).trim(),
      reason: reason || 'Delivery time modified by supplying branch',
      details: `Item "${currentItem.dish_name}" need-by time changed from "${origTime}" to "${String(needed_by_time).trim()}" by ${modifierName}. Approval Required.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_updated', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error modifying item time:', err);
    res.status(500).json({ error: 'Failed to modify item need-by time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/modify-all-times - Supplying branch updates need-by time for all items
router.put('/transfers/:id/modify-all-times', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    const { needed_by_time, reason } = req.body;

    if (!needed_by_time || !String(needed_by_time).trim()) {
      return res.status(400).json({ error: 'New Need By Time is required.' });
    }

    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];
    const modifierName = req.user.name || req.user.username || 'Supplying Staff';
    const origTime = transfer.original_needed_by_time || transfer.needed_by_time || 'ASAP';

    await client.query(`
      UPDATE internal_branch_transfers
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $5
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, id]);

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP
      WHERE transfer_id = $5
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ALL_TIMES_MODIFIED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: origTime,
      newValue: String(needed_by_time).trim(),
      reason: reason || 'All items delivery time modified by supplying branch',
      details: `All items need-by time changed to "${String(needed_by_time).trim()}" by ${modifierName}. Approval Required.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_updated', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error modifying all times:', err);
    res.status(500).json({ error: 'Failed to modify all items need-by time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/items/:itemId/approve-time - Requesting branch approves modified item time
router.put('/transfers/:id/items/:itemId/approve-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id, itemId } = req.params;
    await client.query('BEGIN');

    const itRes = await client.query(`SELECT * FROM internal_branch_transfer_items WHERE id = $1 AND transfer_id = $2 FOR UPDATE`, [itemId, id]);
    if (itRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Item not found.' });
    }
    const item = itRes.rows[0];
    const newTime = item.proposed_needed_by_time || item.needed_by_time;
    const approverName = req.user.name || req.user.username || 'Requesting Branch';

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          time_modified_at = CURRENT_TIMESTAMP
      WHERE id = $1 AND transfer_id = $2
    `, [itemId, id]);

    const pendingTimes = await client.query(`
      SELECT COUNT(*) as count FROM internal_branch_transfer_items
      WHERE transfer_id = $1 AND time_status = 'Time Updated'
    `, [id]);

    if (parseInt(pendingTimes.rows[0].count) === 0) {
      await client.query(`
        UPDATE internal_branch_transfers
        SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
            time_status = 'Approved',
            updated_at = CURRENT_TIMESTAMP
        WHERE id = $1
      `, [id]);
    }

    await logTransferActivity(client, {
      transferId: id,
      action: 'ITEM_TIME_APPROVED',
      fromBranch: req.user.branch,
      toBranch: '',
      user: req.user,
      userRole: req.user.role,
      previousValue: item.original_needed_by_time,
      newValue: newTime,
      reason: 'Modified time approved by requesting branch',
      details: `Item "${item.dish_name}" modified need-by time (${newTime}) approved by ${approverName}.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_approved', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error approving item time:', err);
    res.status(500).json({ error: 'Failed to approve item time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/approve-time - Requesting branch approves all modified times
router.put('/transfers/:id/approve-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];
    const newTime = transfer.proposed_needed_by_time || transfer.needed_by_time;
    const approverName = req.user.name || req.user.username || 'Requesting Branch';

    await client.query(`
      UPDATE internal_branch_transfers
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `, [id]);

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          time_modified_at = CURRENT_TIMESTAMP
      WHERE transfer_id = $1
    `, [id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ALL_TIMES_APPROVED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: transfer.original_needed_by_time,
      newValue: newTime,
      reason: 'Modified delivery time approved by requesting branch',
      details: `All items modified need-by time (${newTime}) approved by ${approverName}.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_approved', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error approving all times:', err);
    res.status(500).json({ error: 'Failed to approve transfer time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/extension-accept - Requester accepts the pending extension
router.put('/transfers/:id/extension-accept', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found' });
    }

    const transfer = tRes.rows[0];
    const superUser = isSuperUser(req.user);
    const userBranch = req.user.branch;
    const isRequester = req.user.id && transfer.requested_by_user_id && Number(req.user.id) === Number(transfer.requested_by_user_id);
    const isFromBranch = userBranch && userBranch.toLowerCase() === (transfer.from_branch || '').toLowerCase();

    if (!superUser && !isRequester && !isFromBranch) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Unauthorized. Only requesting branch or original requester can accept time extensions.' });
    }

    if (transfer.extension_status !== 'Pending') {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'No pending extension request found to accept.' });
    }

    const addMins = parseInt(transfer.pending_extension_minutes, 10) || 15;
    const currentMins = parseInt(transfer.delivery_minutes, 10) || 30;
    const newMins = currentMins + addMins;

    const baseMs = transfer.expected_delivery_at ? new Date(transfer.expected_delivery_at).getTime() : Date.now();
    const newExpected = new Date(Math.max(Date.now(), baseMs) + addMins * 60 * 1000);
    const userName = req.user.name || req.user.username || 'Requester Staff';
    const newNeededBy = newExpected.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

    const updateRes = await client.query(`
      UPDATE internal_branch_transfers
      SET delivery_minutes = $1,
          expected_delivery_at = $2,
          needed_by_time = $3,
          extension_status = 'Accepted',
          total_extended_minutes = COALESCE(total_extended_minutes, 0) + $4,
          extension_reviewed_by_name = $5,
          extension_reviewed_at = CURRENT_TIMESTAMP,
          pending_extension_minutes = NULL,
          pending_extension_reason = NULL,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $6
      RETURNING *
    `, [newMins, newExpected, newNeededBy, addMins, userName, transfer.id]);

    const updated = updateRes.rows[0];

    await logTransferActivity(client, {
      transferId: transfer.id,
      action: 'EXTENSION_ACCEPTED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: `${currentMins} mins`,
      newValue: `${newMins} mins`,
      reason: transfer.pending_extension_reason || 'Extension accepted by requesting branch',
      details: `Extension of +${addMins}m accepted by ${userName}. Total delivery time: ${newMins}m. New expected delivery: ${newNeededBy}.`,
      metadata: { addedMinutes: addMins, totalMinutes: newMins, expectedDeliveryAt: newExpected }
    });

    await createBranchNotification(client, {
      targetBranch: transfer.to_branch,
      message: `✅ Extension Approved for Transfer #${transfer.transfer_id}: +${addMins}m accepted by ${transfer.from_branch}.`,
      type: 'INTERNAL_TRANSFER_EXTENSION_ACCEPTED'
    });

    await client.query('COMMIT');

    if (req.io) {
      req.io.emit('internal_transfer_extension_accepted', updated);
      req.io.emit('internal_transfer_updated', updated);
    }

    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error accepting extension:', err);
    res.status(500).json({ error: err.message || 'Failed to accept extension' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/items/:itemId/modify-time - Supplying branch updates item need-by time
router.put('/transfers/:id/items/:itemId/modify-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id, itemId } = req.params;
    const { needed_by_time, reason } = req.body;

    if (!needed_by_time || !String(needed_by_time).trim()) {
      return res.status(400).json({ error: 'New Need By Time is required.' });
    }

    await client.query('BEGIN');

    const itRes = await client.query(`SELECT * FROM internal_branch_transfer_items WHERE id = $1 AND transfer_id = $2 FOR UPDATE`, [itemId, id]);
    if (itRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer item not found.' });
    }
    const currentItem = itRes.rows[0];

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];

    const origTime = currentItem.original_needed_by_time || currentItem.needed_by_time || transfer.needed_by_time || 'ASAP';
    const modifierName = req.user.name || req.user.username || 'Supplying Staff';

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP
      WHERE id = $5 AND transfer_id = $6
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, itemId, id]);

    await client.query(`
      UPDATE internal_branch_transfers
      SET time_status = 'Time Updated',
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `, [id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ITEM_TIME_MODIFIED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: origTime,
      newValue: String(needed_by_time).trim(),
      reason: reason || 'Delivery time modified by supplying branch',
      details: `Item "${currentItem.dish_name}" need-by time changed from "${origTime}" to "${String(needed_by_time).trim()}" by ${modifierName}. Approval Required.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_updated', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error modifying item time:', err);
    res.status(500).json({ error: 'Failed to modify item need-by time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/modify-all-times - Supplying branch updates need-by time for all items
router.put('/transfers/:id/modify-all-times', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    const { needed_by_time, reason } = req.body;

    if (!needed_by_time || !String(needed_by_time).trim()) {
      return res.status(400).json({ error: 'New Need By Time is required.' });
    }

    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];
    const modifierName = req.user.name || req.user.username || 'Supplying Staff';
    const origTime = transfer.original_needed_by_time || transfer.needed_by_time || 'ASAP';

    await client.query(`
      UPDATE internal_branch_transfers
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $5
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, id]);

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP
      WHERE transfer_id = $5
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ALL_TIMES_MODIFIED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: origTime,
      newValue: String(needed_by_time).trim(),
      reason: reason || 'All items delivery time modified by supplying branch',
      details: `All items need-by time changed to "${String(needed_by_time).trim()}" by ${modifierName}. Approval Required.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_updated', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error modifying all times:', err);
    res.status(500).json({ error: 'Failed to modify all items need-by time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/items/:itemId/approve-time - Requesting branch approves modified item time
router.put('/transfers/:id/items/:itemId/approve-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id, itemId } = req.params;
    await client.query('BEGIN');

    const itRes = await client.query(`SELECT * FROM internal_branch_transfer_items WHERE id = $1 AND transfer_id = $2 FOR UPDATE`, [itemId, id]);
    if (itRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Item not found.' });
    }
    const item = itRes.rows[0];
    const newTime = item.proposed_needed_by_time || item.needed_by_time;
    const approverName = req.user.name || req.user.username || 'Requesting Branch';

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          time_modified_at = CURRENT_TIMESTAMP
      WHERE id = $1 AND transfer_id = $2
    `, [itemId, id]);

    const pendingTimes = await client.query(`
      SELECT COUNT(*) as count FROM internal_branch_transfer_items
      WHERE transfer_id = $1 AND time_status = 'Time Updated'
    `, [id]);

    if (parseInt(pendingTimes.rows[0].count) === 0) {
      await client.query(`
        UPDATE internal_branch_transfers
        SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
            time_status = 'Approved',
            updated_at = CURRENT_TIMESTAMP
        WHERE id = $1
      `, [id]);
    }

    await logTransferActivity(client, {
      transferId: id,
      action: 'ITEM_TIME_APPROVED',
      fromBranch: req.user.branch,
      toBranch: '',
      user: req.user,
      userRole: req.user.role,
      previousValue: item.original_needed_by_time,
      newValue: newTime,
      reason: 'Modified time approved by requesting branch',
      details: `Item "${item.dish_name}" modified need-by time (${newTime}) approved by ${approverName}.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_approved', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error approving item time:', err);
    res.status(500).json({ error: 'Failed to approve item time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/approve-time - Requesting branch approves all modified times
router.put('/transfers/:id/approve-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];
    const newTime = transfer.proposed_needed_by_time || transfer.needed_by_time;
    const approverName = req.user.name || req.user.username || 'Requesting Branch';

    await client.query(`
      UPDATE internal_branch_transfers
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `, [id]);

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          time_modified_at = CURRENT_TIMESTAMP
      WHERE transfer_id = $1
    `, [id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ALL_TIMES_APPROVED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: transfer.original_needed_by_time,
      newValue: newTime,
      reason: 'Modified delivery time approved by requesting branch',
      details: `All items modified need-by time (${newTime}) approved by ${approverName}.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_approved', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error approving all times:', err);
    res.status(500).json({ error: 'Failed to approve transfer time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/extension-reject - Requester rejects the pending extension
router.put('/transfers/:id/extension-reject', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    const { rejection_reason } = req.body;

    if (!rejection_reason || !rejection_reason.trim()) {
      return res.status(400).json({ error: 'Rejection reason is mandatory.' });
    }

    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found' });
    }

    const transfer = tRes.rows[0];
    const superUser = isSuperUser(req.user);
    const userBranch = req.user.branch;
    const isRequester = req.user.id && transfer.requested_by_user_id && Number(req.user.id) === Number(transfer.requested_by_user_id);
    const isFromBranch = userBranch && userBranch.toLowerCase() === (transfer.from_branch || '').toLowerCase();

    if (!superUser && !isRequester && !isFromBranch) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Unauthorized. Only requesting branch or original requester can reject time extensions.' });
    }

    if (transfer.extension_status !== 'Pending') {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'No pending extension request found to reject.' });
    }

    const pendingMins = transfer.pending_extension_minutes || 0;
    const userName = req.user.name || req.user.username || 'Requester Staff';

    const updateRes = await client.query(`
      UPDATE internal_branch_transfers
      SET extension_status = 'Rejected',
          extension_rejection_reason = $1,
          extension_reviewed_by_name = $2,
          extension_reviewed_at = CURRENT_TIMESTAMP,
          pending_extension_minutes = NULL,
          pending_extension_reason = NULL,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $3
      RETURNING *
    `, [rejection_reason.trim(), userName, transfer.id]);

    const updated = updateRes.rows[0];

    await logTransferActivity(client, {
      transferId: transfer.id,
      action: 'EXTENSION_REJECTED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: `Requested +${pendingMins} mins`,
      newValue: `Rejected (${transfer.delivery_minutes || 30} mins kept)`,
      reason: rejection_reason.trim(),
      details: `Extension of +${pendingMins}m rejected by ${userName}. Reason: ${rejection_reason.trim()}`,
      metadata: { requestedMinutes: pendingMins, rejectionReason: rejection_reason.trim() }
    });

    await createBranchNotification(client, {
      targetBranch: transfer.to_branch,
      message: `❌ Extension Rejected for Transfer #${transfer.transfer_id} by ${transfer.from_branch}. Reason: ${rejection_reason.trim()}`,
      type: 'INTERNAL_TRANSFER_EXTENSION_REJECTED'
    });

    await client.query('COMMIT');

    if (req.io) {
      req.io.emit('internal_transfer_extension_rejected', updated);
      req.io.emit('internal_transfer_updated', updated);
    }

    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error rejecting extension:', err);
    res.status(500).json({ error: err.message || 'Failed to reject extension' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/items/:itemId/modify-time - Supplying branch updates item need-by time
router.put('/transfers/:id/items/:itemId/modify-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id, itemId } = req.params;
    const { needed_by_time, reason } = req.body;

    if (!needed_by_time || !String(needed_by_time).trim()) {
      return res.status(400).json({ error: 'New Need By Time is required.' });
    }

    await client.query('BEGIN');

    const itRes = await client.query(`SELECT * FROM internal_branch_transfer_items WHERE id = $1 AND transfer_id = $2 FOR UPDATE`, [itemId, id]);
    if (itRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer item not found.' });
    }
    const currentItem = itRes.rows[0];

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];

    const origTime = currentItem.original_needed_by_time || currentItem.needed_by_time || transfer.needed_by_time || 'ASAP';
    const modifierName = req.user.name || req.user.username || 'Supplying Staff';

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP
      WHERE id = $5 AND transfer_id = $6
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, itemId, id]);

    await client.query(`
      UPDATE internal_branch_transfers
      SET time_status = 'Time Updated',
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `, [id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ITEM_TIME_MODIFIED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: origTime,
      newValue: String(needed_by_time).trim(),
      reason: reason || 'Delivery time modified by supplying branch',
      details: `Item "${currentItem.dish_name}" need-by time changed from "${origTime}" to "${String(needed_by_time).trim()}" by ${modifierName}. Approval Required.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_updated', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error modifying item time:', err);
    res.status(500).json({ error: 'Failed to modify item need-by time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/modify-all-times - Supplying branch updates need-by time for all items
router.put('/transfers/:id/modify-all-times', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    const { needed_by_time, reason } = req.body;

    if (!needed_by_time || !String(needed_by_time).trim()) {
      return res.status(400).json({ error: 'New Need By Time is required.' });
    }

    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];
    const modifierName = req.user.name || req.user.username || 'Supplying Staff';
    const origTime = transfer.original_needed_by_time || transfer.needed_by_time || 'ASAP';

    await client.query(`
      UPDATE internal_branch_transfers
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $5
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, id]);

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP
      WHERE transfer_id = $5
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ALL_TIMES_MODIFIED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: origTime,
      newValue: String(needed_by_time).trim(),
      reason: reason || 'All items delivery time modified by supplying branch',
      details: `All items need-by time changed to "${String(needed_by_time).trim()}" by ${modifierName}. Approval Required.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_updated', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error modifying all times:', err);
    res.status(500).json({ error: 'Failed to modify all items need-by time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/items/:itemId/approve-time - Requesting branch approves modified item time
router.put('/transfers/:id/items/:itemId/approve-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id, itemId } = req.params;
    await client.query('BEGIN');

    const itRes = await client.query(`SELECT * FROM internal_branch_transfer_items WHERE id = $1 AND transfer_id = $2 FOR UPDATE`, [itemId, id]);
    if (itRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Item not found.' });
    }
    const item = itRes.rows[0];
    const newTime = item.proposed_needed_by_time || item.needed_by_time;
    const approverName = req.user.name || req.user.username || 'Requesting Branch';

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          time_modified_at = CURRENT_TIMESTAMP
      WHERE id = $1 AND transfer_id = $2
    `, [itemId, id]);

    const pendingTimes = await client.query(`
      SELECT COUNT(*) as count FROM internal_branch_transfer_items
      WHERE transfer_id = $1 AND time_status = 'Time Updated'
    `, [id]);

    if (parseInt(pendingTimes.rows[0].count) === 0) {
      await client.query(`
        UPDATE internal_branch_transfers
        SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
            time_status = 'Approved',
            updated_at = CURRENT_TIMESTAMP
        WHERE id = $1
      `, [id]);
    }

    await logTransferActivity(client, {
      transferId: id,
      action: 'ITEM_TIME_APPROVED',
      fromBranch: req.user.branch,
      toBranch: '',
      user: req.user,
      userRole: req.user.role,
      previousValue: item.original_needed_by_time,
      newValue: newTime,
      reason: 'Modified time approved by requesting branch',
      details: `Item "${item.dish_name}" modified need-by time (${newTime}) approved by ${approverName}.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_approved', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error approving item time:', err);
    res.status(500).json({ error: 'Failed to approve item time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/approve-time - Requesting branch approves all modified times
router.put('/transfers/:id/approve-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];
    const newTime = transfer.proposed_needed_by_time || transfer.needed_by_time;
    const approverName = req.user.name || req.user.username || 'Requesting Branch';

    await client.query(`
      UPDATE internal_branch_transfers
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `, [id]);

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          time_modified_at = CURRENT_TIMESTAMP
      WHERE transfer_id = $1
    `, [id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ALL_TIMES_APPROVED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: transfer.original_needed_by_time,
      newValue: newTime,
      reason: 'Modified delivery time approved by requesting branch',
      details: `All items modified need-by time (${newTime}) approved by ${approverName}.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_approved', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error approving all times:', err);
    res.status(500).json({ error: 'Failed to approve transfer time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/extension-modify - Requester modifies and approves the extension
router.put('/transfers/:id/extension-modify', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    const { modified_minutes, reason } = req.body;
    const modMins = parseInt(modified_minutes, 10);

    if (isNaN(modMins) || modMins <= 0) {
      return res.status(400).json({ error: 'Modified extension minutes must be greater than 0.' });
    }

    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found' });
    }

    const transfer = tRes.rows[0];
    const superUser = isSuperUser(req.user);
    const userBranch = req.user.branch;
    const isRequester = req.user.id && transfer.requested_by_user_id && Number(req.user.id) === Number(transfer.requested_by_user_id);
    const isFromBranch = userBranch && userBranch.toLowerCase() === (transfer.from_branch || '').toLowerCase();

    if (!superUser && !isRequester && !isFromBranch) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Unauthorized. Only requesting branch or original requester can modify time extensions.' });
    }

    if (transfer.extension_status !== 'Pending') {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'No pending extension request found to modify.' });
    }

    const currentMins = parseInt(transfer.delivery_minutes, 10) || 30;
    const newMins = currentMins + modMins;
    const baseMs = transfer.expected_delivery_at ? new Date(transfer.expected_delivery_at).getTime() : Date.now();
    const newExpected = new Date(Math.max(Date.now(), baseMs) + modMins * 60 * 1000);
    const userName = req.user.name || req.user.username || 'Requester Staff';
    const newNeededBy = newExpected.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const originalRequested = transfer.pending_extension_minutes || 0;

    const updateRes = await client.query(`
      UPDATE internal_branch_transfers
      SET delivery_minutes = $1,
          expected_delivery_at = $2,
          needed_by_time = $3,
          extension_status = 'Modified & Approved',
          total_extended_minutes = COALESCE(total_extended_minutes, 0) + $4,
          extension_reviewed_by_name = $5,
          extension_reviewed_at = CURRENT_TIMESTAMP,
          pending_extension_minutes = NULL,
          pending_extension_reason = NULL,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $6
      RETURNING *
    `, [newMins, newExpected, newNeededBy, modMins, userName, transfer.id]);

    const updated = updateRes.rows[0];

    await logTransferActivity(client, {
      transferId: transfer.id,
      action: 'EXTENSION_MODIFIED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: `Requested +${originalRequested} mins`,
      newValue: `Approved +${modMins} mins (Total: ${newMins}m)`,
      reason: reason?.trim() || transfer.pending_extension_reason || 'Extension duration adjusted',
      details: `Extension modified from requested +${originalRequested}m to +${modMins}m and approved by ${userName}. Reason: ${reason?.trim() || 'N/A'}`,
      metadata: { originalRequested, approvedMinutes: modMins, totalMinutes: newMins }
    });

    await createBranchNotification(client, {
      targetBranch: transfer.to_branch,
      message: `✏️ Extension Modified & Approved for Transfer #${transfer.transfer_id}: +${modMins}m granted (requested +${originalRequested}m).`,
      type: 'INTERNAL_TRANSFER_EXTENSION_MODIFIED'
    });

    await client.query('COMMIT');

    if (req.io) {
      req.io.emit('internal_transfer_extension_modified', updated);
      req.io.emit('internal_transfer_updated', updated);
    }

    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error modifying extension:', err);
    res.status(500).json({ error: err.message || 'Failed to modify extension' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/items/:itemId/modify-time - Supplying branch updates item need-by time
router.put('/transfers/:id/items/:itemId/modify-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id, itemId } = req.params;
    const { needed_by_time, reason } = req.body;

    if (!needed_by_time || !String(needed_by_time).trim()) {
      return res.status(400).json({ error: 'New Need By Time is required.' });
    }

    await client.query('BEGIN');

    const itRes = await client.query(`SELECT * FROM internal_branch_transfer_items WHERE id = $1 AND transfer_id = $2 FOR UPDATE`, [itemId, id]);
    if (itRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer item not found.' });
    }
    const currentItem = itRes.rows[0];

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];

    const origTime = currentItem.original_needed_by_time || currentItem.needed_by_time || transfer.needed_by_time || 'ASAP';
    const modifierName = req.user.name || req.user.username || 'Supplying Staff';

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP
      WHERE id = $5 AND transfer_id = $6
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, itemId, id]);

    await client.query(`
      UPDATE internal_branch_transfers
      SET time_status = 'Time Updated',
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `, [id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ITEM_TIME_MODIFIED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: origTime,
      newValue: String(needed_by_time).trim(),
      reason: reason || 'Delivery time modified by supplying branch',
      details: `Item "${currentItem.dish_name}" need-by time changed from "${origTime}" to "${String(needed_by_time).trim()}" by ${modifierName}. Approval Required.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_updated', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error modifying item time:', err);
    res.status(500).json({ error: 'Failed to modify item need-by time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/modify-all-times - Supplying branch updates need-by time for all items
router.put('/transfers/:id/modify-all-times', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    const { needed_by_time, reason } = req.body;

    if (!needed_by_time || !String(needed_by_time).trim()) {
      return res.status(400).json({ error: 'New Need By Time is required.' });
    }

    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];
    const modifierName = req.user.name || req.user.username || 'Supplying Staff';
    const origTime = transfer.original_needed_by_time || transfer.needed_by_time || 'ASAP';

    await client.query(`
      UPDATE internal_branch_transfers
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $5
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, id]);

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP
      WHERE transfer_id = $5
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ALL_TIMES_MODIFIED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: origTime,
      newValue: String(needed_by_time).trim(),
      reason: reason || 'All items delivery time modified by supplying branch',
      details: `All items need-by time changed to "${String(needed_by_time).trim()}" by ${modifierName}. Approval Required.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_updated', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error modifying all times:', err);
    res.status(500).json({ error: 'Failed to modify all items need-by time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/items/:itemId/approve-time - Requesting branch approves modified item time
router.put('/transfers/:id/items/:itemId/approve-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id, itemId } = req.params;
    await client.query('BEGIN');

    const itRes = await client.query(`SELECT * FROM internal_branch_transfer_items WHERE id = $1 AND transfer_id = $2 FOR UPDATE`, [itemId, id]);
    if (itRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Item not found.' });
    }
    const item = itRes.rows[0];
    const newTime = item.proposed_needed_by_time || item.needed_by_time;
    const approverName = req.user.name || req.user.username || 'Requesting Branch';

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          time_modified_at = CURRENT_TIMESTAMP
      WHERE id = $1 AND transfer_id = $2
    `, [itemId, id]);

    const pendingTimes = await client.query(`
      SELECT COUNT(*) as count FROM internal_branch_transfer_items
      WHERE transfer_id = $1 AND time_status = 'Time Updated'
    `, [id]);

    if (parseInt(pendingTimes.rows[0].count) === 0) {
      await client.query(`
        UPDATE internal_branch_transfers
        SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
            time_status = 'Approved',
            updated_at = CURRENT_TIMESTAMP
        WHERE id = $1
      `, [id]);
    }

    await logTransferActivity(client, {
      transferId: id,
      action: 'ITEM_TIME_APPROVED',
      fromBranch: req.user.branch,
      toBranch: '',
      user: req.user,
      userRole: req.user.role,
      previousValue: item.original_needed_by_time,
      newValue: newTime,
      reason: 'Modified time approved by requesting branch',
      details: `Item "${item.dish_name}" modified need-by time (${newTime}) approved by ${approverName}.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_approved', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error approving item time:', err);
    res.status(500).json({ error: 'Failed to approve item time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/approve-time - Requesting branch approves all modified times
router.put('/transfers/:id/approve-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];
    const newTime = transfer.proposed_needed_by_time || transfer.needed_by_time;
    const approverName = req.user.name || req.user.username || 'Requesting Branch';

    await client.query(`
      UPDATE internal_branch_transfers
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `, [id]);

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          time_modified_at = CURRENT_TIMESTAMP
      WHERE transfer_id = $1
    `, [id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ALL_TIMES_APPROVED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: transfer.original_needed_by_time,
      newValue: newTime,
      reason: 'Modified delivery time approved by requesting branch',
      details: `All items modified need-by time (${newTime}) approved by ${approverName}.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_approved', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error approving all times:', err);
    res.status(500).json({ error: 'Failed to approve transfer time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/modify-quantities - Supplying branch modifies item quantities
router.put('/transfers/:id/modify-quantities', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    const { items, general_reason } = req.body;

    if (!items || !Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: 'Item quantities are required.' });
    }

    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found' });
    }

    const transfer = tRes.rows[0];
    const superUser = isSuperUser(req.user);
    const userBranch = req.user.branch;

    const userName = req.user.name || req.user.username || 'Staff';
    if (!superUser && userBranch && userBranch !== 'All' && userBranch !== transfer.to_branch && userBranch !== transfer.from_branch) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Unauthorized. Only involved branches or superusers can modify quantities.' });
    }

    const changes = [];
    const changedQuantityReasons = [];
    for (const item of items) {
      const confQty = Number(item.confirmed_qty !== undefined ? item.confirmed_qty : item.sent_qty);
      if (!Number.isFinite(confQty) || confQty < 0) {
        throw new Error(`Confirmed quantity for item #${item.id} must be a valid non-negative number.`);
      }

      const existingItemRes = await client.query(`SELECT * FROM internal_branch_transfer_items WHERE id = $1 AND transfer_id = $2 FOR UPDATE`, [item.id, transfer.id]);
      if (existingItemRes.rows.length === 0) continue;
      const curItem = existingItemRes.rows[0];

      let curHistory = Array.isArray(curItem.quantity_history) ? curItem.quantity_history : [];
      if (typeof curItem.quantity_history === 'string') {
        try { curHistory = JSON.parse(curItem.quantity_history); } catch(e) {}
      }
      const prevQ = parseFloat(curItem.confirmed_qty !== null && curItem.confirmed_qty !== undefined ? curItem.confirmed_qty : (curItem.accepted_qty !== null && curItem.accepted_qty !== undefined ? curItem.accepted_qty : (curItem.requested_qty ?? 0)));
      if (Math.abs(confQty - prevQ) > 0.0001) {
        const reason = String(item.reason || general_reason || '').trim();
        if (!hasMinimumReasonWords(reason)) {
          throw new Error(`A reason of at least three words is required when changing quantity for "${curItem.dish_name}".`);
        }
        changedQuantityReasons.push(`${curItem.dish_name}: ${reason}`);
        curHistory.push({
          prev_qty: prevQ,
          new_qty: confQty,
          author: userName,
          timestamp: new Date().toISOString(),
          reason
        });
      }

      const itemRes = await client.query(`
        UPDATE internal_branch_transfer_items
        SET confirmed_qty = $1,
            accepted_qty = $1,
            sent_qty = $1,
            quantity_change_reason = COALESCE($2, quantity_change_reason),
            modification_reason = COALESCE($2, modification_reason),
            quantity_history = $3
        WHERE id = $4 AND transfer_id = $5
        RETURNING *
      `, [confQty, String(item.reason || general_reason || '').trim() || null, JSON.stringify(curHistory), item.id, transfer.id]);

      if (itemRes.rows[0]) {
        changes.push(itemRes.rows[0]);
      }
    }

    const auditReason = String(general_reason || '').trim() || changedQuantityReasons.join('; ') || 'No quantity changes';
    await logTransferActivity(client, {
      transferId: transfer.id,
      action: 'QUANTITY_MODIFIED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      reason: auditReason,
      details: `Item quantities modified by ${userName} (${req.user.role}). Reason: ${auditReason}.`,
      metadata: { modifiedItems: changes }
    });

    await createBranchNotification(client, {
      targetBranch: transfer.from_branch,
      message: `📝 ${userName} (${req.user.role}) updated item quantities for Request #${transfer.transfer_id} from ${transfer.to_branch}. Reason: ${auditReason}.`,
      type: 'INTERNAL_TRANSFER_QTY_CHANGED'
    });

    await client.query('COMMIT');

    const updatedItems = await pool.query(`
      SELECT * FROM internal_branch_transfer_items WHERE transfer_id = $1 ORDER BY id ASC
    `, [transfer.id]);

    const payload = {
      ...transfer,
      items: updatedItems.rows
    };

    if (req.io) {
      req.io.emit('internal_transfer_quantity_modified', payload);
    }

    res.json(payload);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error modifying quantities:', err);
    res.status(500).json({ error: err.message || 'Failed to modify quantities' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/items/:itemId/modify-time - Supplying branch updates item need-by time
router.put('/transfers/:id/items/:itemId/modify-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id, itemId } = req.params;
    const { needed_by_time, reason } = req.body;

    if (!needed_by_time || !String(needed_by_time).trim()) {
      return res.status(400).json({ error: 'New Need By Time is required.' });
    }

    await client.query('BEGIN');

    const itRes = await client.query(`SELECT * FROM internal_branch_transfer_items WHERE id = $1 AND transfer_id = $2 FOR UPDATE`, [itemId, id]);
    if (itRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer item not found.' });
    }
    const currentItem = itRes.rows[0];

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];

    const origTime = currentItem.original_needed_by_time || currentItem.needed_by_time || transfer.needed_by_time || 'ASAP';
    const modifierName = req.user.name || req.user.username || 'Supplying Staff';

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP
      WHERE id = $5 AND transfer_id = $6
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, itemId, id]);

    await client.query(`
      UPDATE internal_branch_transfers
      SET time_status = 'Time Updated',
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `, [id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ITEM_TIME_MODIFIED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: origTime,
      newValue: String(needed_by_time).trim(),
      reason: reason || 'Delivery time modified by supplying branch',
      details: `Item "${currentItem.dish_name}" need-by time changed from "${origTime}" to "${String(needed_by_time).trim()}" by ${modifierName}. Approval Required.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_updated', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error modifying item time:', err);
    res.status(500).json({ error: 'Failed to modify item need-by time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/modify-all-times - Supplying branch updates need-by time for all items
router.put('/transfers/:id/modify-all-times', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    const { needed_by_time, reason } = req.body;

    if (!needed_by_time || !String(needed_by_time).trim()) {
      return res.status(400).json({ error: 'New Need By Time is required.' });
    }

    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];
    const modifierName = req.user.name || req.user.username || 'Supplying Staff';
    const origTime = transfer.original_needed_by_time || transfer.needed_by_time || 'ASAP';

    await client.query(`
      UPDATE internal_branch_transfers
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $5
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, id]);

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP
      WHERE transfer_id = $5
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ALL_TIMES_MODIFIED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: origTime,
      newValue: String(needed_by_time).trim(),
      reason: reason || 'All items delivery time modified by supplying branch',
      details: `All items need-by time changed to "${String(needed_by_time).trim()}" by ${modifierName}. Approval Required.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_updated', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error modifying all times:', err);
    res.status(500).json({ error: 'Failed to modify all items need-by time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/items/:itemId/approve-time - Requesting branch approves modified item time
router.put('/transfers/:id/items/:itemId/approve-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id, itemId } = req.params;
    await client.query('BEGIN');

    const itRes = await client.query(`SELECT * FROM internal_branch_transfer_items WHERE id = $1 AND transfer_id = $2 FOR UPDATE`, [itemId, id]);
    if (itRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Item not found.' });
    }
    const item = itRes.rows[0];
    const newTime = item.proposed_needed_by_time || item.needed_by_time;
    const approverName = req.user.name || req.user.username || 'Requesting Branch';

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          time_modified_at = CURRENT_TIMESTAMP
      WHERE id = $1 AND transfer_id = $2
    `, [itemId, id]);

    const pendingTimes = await client.query(`
      SELECT COUNT(*) as count FROM internal_branch_transfer_items
      WHERE transfer_id = $1 AND time_status = 'Time Updated'
    `, [id]);

    if (parseInt(pendingTimes.rows[0].count) === 0) {
      await client.query(`
        UPDATE internal_branch_transfers
        SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
            time_status = 'Approved',
            updated_at = CURRENT_TIMESTAMP
        WHERE id = $1
      `, [id]);
    }

    await logTransferActivity(client, {
      transferId: id,
      action: 'ITEM_TIME_APPROVED',
      fromBranch: req.user.branch,
      toBranch: '',
      user: req.user,
      userRole: req.user.role,
      previousValue: item.original_needed_by_time,
      newValue: newTime,
      reason: 'Modified time approved by requesting branch',
      details: `Item "${item.dish_name}" modified need-by time (${newTime}) approved by ${approverName}.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_approved', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error approving item time:', err);
    res.status(500).json({ error: 'Failed to approve item time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/approve-time - Requesting branch approves all modified times
router.put('/transfers/:id/approve-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];
    const newTime = transfer.proposed_needed_by_time || transfer.needed_by_time;
    const approverName = req.user.name || req.user.username || 'Requesting Branch';

    await client.query(`
      UPDATE internal_branch_transfers
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `, [id]);

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          time_modified_at = CURRENT_TIMESTAMP
      WHERE transfer_id = $1
    `, [id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ALL_TIMES_APPROVED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: transfer.original_needed_by_time,
      newValue: newTime,
      reason: 'Modified delivery time approved by requesting branch',
      details: `All items modified need-by time (${newTime}) approved by ${approverName}.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_approved', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error approving all times:', err);
    res.status(500).json({ error: 'Failed to approve transfer time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/ready-to-process - Mark accepted items as Ready to Process
router.put('/transfers/:id/ready-to-process', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    const { item_ids } = req.body;

    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found' });
    }

    const transfer = tRes.rows[0];
    const superUser = isSuperUser(req.user);
    const userBranch = req.user.branch;

    if (!superUser && userBranch && userBranch !== 'All' && userBranch !== transfer.to_branch) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: `Unauthorized. Only supplying branch "${transfer.to_branch}" can mark items Ready to Process.` });
    }

    const userName = req.user.name || req.user.username || 'Kitchen Staff';

    let updateQuery;
    let queryParams;
    if (item_ids && Array.isArray(item_ids) && item_ids.length > 0) {
      updateQuery = `
        UPDATE internal_branch_transfer_items
        SET item_status = 'Ready to Process'
        WHERE transfer_id = $1 AND id = ANY($2::int[]) AND item_status = 'Accepted'
        RETURNING *
      `;
      queryParams = [transfer.id, item_ids];
    } else {
      updateQuery = `
        UPDATE internal_branch_transfer_items
        SET item_status = 'Ready to Process'
        WHERE transfer_id = $1 AND item_status = 'Accepted'
        RETURNING *
      `;
      queryParams = [transfer.id];
    }

    const updatedItemsRes = await client.query(updateQuery, queryParams);
    if (updatedItemsRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'No eligible Accepted items found to mark as Ready to Process.' });
    }

    const overallStatus = await recalculateTransferStatus(client, transfer.id);
    const itemNames = updatedItemsRes.rows.map(r => r.dish_name).join(', ');

    await logTransferActivity(client, {
      transferId: transfer.id,
      action: 'READY_TO_PROCESS',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: transfer.status,
      newValue: overallStatus,
      details: `Items marked Ready to Process by ${userName}: ${itemNames}. Request status is now "${overallStatus}".`
    });

    await client.query('COMMIT');

    const fullItems = await pool.query(`
      SELECT ti.*,
        COALESCE(ti.sku, i.short_code, CONCAT('SKU-', ti.item_id)) as sku,
        COALESCE(ti.barcode, '') as barcode,
        COALESCE(i.short_code, '') as short_code,
        COALESCE(ti.image_url, i.image_url) as image_url,
        COALESCE(ti.price, i.price) as price
      FROM internal_branch_transfer_items ti
      LEFT JOIN items i ON ti.item_id = i.id
      WHERE ti.transfer_id = $1
      ORDER BY ti.id ASC
    `, [id]);
    const fullTransfer = await pool.query(`SELECT * FROM internal_branch_transfers WHERE id = $1`, [id]);

    const payload = { ...fullTransfer.rows[0], items: fullItems.rows };
    if (req.io) {
      req.io.emit('internal_transfer_updated', payload);
      req.io.emit('internal_transfer_ready', payload);
    }

    res.json(payload);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error marking items ready to process:', err);
    res.status(500).json({ error: err.message || 'Failed to mark items ready to process' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/items/:itemId/modify-time - Supplying branch updates item need-by time
router.put('/transfers/:id/items/:itemId/modify-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id, itemId } = req.params;
    const { needed_by_time, reason } = req.body;

    if (!needed_by_time || !String(needed_by_time).trim()) {
      return res.status(400).json({ error: 'New Need By Time is required.' });
    }

    await client.query('BEGIN');

    const itRes = await client.query(`SELECT * FROM internal_branch_transfer_items WHERE id = $1 AND transfer_id = $2 FOR UPDATE`, [itemId, id]);
    if (itRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer item not found.' });
    }
    const currentItem = itRes.rows[0];

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];

    const origTime = currentItem.original_needed_by_time || currentItem.needed_by_time || transfer.needed_by_time || 'ASAP';
    const modifierName = req.user.name || req.user.username || 'Supplying Staff';

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP
      WHERE id = $5 AND transfer_id = $6
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, itemId, id]);

    await client.query(`
      UPDATE internal_branch_transfers
      SET time_status = 'Time Updated',
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `, [id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ITEM_TIME_MODIFIED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: origTime,
      newValue: String(needed_by_time).trim(),
      reason: reason || 'Delivery time modified by supplying branch',
      details: `Item "${currentItem.dish_name}" need-by time changed from "${origTime}" to "${String(needed_by_time).trim()}" by ${modifierName}. Approval Required.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_updated', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error modifying item time:', err);
    res.status(500).json({ error: 'Failed to modify item need-by time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/modify-all-times - Supplying branch updates need-by time for all items
router.put('/transfers/:id/modify-all-times', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    const { needed_by_time, reason } = req.body;

    if (!needed_by_time || !String(needed_by_time).trim()) {
      return res.status(400).json({ error: 'New Need By Time is required.' });
    }

    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];
    const modifierName = req.user.name || req.user.username || 'Supplying Staff';
    const origTime = transfer.original_needed_by_time || transfer.needed_by_time || 'ASAP';

    await client.query(`
      UPDATE internal_branch_transfers
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $5
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, id]);

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP
      WHERE transfer_id = $5
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ALL_TIMES_MODIFIED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: origTime,
      newValue: String(needed_by_time).trim(),
      reason: reason || 'All items delivery time modified by supplying branch',
      details: `All items need-by time changed to "${String(needed_by_time).trim()}" by ${modifierName}. Approval Required.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_updated', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error modifying all times:', err);
    res.status(500).json({ error: 'Failed to modify all items need-by time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/items/:itemId/approve-time - Requesting branch approves modified item time
router.put('/transfers/:id/items/:itemId/approve-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id, itemId } = req.params;
    await client.query('BEGIN');

    const itRes = await client.query(`SELECT * FROM internal_branch_transfer_items WHERE id = $1 AND transfer_id = $2 FOR UPDATE`, [itemId, id]);
    if (itRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Item not found.' });
    }
    const item = itRes.rows[0];
    const newTime = item.proposed_needed_by_time || item.needed_by_time;
    const approverName = req.user.name || req.user.username || 'Requesting Branch';

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          time_modified_at = CURRENT_TIMESTAMP
      WHERE id = $1 AND transfer_id = $2
    `, [itemId, id]);

    const pendingTimes = await client.query(`
      SELECT COUNT(*) as count FROM internal_branch_transfer_items
      WHERE transfer_id = $1 AND time_status = 'Time Updated'
    `, [id]);

    if (parseInt(pendingTimes.rows[0].count) === 0) {
      await client.query(`
        UPDATE internal_branch_transfers
        SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
            time_status = 'Approved',
            updated_at = CURRENT_TIMESTAMP
        WHERE id = $1
      `, [id]);
    }

    await logTransferActivity(client, {
      transferId: id,
      action: 'ITEM_TIME_APPROVED',
      fromBranch: req.user.branch,
      toBranch: '',
      user: req.user,
      userRole: req.user.role,
      previousValue: item.original_needed_by_time,
      newValue: newTime,
      reason: 'Modified time approved by requesting branch',
      details: `Item "${item.dish_name}" modified need-by time (${newTime}) approved by ${approverName}.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_approved', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error approving item time:', err);
    res.status(500).json({ error: 'Failed to approve item time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/approve-time - Requesting branch approves all modified times
router.put('/transfers/:id/approve-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];
    const newTime = transfer.proposed_needed_by_time || transfer.needed_by_time;
    const approverName = req.user.name || req.user.username || 'Requesting Branch';

    await client.query(`
      UPDATE internal_branch_transfers
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `, [id]);

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          time_modified_at = CURRENT_TIMESTAMP
      WHERE transfer_id = $1
    `, [id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ALL_TIMES_APPROVED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: transfer.original_needed_by_time,
      newValue: newTime,
      reason: 'Modified delivery time approved by requesting branch',
      details: `All items modified need-by time (${newTime}) approved by ${approverName}.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_approved', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error approving all times:', err);
    res.status(500).json({ error: 'Failed to approve transfer time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/items/:itemId/ready-to-process - Mark individual item as Ready to Process
router.put('/transfers/:id/items/:itemId/ready-to-process', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id, itemId } = req.params;
    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found' });
    }

    const transfer = tRes.rows[0];
    const superUser = isSuperUser(req.user);
    const userBranch = req.user.branch;

    if (!superUser && userBranch && userBranch !== 'All' && userBranch !== transfer.to_branch) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: `Unauthorized. Only supplying branch "${transfer.to_branch}" can mark items Ready to Process.` });
    }

    const itemRes = await client.query(`SELECT * FROM internal_branch_transfer_items WHERE id = $1 AND transfer_id = $2 FOR UPDATE`, [itemId, id]);
    if (itemRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Item not found' });
    }
    const item = itemRes.rows[0];
    if (item.item_status !== 'Accepted') {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: `Item "${item.dish_name}" must be in Accepted status before marking Ready to Process (current: ${item.item_status}).` });
    }

    const userName = req.user.name || req.user.username || 'Kitchen Staff';

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET item_status = 'Ready to Process'
      WHERE id = $1 AND transfer_id = $2
    `, [itemId, id]);

    const overallStatus = await recalculateTransferStatus(client, transfer.id);

    await logTransferActivity(client, {
      transferId: transfer.id,
      action: 'ITEM_READY_TO_PROCESS',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: 'Accepted',
      newValue: 'Ready to Process',
      details: `Item "${item.dish_name}" marked Ready to Process by ${userName}. Request status is now "${overallStatus}".`
    });

    await client.query('COMMIT');

    const fullItems = await pool.query(`
      SELECT ti.*,
        COALESCE(ti.sku, i.short_code, CONCAT('SKU-', ti.item_id)) as sku,
        COALESCE(ti.barcode, '') as barcode,
        COALESCE(i.short_code, '') as short_code,
        COALESCE(ti.image_url, i.image_url) as image_url,
        COALESCE(ti.price, i.price) as price
      FROM internal_branch_transfer_items ti
      LEFT JOIN items i ON ti.item_id = i.id
      WHERE ti.transfer_id = $1
      ORDER BY ti.id ASC
    `, [id]);
    const fullTransfer = await pool.query(`SELECT * FROM internal_branch_transfers WHERE id = $1`, [id]);

    const payload = { ...fullTransfer.rows[0], items: fullItems.rows };
    if (req.io) {
      req.io.emit('internal_transfer_updated', payload);
      req.io.emit('internal_transfer_ready', payload);
    }

    res.json(payload);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error marking item ready to process:', err);
    res.status(500).json({ error: err.message || 'Failed to mark item ready to process' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/items/:itemId/modify-time - Supplying branch updates item need-by time
router.put('/transfers/:id/items/:itemId/modify-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id, itemId } = req.params;
    const { needed_by_time, reason } = req.body;

    if (!needed_by_time || !String(needed_by_time).trim()) {
      return res.status(400).json({ error: 'New Need By Time is required.' });
    }

    await client.query('BEGIN');

    const itRes = await client.query(`SELECT * FROM internal_branch_transfer_items WHERE id = $1 AND transfer_id = $2 FOR UPDATE`, [itemId, id]);
    if (itRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer item not found.' });
    }
    const currentItem = itRes.rows[0];

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];

    const origTime = currentItem.original_needed_by_time || currentItem.needed_by_time || transfer.needed_by_time || 'ASAP';
    const modifierName = req.user.name || req.user.username || 'Supplying Staff';

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP
      WHERE id = $5 AND transfer_id = $6
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, itemId, id]);

    await client.query(`
      UPDATE internal_branch_transfers
      SET time_status = 'Time Updated',
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `, [id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ITEM_TIME_MODIFIED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: origTime,
      newValue: String(needed_by_time).trim(),
      reason: reason || 'Delivery time modified by supplying branch',
      details: `Item "${currentItem.dish_name}" need-by time changed from "${origTime}" to "${String(needed_by_time).trim()}" by ${modifierName}. Approval Required.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_updated', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error modifying item time:', err);
    res.status(500).json({ error: 'Failed to modify item need-by time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/modify-all-times - Supplying branch updates need-by time for all items
router.put('/transfers/:id/modify-all-times', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    const { needed_by_time, reason } = req.body;

    if (!needed_by_time || !String(needed_by_time).trim()) {
      return res.status(400).json({ error: 'New Need By Time is required.' });
    }

    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];
    const modifierName = req.user.name || req.user.username || 'Supplying Staff';
    const origTime = transfer.original_needed_by_time || transfer.needed_by_time || 'ASAP';

    await client.query(`
      UPDATE internal_branch_transfers
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $5
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, id]);

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP
      WHERE transfer_id = $5
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ALL_TIMES_MODIFIED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: origTime,
      newValue: String(needed_by_time).trim(),
      reason: reason || 'All items delivery time modified by supplying branch',
      details: `All items need-by time changed to "${String(needed_by_time).trim()}" by ${modifierName}. Approval Required.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_updated', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error modifying all times:', err);
    res.status(500).json({ error: 'Failed to modify all items need-by time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/items/:itemId/approve-time - Requesting branch approves modified item time
router.put('/transfers/:id/items/:itemId/approve-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id, itemId } = req.params;
    await client.query('BEGIN');

    const itRes = await client.query(`SELECT * FROM internal_branch_transfer_items WHERE id = $1 AND transfer_id = $2 FOR UPDATE`, [itemId, id]);
    if (itRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Item not found.' });
    }
    const item = itRes.rows[0];
    const newTime = item.proposed_needed_by_time || item.needed_by_time;
    const approverName = req.user.name || req.user.username || 'Requesting Branch';

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          time_modified_at = CURRENT_TIMESTAMP
      WHERE id = $1 AND transfer_id = $2
    `, [itemId, id]);

    const pendingTimes = await client.query(`
      SELECT COUNT(*) as count FROM internal_branch_transfer_items
      WHERE transfer_id = $1 AND time_status = 'Time Updated'
    `, [id]);

    if (parseInt(pendingTimes.rows[0].count) === 0) {
      await client.query(`
        UPDATE internal_branch_transfers
        SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
            time_status = 'Approved',
            updated_at = CURRENT_TIMESTAMP
        WHERE id = $1
      `, [id]);
    }

    await logTransferActivity(client, {
      transferId: id,
      action: 'ITEM_TIME_APPROVED',
      fromBranch: req.user.branch,
      toBranch: '',
      user: req.user,
      userRole: req.user.role,
      previousValue: item.original_needed_by_time,
      newValue: newTime,
      reason: 'Modified time approved by requesting branch',
      details: `Item "${item.dish_name}" modified need-by time (${newTime}) approved by ${approverName}.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_approved', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error approving item time:', err);
    res.status(500).json({ error: 'Failed to approve item time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/approve-time - Requesting branch approves all modified times
router.put('/transfers/:id/approve-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];
    const newTime = transfer.proposed_needed_by_time || transfer.needed_by_time;
    const approverName = req.user.name || req.user.username || 'Requesting Branch';

    await client.query(`
      UPDATE internal_branch_transfers
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `, [id]);

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          time_modified_at = CURRENT_TIMESTAMP
      WHERE transfer_id = $1
    `, [id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ALL_TIMES_APPROVED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: transfer.original_needed_by_time,
      newValue: newTime,
      reason: 'Modified delivery time approved by requesting branch',
      details: `All items modified need-by time (${newTime}) approved by ${approverName}.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_approved', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error approving all times:', err);
    res.status(500).json({ error: 'Failed to approve transfer time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/mark-ready - Supplying branch marks as Ready for Dispatch
router.put('/transfers/:id/mark-ready', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found' });
    }

    const transfer = tRes.rows[0];
    const superUser = isSuperUser(req.user);
    const userBranch = req.user.branch;

    if (!superUser && userBranch && userBranch !== 'All' && userBranch !== transfer.to_branch) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: `Unauthorized. Only staff from supplying branch "${transfer.to_branch}" can mark as ready.` });
    }

    const userName = req.user.name || req.user.username || 'Kitchen Staff';

    const updateRes = await client.query(`
      UPDATE internal_branch_transfers
      SET status = 'Ready for Dispatch',
          ready_for_dispatch_at = CURRENT_TIMESTAMP,
          ready_by_name = $1,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $2
      RETURNING *
    `, [userName, transfer.id]);

    const updated = updateRes.rows[0];

    await logTransferActivity(client, {
      transferId: transfer.id,
      action: 'READY_FOR_DISPATCH',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: transfer.status,
      newValue: 'Ready for Dispatch',
      details: `Items prepared and marked Ready for Dispatch by ${userName}.`
    });

    await createBranchNotification(client, {
      targetBranch: transfer.from_branch,
      message: `📦 Request #${transfer.transfer_id} is packed & Ready for Dispatch at ${transfer.to_branch}!`,
      type: 'INTERNAL_TRANSFER_READY'
    });

    await client.query('COMMIT');

    const itemsRes = await pool.query(`SELECT * FROM internal_branch_transfer_items WHERE transfer_id = $1 ORDER BY id ASC`, [transfer.id]);
    const payload = { ...updated, items: itemsRes.rows };

    if (req.io) {
      req.io.emit('internal_transfer_ready', payload);
    }

    res.json(payload);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error marking ready for dispatch:', err);
    res.status(500).json({ error: err.message || 'Failed to mark ready for dispatch' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/items/:itemId/modify-time - Supplying branch updates item need-by time
router.put('/transfers/:id/items/:itemId/modify-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id, itemId } = req.params;
    const { needed_by_time, reason } = req.body;

    if (!needed_by_time || !String(needed_by_time).trim()) {
      return res.status(400).json({ error: 'New Need By Time is required.' });
    }

    await client.query('BEGIN');

    const itRes = await client.query(`SELECT * FROM internal_branch_transfer_items WHERE id = $1 AND transfer_id = $2 FOR UPDATE`, [itemId, id]);
    if (itRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer item not found.' });
    }
    const currentItem = itRes.rows[0];

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];

    const origTime = currentItem.original_needed_by_time || currentItem.needed_by_time || transfer.needed_by_time || 'ASAP';
    const modifierName = req.user.name || req.user.username || 'Supplying Staff';

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP
      WHERE id = $5 AND transfer_id = $6
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, itemId, id]);

    await client.query(`
      UPDATE internal_branch_transfers
      SET time_status = 'Time Updated',
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `, [id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ITEM_TIME_MODIFIED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: origTime,
      newValue: String(needed_by_time).trim(),
      reason: reason || 'Delivery time modified by supplying branch',
      details: `Item "${currentItem.dish_name}" need-by time changed from "${origTime}" to "${String(needed_by_time).trim()}" by ${modifierName}. Approval Required.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_updated', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error modifying item time:', err);
    res.status(500).json({ error: 'Failed to modify item need-by time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/modify-all-times - Supplying branch updates need-by time for all items
router.put('/transfers/:id/modify-all-times', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    const { needed_by_time, reason } = req.body;

    if (!needed_by_time || !String(needed_by_time).trim()) {
      return res.status(400).json({ error: 'New Need By Time is required.' });
    }

    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];
    const modifierName = req.user.name || req.user.username || 'Supplying Staff';
    const origTime = transfer.original_needed_by_time || transfer.needed_by_time || 'ASAP';

    await client.query(`
      UPDATE internal_branch_transfers
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $5
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, id]);

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP
      WHERE transfer_id = $5
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ALL_TIMES_MODIFIED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: origTime,
      newValue: String(needed_by_time).trim(),
      reason: reason || 'All items delivery time modified by supplying branch',
      details: `All items need-by time changed to "${String(needed_by_time).trim()}" by ${modifierName}. Approval Required.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_updated', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error modifying all times:', err);
    res.status(500).json({ error: 'Failed to modify all items need-by time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/items/:itemId/approve-time - Requesting branch approves modified item time
router.put('/transfers/:id/items/:itemId/approve-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id, itemId } = req.params;
    await client.query('BEGIN');

    const itRes = await client.query(`SELECT * FROM internal_branch_transfer_items WHERE id = $1 AND transfer_id = $2 FOR UPDATE`, [itemId, id]);
    if (itRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Item not found.' });
    }
    const item = itRes.rows[0];
    const newTime = item.proposed_needed_by_time || item.needed_by_time;
    const approverName = req.user.name || req.user.username || 'Requesting Branch';

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          time_modified_at = CURRENT_TIMESTAMP
      WHERE id = $1 AND transfer_id = $2
    `, [itemId, id]);

    const pendingTimes = await client.query(`
      SELECT COUNT(*) as count FROM internal_branch_transfer_items
      WHERE transfer_id = $1 AND time_status = 'Time Updated'
    `, [id]);

    if (parseInt(pendingTimes.rows[0].count) === 0) {
      await client.query(`
        UPDATE internal_branch_transfers
        SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
            time_status = 'Approved',
            updated_at = CURRENT_TIMESTAMP
        WHERE id = $1
      `, [id]);
    }

    await logTransferActivity(client, {
      transferId: id,
      action: 'ITEM_TIME_APPROVED',
      fromBranch: req.user.branch,
      toBranch: '',
      user: req.user,
      userRole: req.user.role,
      previousValue: item.original_needed_by_time,
      newValue: newTime,
      reason: 'Modified time approved by requesting branch',
      details: `Item "${item.dish_name}" modified need-by time (${newTime}) approved by ${approverName}.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_approved', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error approving item time:', err);
    res.status(500).json({ error: 'Failed to approve item time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/approve-time - Requesting branch approves all modified times
router.put('/transfers/:id/approve-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];
    const newTime = transfer.proposed_needed_by_time || transfer.needed_by_time;
    const approverName = req.user.name || req.user.username || 'Requesting Branch';

    await client.query(`
      UPDATE internal_branch_transfers
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `, [id]);

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          time_modified_at = CURRENT_TIMESTAMP
      WHERE transfer_id = $1
    `, [id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ALL_TIMES_APPROVED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: transfer.original_needed_by_time,
      newValue: newTime,
      reason: 'Modified delivery time approved by requesting branch',
      details: `All items modified need-by time (${newTime}) approved by ${approverName}.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_approved', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error approving all times:', err);
    res.status(500).json({ error: 'Failed to approve transfer time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/dispatch - Handover & Item-Wise Dispatch
router.put('/transfers/:id/dispatch', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    const { handover_by_name, handover_to_name, notes, items, additional_items } = req.body;

    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found' });
    }

    const transfer = tRes.rows[0];
    const superUser = isSuperUser(req.user);
    const userBranch = req.user.branch;

    if (!superUser && userBranch && userBranch !== 'All' && userBranch !== transfer.to_branch) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: `Unauthorized. Only staff from supplying branch "${transfer.to_branch}" can dispatch this transfer.` });
    }

    const dispatcherName = req.user.name || req.user.username || 'Kitchen Dispatcher';
    const hOverBy = handover_by_name?.trim() || dispatcherName;
    const hOverTo = handover_to_name?.trim() || 'Driver / Delivery Staff';

    let totalDispatchedCount = 0;
    let totalPendingDispatchCount = 0;

    // 1. Process regular accepted items
    if (items && Array.isArray(items)) {
      for (const item of items) {
        const itemRowRes = await client.query(`
          SELECT * FROM internal_branch_transfer_items WHERE id = $1 AND transfer_id = $2 FOR UPDATE
        `, [item.id, transfer.id]);

        if (itemRowRes.rows.length === 0) continue;
        const currentItem = itemRowRes.rows[0];

        // Only items marked Ready to Process or Partially Dispatched are eligible for dispatch
        if (currentItem.item_status !== 'Ready to Process' && currentItem.item_status !== 'Partially Dispatched') {
          continue;
        }

        const acceptedQty = parseFloat(currentItem.accepted_qty !== null && currentItem.accepted_qty !== undefined ? currentItem.accepted_qty : (currentItem.confirmed_qty ?? currentItem.requested_qty ?? 0));
        const dispatchQty = Number(item.dispatch_qty !== undefined ? item.dispatch_qty : (item.sent_qty !== undefined ? item.sent_qty : acceptedQty));

        if (item.mark_pending || item.is_dispatched === false || isNaN(dispatchQty) || dispatchQty <= 0) {
          // If unselected or skipped for this shipment, keep its existing status (e.g. Ready to Process)
          continue;
        } else {
          if (Math.abs(dispatchQty - acceptedQty) > 0.0001 && !hasMinimumReasonWords(item.remarks)) {
            throw new Error(`A reason of at least three words is required when changing dispatch quantity for "${currentItem.dish_name}".`);
          }

          // Validate dispatch quantity cannot exceed accepted quantity
          if (dispatchQty > acceptedQty && !superUser) {
            throw new Error(`Dispatch quantity (${dispatchQty}) for "${currentItem.dish_name}" cannot exceed accepted quantity (${acceptedQty}).`);
          }

          const isPartial = dispatchQty < acceptedQty;
          const status = isPartial ? 'Partially Dispatched' : 'Dispatched';
          const pendingDisp = isPartial ? (acceptedQty - dispatchQty) : 0;
          totalDispatchedCount++;
          if (isPartial) totalPendingDispatchCount++;

          await client.query(`
            UPDATE internal_branch_transfer_items
            SET item_status = $1,
                dispatched_qty = $2,
                sent_qty = $2,
                pending_dispatch_qty = $3,
                pending_receive_qty = $2,
                dispatched_by_name = $4,
                dispatched_at = CURRENT_TIMESTAMP,
                remarks = COALESCE($5, remarks)
            WHERE id = $6 AND transfer_id = $7
          `, [status, dispatchQty, pendingDisp, dispatcherName, item.remarks || null, item.id, transfer.id]);
        }
      }
    }

    // 2. Process Additional Items added during dispatch
    if (additional_items && Array.isArray(additional_items)) {
      for (const extra of additional_items) {
        const extraQty = parseFloat(extra.dispatch_qty || extra.qty || 0);
        if (extraQty > 0 && extra.dish_name) {
          totalDispatchedCount++;
          await client.query(`
            INSERT INTO internal_branch_transfer_items (
              transfer_id, item_id, dish_name, uom, requested_qty, accepted_qty, dispatched_qty, sent_qty, pending_receive_qty, item_status, is_additional, price, remarks, dispatched_by_name, dispatched_at, created_at
            ) VALUES (
              $1, $2, $3, $4, $5, $5, $5, $5, $5, 'Dispatched', TRUE, $6, $7, $8, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
            )
          `, [
            transfer.id,
            extra.item_id || null,
            extra.dish_name.trim(),
            extra.uom || 'Piece',
            extraQty,
            extra.price ? parseFloat(extra.price) : null,
            extra.remarks || 'Additional item added during dispatch',
            dispatcherName
          ]);
        }
      }
    }

    // 3. Determine Overall Transfer Status based on ALL items
    const allTransferItemsRes = await client.query(`
      SELECT id, item_status, requested_qty, accepted_qty, dispatched_qty, sent_qty 
      FROM internal_branch_transfer_items 
      WHERE transfer_id = $1
    `, [transfer.id]);
    const allItems = allTransferItemsRes.rows;

    const hasUndispatchedItems = allItems.some(it => 
      !['Dispatched', 'Partially Dispatched', 'Received', 'Fully Received', 'Rejected'].includes(it.item_status)
    );
    const hasAnyDispatched = allItems.some(it => 
      ['Dispatched', 'Partially Dispatched', 'Received', 'Fully Received'].includes(it.item_status) ||
      parseFloat(it.dispatched_qty || it.sent_qty || 0) > 0
    );

    let finalTransferStatus = 'Dispatched';
    if (!hasAnyDispatched) {
      finalTransferStatus = transfer.status || 'In Progress';
    } else if (hasUndispatchedItems || totalPendingDispatchCount > 0) {
      finalTransferStatus = 'Partially Dispatched';
    } else {
      finalTransferStatus = 'Dispatched';
    }

    const combinedNotes = notes 
      ? (transfer.notes ? `${transfer.notes}\n[Dispatch Notes]: ${notes.trim()}` : `[Dispatch Notes]: ${notes.trim()}`)
      : transfer.notes;

    const updateRes = await client.query(`
      UPDATE internal_branch_transfers
      SET status = $1,
          dispatched_at = CURRENT_TIMESTAMP,
          dispatched_by_user_id = $2,
          dispatched_by_name = $3,
          handover_by_name = $4,
          handover_to_name = $5,
          notes = $6,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $7
      RETURNING *
    `, [finalTransferStatus, req.user.id || null, dispatcherName, hOverBy, hOverTo, combinedNotes, transfer.id]);

    const updatedTransfer = updateRes.rows[0];

    await logTransferActivity(client, {
      transferId: transfer.id,
      action: 'PARCEL_DISPATCHED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: transfer.status,
      newValue: finalTransferStatus,
      details: `Dispatched (${finalTransferStatus}) by "${hOverBy}" to "${hOverTo}". ${totalDispatchedCount} items dispatched, ${totalPendingDispatchCount} pending dispatch.`,
      metadata: { handoverBy: hOverBy, handoverTo: hOverTo, status: finalTransferStatus }
    });

    await createBranchNotification(client, {
      targetBranch: transfer.from_branch,
      message: `🚚 Request #${transfer.transfer_id} has been ${finalTransferStatus} by ${transfer.to_branch}! Handed over to ${hOverTo}.`,
      type: 'INTERNAL_TRANSFER_DISPATCHED'
    });

    await client.query('COMMIT');

    const updatedItems = await pool.query(`
      SELECT * FROM internal_branch_transfer_items WHERE transfer_id = $1 ORDER BY id ASC
    `, [transfer.id]);

    const payload = {
      ...updatedTransfer,
      items: updatedItems.rows
    };

    if (req.io) {
      req.io.emit('internal_transfer_dispatched', payload);
      req.io.emit('internal_transfer_updated', payload);
    }

    res.json(payload);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error dispatching transfer:', err);
    res.status(500).json({ error: err.message || 'Failed to dispatch transfer' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/items/:itemId/modify-time - Supplying branch updates item need-by time
router.put('/transfers/:id/items/:itemId/modify-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id, itemId } = req.params;
    const { needed_by_time, reason } = req.body;

    if (!needed_by_time || !String(needed_by_time).trim()) {
      return res.status(400).json({ error: 'New Need By Time is required.' });
    }

    await client.query('BEGIN');

    const itRes = await client.query(`SELECT * FROM internal_branch_transfer_items WHERE id = $1 AND transfer_id = $2 FOR UPDATE`, [itemId, id]);
    if (itRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer item not found.' });
    }
    const currentItem = itRes.rows[0];

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];

    const origTime = currentItem.original_needed_by_time || currentItem.needed_by_time || transfer.needed_by_time || 'ASAP';
    const modifierName = req.user.name || req.user.username || 'Supplying Staff';

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP
      WHERE id = $5 AND transfer_id = $6
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, itemId, id]);

    await client.query(`
      UPDATE internal_branch_transfers
      SET time_status = 'Time Updated',
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `, [id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ITEM_TIME_MODIFIED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: origTime,
      newValue: String(needed_by_time).trim(),
      reason: reason || 'Delivery time modified by supplying branch',
      details: `Item "${currentItem.dish_name}" need-by time changed from "${origTime}" to "${String(needed_by_time).trim()}" by ${modifierName}. Approval Required.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_updated', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error modifying item time:', err);
    res.status(500).json({ error: 'Failed to modify item need-by time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/modify-all-times - Supplying branch updates need-by time for all items
router.put('/transfers/:id/modify-all-times', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    const { needed_by_time, reason } = req.body;

    if (!needed_by_time || !String(needed_by_time).trim()) {
      return res.status(400).json({ error: 'New Need By Time is required.' });
    }

    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];
    const modifierName = req.user.name || req.user.username || 'Supplying Staff';
    const origTime = transfer.original_needed_by_time || transfer.needed_by_time || 'ASAP';

    await client.query(`
      UPDATE internal_branch_transfers
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $5
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, id]);

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP
      WHERE transfer_id = $5
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ALL_TIMES_MODIFIED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: origTime,
      newValue: String(needed_by_time).trim(),
      reason: reason || 'All items delivery time modified by supplying branch',
      details: `All items need-by time changed to "${String(needed_by_time).trim()}" by ${modifierName}. Approval Required.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_updated', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error modifying all times:', err);
    res.status(500).json({ error: 'Failed to modify all items need-by time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/items/:itemId/approve-time - Requesting branch approves modified item time
router.put('/transfers/:id/items/:itemId/approve-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id, itemId } = req.params;
    await client.query('BEGIN');

    const itRes = await client.query(`SELECT * FROM internal_branch_transfer_items WHERE id = $1 AND transfer_id = $2 FOR UPDATE`, [itemId, id]);
    if (itRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Item not found.' });
    }
    const item = itRes.rows[0];
    const newTime = item.proposed_needed_by_time || item.needed_by_time;
    const approverName = req.user.name || req.user.username || 'Requesting Branch';

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          time_modified_at = CURRENT_TIMESTAMP
      WHERE id = $1 AND transfer_id = $2
    `, [itemId, id]);

    const pendingTimes = await client.query(`
      SELECT COUNT(*) as count FROM internal_branch_transfer_items
      WHERE transfer_id = $1 AND time_status = 'Time Updated'
    `, [id]);

    if (parseInt(pendingTimes.rows[0].count) === 0) {
      await client.query(`
        UPDATE internal_branch_transfers
        SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
            time_status = 'Approved',
            updated_at = CURRENT_TIMESTAMP
        WHERE id = $1
      `, [id]);
    }

    await logTransferActivity(client, {
      transferId: id,
      action: 'ITEM_TIME_APPROVED',
      fromBranch: req.user.branch,
      toBranch: '',
      user: req.user,
      userRole: req.user.role,
      previousValue: item.original_needed_by_time,
      newValue: newTime,
      reason: 'Modified time approved by requesting branch',
      details: `Item "${item.dish_name}" modified need-by time (${newTime}) approved by ${approverName}.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_approved', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error approving item time:', err);
    res.status(500).json({ error: 'Failed to approve item time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/approve-time - Requesting branch approves all modified times
router.put('/transfers/:id/approve-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];
    const newTime = transfer.proposed_needed_by_time || transfer.needed_by_time;
    const approverName = req.user.name || req.user.username || 'Requesting Branch';

    await client.query(`
      UPDATE internal_branch_transfers
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `, [id]);

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          time_modified_at = CURRENT_TIMESTAMP
      WHERE transfer_id = $1
    `, [id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ALL_TIMES_APPROVED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: transfer.original_needed_by_time,
      newValue: newTime,
      reason: 'Modified delivery time approved by requesting branch',
      details: `All items modified need-by time (${newTime}) approved by ${approverName}.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_approved', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error approving all times:', err);
    res.status(500).json({ error: 'Failed to approve transfer time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/receive - Requesting branch confirms receiving & verifies quantities item-wise
router.put('/transfers/:id/receive', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    const { items, discrepancy_reason, notes } = req.body;

    if (!items || !Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: 'Received items data is required.' });
    }

    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found' });
    }

    const transfer = tRes.rows[0];
    const superUser = isSuperUser(req.user);
    const userBranch = req.user.branch;

    if (!superUser && userBranch && userBranch !== 'All' && userBranch !== transfer.from_branch) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: `Unauthorized. Only staff from requesting branch "${transfer.from_branch}" can receive and verify this transfer.` });
    }

    const receiverName = req.user.name || req.user.username || 'Staff Receiver';
    const receivedBefore = await snapshotReceived(client, transfer.id);
    let hasDiscrepancy = false;
    let anyReceived = false;
    let anyPending = false;
    let allReceived = true;
    let allRejected = true;
    const itemDiscrepancies = [];

    for (const item of items) {
      const itemRowRes = await client.query(`
        SELECT * FROM internal_branch_transfer_items WHERE id = $1 AND transfer_id = $2 FOR UPDATE
      `, [item.id, transfer.id]);

      if (itemRowRes.rows.length === 0) continue;
      const currentItem = itemRowRes.rows[0];

      // Dispatched quantity is base benchmark
      const baseDispatched = parseFloat(currentItem.dispatched_qty !== null && currentItem.dispatched_qty !== undefined ? currentItem.dispatched_qty : (currentItem.sent_qty || 0));

      if (baseDispatched <= 0) {
        // Skip items that were never dispatched
        continue;
      }

      if (item.is_rejected) {
        // Item rejected by receiving branch
        allReceived = false;
        hasDiscrepancy = true;
        const rejQty = parseFloat(item.rejected_qty !== undefined ? item.rejected_qty : baseDispatched);
        const reasonText = item.rejection_reason?.trim() || discrepancy_reason?.trim() || 'Damaged / rejected at receiving';

        itemDiscrepancies.push({
          dish_name: currentItem.dish_name,
          uom: currentItem.uom,
          dispatched_qty: baseDispatched,
          received_qty: 0,
          rejected_qty: rejQty,
          status: 'Rejected',
          reason: reasonText
        });

        await client.query(`
          UPDATE internal_branch_transfer_items
          SET item_status = 'Rejected',
              rejected_receive_qty = $1,
              received_qty = 0,
              pending_receive_qty = 0,
              variance_qty = -$1,
              receive_rejection_reason = $2,
              receive_rejected_by_name = $3,
              receive_rejected_at = CURRENT_TIMESTAMP,
              remarks = COALESCE($4, remarks)
          WHERE id = $5 AND transfer_id = $6
        `, [rejQty, reasonText, receiverName, item.remarks || null, item.id, transfer.id]);

      } else if (item.mark_pending || item.is_received === false) {
        // Item explicitly marked as Pending Receive (not yet arrived)
        allReceived = false;
        allRejected = false;
        anyPending = true;
        const recQty = item.received_qty === undefined || item.received_qty === null || item.received_qty === '' ? 0 : Number(item.received_qty);
        if (!Number.isFinite(recQty) || recQty < 0) {
          throw new Error(`Received quantity for "${currentItem.dish_name}" must be a non-negative number.`);
        }
        const pendingQty = Math.max(0, baseDispatched - recQty);

        if (recQty > 0) anyReceived = true;

        await client.query(`
          UPDATE internal_branch_transfer_items
          SET item_status = 'Pending Receive',
              received_qty = $1,
              pending_receive_qty = $2,
              variance_qty = -$2,
              remarks = COALESCE($3, remarks)
          WHERE id = $4 AND transfer_id = $5
        `, [recQty, pendingQty, item.remarks || null, item.id, transfer.id]);

      } else {
        // Normal receiving
        const recQty = Number(item.received_qty);
        if (!Number.isFinite(recQty) || recQty < 0) {
          throw new Error(`Received quantity for "${currentItem.dish_name}" must be a non-negative number.`);
        }

        allRejected = false;
        if (recQty > 0) anyReceived = true;

        const variance = recQty - baseDispatched;
        if (Math.abs(variance) > 0.0001) {
          hasDiscrepancy = true;
          itemDiscrepancies.push({
            dish_name: currentItem.dish_name,
            uom: currentItem.uom,
            dispatched_qty: baseDispatched,
            received_qty: recQty,
            variance_qty: variance
          });
        }

        const isFullyRec = recQty >= baseDispatched;
        if (!isFullyRec) {
          allReceived = false;
          anyPending = true;
        }

        const itemStatus = isFullyRec ? 'Fully Received' : (recQty > 0 ? 'Partially Received' : 'Pending Receive');
        const pendingQty = Math.max(0, baseDispatched - recQty);

        await client.query(`
          UPDATE internal_branch_transfer_items
          SET item_status = $1,
              received_qty = $2,
              variance_qty = $3,
              pending_receive_qty = $4,
              received_by_name = $5,
              received_at = CURRENT_TIMESTAMP,
              remarks = COALESCE($6, remarks)
          WHERE id = $7 AND transfer_id = $8
        `, [itemStatus, recQty, variance, pendingQty, receiverName, item.remarks || null, item.id, transfer.id]);
      }
    }

    if (hasDiscrepancy && !hasMinimumReasonWords(discrepancy_reason)) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'A discrepancy reason of at least three words is required.' });
    }

    // Determine final transfer status by checking ALL dispatched items in the transfer
    const allTransferItemsRes = await client.query(`
      SELECT id, item_status, requested_qty, accepted_qty, dispatched_qty, sent_qty, received_qty 
      FROM internal_branch_transfer_items 
      WHERE transfer_id = $1
    `, [transfer.id]);
    const allTransferItems = allTransferItemsRes.rows;

    const dispatchedItemsList = allTransferItems.filter(it => {
      const dQ = parseFloat(it.dispatched_qty !== null && it.dispatched_qty !== undefined ? it.dispatched_qty : (it.sent_qty || 0));
      return dQ > 0;
    });

    const unreceivedDispatchedItems = dispatchedItemsList.filter(it => 
      !['Received', 'Fully Received', 'Rejected'].includes(it.item_status)
    );
    const allItemsRejected = allTransferItems.every(it => it.item_status === 'Rejected');
    const allFinished = allTransferItems.every(it => ['Received', 'Fully Received', 'Rejected'].includes(it.item_status));

    let finalTransferStatus = 'Completed';
    if (allItemsRejected) {
      finalTransferStatus = 'Rejected';
    } else if (!allFinished || unreceivedDispatchedItems.length > 0 || anyPending) {
      finalTransferStatus = 'Partially Received';
    } else {
      finalTransferStatus = 'Completed';
    }

    const combinedNotes = notes 
      ? (transfer.notes ? `${transfer.notes}\n[Receiving Notes]: ${notes.trim()}` : `[Receiving Notes]: ${notes.trim()}`)
      : transfer.notes;

    const updateRes = await client.query(`
      UPDATE internal_branch_transfers
      SET status = $1,
          received_at = CURRENT_TIMESTAMP,
          received_by_user_id = COALESCE(received_by_user_id, $2),
          received_by_name = COALESCE(received_by_name, $3),
          discrepancy_reason = COALESCE($4, discrepancy_reason),
          notes = $5,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $6
      RETURNING *
    `, [
      finalTransferStatus,
      req.user.id || null,
      receiverName,
      discrepancy_reason ? discrepancy_reason.trim() : null,
      combinedNotes,
      transfer.id
    ]);

    const updatedTransfer = updateRes.rows[0];

    const discrepancySummary = hasDiscrepancy
      ? itemDiscrepancies.map(d => `${d.dish_name}: sent ${d.dispatched_qty} ${d.uom}, received ${d.received_qty} ${d.uom} (${d.status || (d.variance_qty < 0 ? 'Shortage ' + d.variance_qty : 'Excess +' + d.variance_qty)})`).join('; ')
      : 'All dispatched item quantities verified matching.';

    await logTransferActivity(client, {
      transferId: transfer.id,
      action: 'PARCEL_RECEIVED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: transfer.status,
      newValue: finalTransferStatus,
      reason: discrepancy_reason || null,
      details: `Received by ${receiverName}. Status: ${finalTransferStatus}. ${discrepancySummary}`,
      metadata: { status: finalTransferStatus, discrepancies: itemDiscrepancies, reason: discrepancy_reason, receipts: receiptChanges(receivedBefore, await snapshotReceived(client, transfer.id)) }
    });

    await createBranchNotification(client, {
      targetBranch: transfer.to_branch,
      message: `✅ Request #${transfer.transfer_id} received by ${transfer.from_branch} (${finalTransferStatus}). ${discrepancySummary}`,
      type: 'INTERNAL_TRANSFER_RECEIVED'
    });

    await client.query('COMMIT');

    const updatedItems = await pool.query(`
      SELECT ti.*,
        COALESCE(ti.sku, i.short_code, CONCAT('SKU-', ti.item_id)) as sku,
        COALESCE(ti.image_url, i.image_url) as image_url,
        COALESCE(ti.price, i.price) as price,
        COALESCE(ti.received_by_name, t.received_by_name) as received_by_name,
        COALESCE(ti.received_at, t.received_at) as received_at,
        COALESCE(ti.dispatched_by_name, t.dispatched_by_name) as dispatched_by_name,
        COALESCE(ti.dispatched_at, t.dispatched_at) as dispatched_at
      FROM internal_branch_transfer_items ti
      JOIN internal_branch_transfers t ON t.id = ti.transfer_id
      LEFT JOIN items i ON ti.item_id = i.id
      WHERE ti.transfer_id = $1
      ORDER BY ti.id ASC
    `, [transfer.id]);

    const payload = {
      ...updatedTransfer,
      items: updatedItems.rows
    };

    if (req.io) {
      req.io.emit('internal_transfer_received', payload);
      req.io.emit('internal_transfer_updated', payload);
    }

    res.json(payload);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error receiving transfer:', err);
    res.status(500).json({ error: err.message || 'Failed to receive transfer' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/items/:itemId/modify-time - Supplying branch updates item need-by time
router.put('/transfers/:id/items/:itemId/modify-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id, itemId } = req.params;
    const { needed_by_time, reason } = req.body;

    if (!needed_by_time || !String(needed_by_time).trim()) {
      return res.status(400).json({ error: 'New Need By Time is required.' });
    }

    await client.query('BEGIN');

    const itRes = await client.query(`SELECT * FROM internal_branch_transfer_items WHERE id = $1 AND transfer_id = $2 FOR UPDATE`, [itemId, id]);
    if (itRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer item not found.' });
    }
    const currentItem = itRes.rows[0];

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];

    const origTime = currentItem.original_needed_by_time || currentItem.needed_by_time || transfer.needed_by_time || 'ASAP';
    const modifierName = req.user.name || req.user.username || 'Supplying Staff';

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP
      WHERE id = $5 AND transfer_id = $6
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, itemId, id]);

    await client.query(`
      UPDATE internal_branch_transfers
      SET time_status = 'Time Updated',
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `, [id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ITEM_TIME_MODIFIED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: origTime,
      newValue: String(needed_by_time).trim(),
      reason: reason || 'Delivery time modified by supplying branch',
      details: `Item "${currentItem.dish_name}" need-by time changed from "${origTime}" to "${String(needed_by_time).trim()}" by ${modifierName}. Approval Required.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_updated', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error modifying item time:', err);
    res.status(500).json({ error: 'Failed to modify item need-by time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/modify-all-times - Supplying branch updates need-by time for all items
router.put('/transfers/:id/modify-all-times', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    const { needed_by_time, reason } = req.body;

    if (!needed_by_time || !String(needed_by_time).trim()) {
      return res.status(400).json({ error: 'New Need By Time is required.' });
    }

    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];
    const modifierName = req.user.name || req.user.username || 'Supplying Staff';
    const origTime = transfer.original_needed_by_time || transfer.needed_by_time || 'ASAP';

    await client.query(`
      UPDATE internal_branch_transfers
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $5
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, id]);

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP
      WHERE transfer_id = $5
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ALL_TIMES_MODIFIED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: origTime,
      newValue: String(needed_by_time).trim(),
      reason: reason || 'All items delivery time modified by supplying branch',
      details: `All items need-by time changed to "${String(needed_by_time).trim()}" by ${modifierName}. Approval Required.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_updated', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error modifying all times:', err);
    res.status(500).json({ error: 'Failed to modify all items need-by time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/items/:itemId/approve-time - Requesting branch approves modified item time
router.put('/transfers/:id/items/:itemId/approve-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id, itemId } = req.params;
    await client.query('BEGIN');

    const itRes = await client.query(`SELECT * FROM internal_branch_transfer_items WHERE id = $1 AND transfer_id = $2 FOR UPDATE`, [itemId, id]);
    if (itRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Item not found.' });
    }
    const item = itRes.rows[0];
    const newTime = item.proposed_needed_by_time || item.needed_by_time;
    const approverName = req.user.name || req.user.username || 'Requesting Branch';

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          time_modified_at = CURRENT_TIMESTAMP
      WHERE id = $1 AND transfer_id = $2
    `, [itemId, id]);

    const pendingTimes = await client.query(`
      SELECT COUNT(*) as count FROM internal_branch_transfer_items
      WHERE transfer_id = $1 AND time_status = 'Time Updated'
    `, [id]);

    if (parseInt(pendingTimes.rows[0].count) === 0) {
      await client.query(`
        UPDATE internal_branch_transfers
        SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
            time_status = 'Approved',
            updated_at = CURRENT_TIMESTAMP
        WHERE id = $1
      `, [id]);
    }

    await logTransferActivity(client, {
      transferId: id,
      action: 'ITEM_TIME_APPROVED',
      fromBranch: req.user.branch,
      toBranch: '',
      user: req.user,
      userRole: req.user.role,
      previousValue: item.original_needed_by_time,
      newValue: newTime,
      reason: 'Modified time approved by requesting branch',
      details: `Item "${item.dish_name}" modified need-by time (${newTime}) approved by ${approverName}.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_approved', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error approving item time:', err);
    res.status(500).json({ error: 'Failed to approve item time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/approve-time - Requesting branch approves all modified times
router.put('/transfers/:id/approve-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];
    const newTime = transfer.proposed_needed_by_time || transfer.needed_by_time;
    const approverName = req.user.name || req.user.username || 'Requesting Branch';

    await client.query(`
      UPDATE internal_branch_transfers
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `, [id]);

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          time_modified_at = CURRENT_TIMESTAMP
      WHERE transfer_id = $1
    `, [id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ALL_TIMES_APPROVED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: transfer.original_needed_by_time,
      newValue: newTime,
      reason: 'Modified delivery time approved by requesting branch',
      details: `All items modified need-by time (${newTime}) approved by ${approverName}.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_approved', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error approving all times:', err);
    res.status(500).json({ error: 'Failed to approve transfer time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/items/:itemId/receive - Receive individual dispatched item independently
router.put('/transfers/:id/items/:itemId/receive', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id, itemId } = req.params;
    const { received_qty, discrepancy_reason, remarks, is_rejected, rejection_reason } = req.body;

    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found' });
    }

    const transfer = tRes.rows[0];
    const superUser = isSuperUser(req.user);
    const userBranch = req.user.branch;

    if (!superUser && userBranch && userBranch !== 'All' && userBranch !== transfer.from_branch) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: `Unauthorized. Only staff from requesting branch "${transfer.from_branch}" can receive this item.` });
    }

    const itemRes = await client.query(`
      SELECT * FROM internal_branch_transfer_items WHERE id = $1 AND transfer_id = $2 FOR UPDATE
    `, [itemId, transfer.id]);

    if (itemRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer item not found' });
    }

    const currentItem = itemRes.rows[0];
    const baseDispatched = parseFloat(currentItem.dispatched_qty !== null && currentItem.dispatched_qty !== undefined ? currentItem.dispatched_qty : (currentItem.sent_qty || 0));

    if (baseDispatched <= 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: `Item "${currentItem.dish_name}" has not been dispatched yet and cannot be received.` });
    }

    const receiverName = req.user.name || req.user.username || 'Staff Receiver';
    const receivedBefore = await snapshotReceived(client, transfer.id);
    let itemStatus = 'Received';
    let finalRecQty = baseDispatched;
    let hasVariance = false;
    let variance = 0;

    if (is_rejected) {
      itemStatus = 'Rejected';
      finalRecQty = 0;
      const rejReason = rejection_reason?.trim() || discrepancy_reason?.trim() || 'Item rejected at receiving';
      await client.query(`
        UPDATE internal_branch_transfer_items
        SET item_status = 'Rejected',
            rejected_receive_qty = $1,
            received_qty = 0,
            pending_receive_qty = 0,
            variance_qty = -$1,
            receive_rejection_reason = $2,
            receive_rejected_by_name = $3,
            receive_rejected_at = CURRENT_TIMESTAMP,
            remarks = COALESCE($4, remarks)
        WHERE id = $5 AND transfer_id = $6
      `, [baseDispatched, rejReason, receiverName, remarks || null, currentItem.id, transfer.id]);
    } else {
      finalRecQty = received_qty !== undefined && received_qty !== null ? Number(received_qty) : baseDispatched;
      if (!Number.isFinite(finalRecQty) || finalRecQty < 0) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'Received quantity must be a non-negative number.' });
      }

      variance = finalRecQty - baseDispatched;
      hasVariance = Math.abs(variance) > 0.0001;

      if (hasVariance && !hasMinimumReasonWords(discrepancy_reason)) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: `A discrepancy reason of at least three words is required for "${currentItem.dish_name}".` });
      }

      const isFullyRec = finalRecQty >= baseDispatched;
      itemStatus = isFullyRec ? 'Received' : (finalRecQty > 0 ? 'Partially Received' : 'Pending Receive');
      const pendingQty = Math.max(0, baseDispatched - finalRecQty);

      await client.query(`
        UPDATE internal_branch_transfer_items
        SET item_status = $1,
            received_qty = $2,
            pending_receive_qty = $3,
            variance_qty = $4,
            received_by_name = $5,
            received_at = CURRENT_TIMESTAMP,
            remarks = COALESCE($6, remarks)
        WHERE id = $7 AND transfer_id = $8
      `, [itemStatus, finalRecQty, pendingQty, variance, receiverName, remarks || null, currentItem.id, transfer.id]);
    }

    // Recalculate parent transfer status based on all dispatched items
    const allItemsRes = await client.query(`
      SELECT id, item_status, requested_qty, accepted_qty, sent_qty, dispatched_qty, received_qty 
      FROM internal_branch_transfer_items 
      WHERE transfer_id = $1
    `, [transfer.id]);
    const allItems = allItemsRes.rows;

    const dispatchedItemsList = allItems.filter(it => {
      const dQ = parseFloat(it.dispatched_qty !== null && it.dispatched_qty !== undefined ? it.dispatched_qty : (it.sent_qty || 0));
      return dQ > 0;
    });

    const unreceivedDispatched = dispatchedItemsList.filter(it => 
      !['Received', 'Fully Received', 'Rejected'].includes(it.item_status)
    );
    const allRejected = allItems.every(it => it.item_status === 'Rejected');
    const allFinished = allItems.every(it => ['Received', 'Fully Received', 'Rejected'].includes(it.item_status));

    let newTransferStatus = 'Completed';
    if (allRejected) {
      newTransferStatus = 'Rejected';
    } else if (!allFinished || unreceivedDispatched.length > 0) {
      newTransferStatus = 'Partially Received';
    } else {
      newTransferStatus = 'Completed';
    }

    const updateRes = await client.query(`
      UPDATE internal_branch_transfers
      SET status = $1,
          received_at = CURRENT_TIMESTAMP,
          received_by_user_id = COALESCE(received_by_user_id, $2),
          received_by_name = COALESCE(received_by_name, $3),
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $4
      RETURNING *
    `, [newTransferStatus, req.user.id || null, receiverName, transfer.id]);

    const updatedTransfer = updateRes.rows[0];

    await logTransferActivity(client, {
      transferId: transfer.id,
      action: 'ITEM_RECEIVED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: transfer.status,
      newValue: newTransferStatus,
      reason: discrepancy_reason || null,
      details: `Item "${currentItem.dish_name}" received (${finalRecQty} ${currentItem.uom}) by ${receiverName}. Overall Transfer Status: ${newTransferStatus}.`,
      metadata: { itemId: currentItem.id, dish_name: currentItem.dish_name, received_qty: finalRecQty, status: newTransferStatus, receipts: receiptChanges(receivedBefore, await snapshotReceived(client, transfer.id)) }
    });

    await client.query('COMMIT');

    const updatedItems = await pool.query(`
      SELECT ti.*,
        COALESCE(ti.sku, i.short_code, CONCAT('SKU-', ti.item_id)) as sku,
        COALESCE(ti.image_url, i.image_url) as image_url,
        COALESCE(ti.price, i.price) as price,
        COALESCE(ti.received_by_name, t.received_by_name) as received_by_name,
        COALESCE(ti.received_at, t.received_at) as received_at,
        COALESCE(ti.dispatched_by_name, t.dispatched_by_name) as dispatched_by_name,
        COALESCE(ti.dispatched_at, t.dispatched_at) as dispatched_at
      FROM internal_branch_transfer_items ti
      JOIN internal_branch_transfers t ON t.id = ti.transfer_id
      LEFT JOIN items i ON ti.item_id = i.id
      WHERE ti.transfer_id = $1
      ORDER BY ti.id ASC
    `, [transfer.id]);

    const payload = {
      ...updatedTransfer,
      items: updatedItems.rows
    };

    if (req.io) {
      req.io.emit('internal_transfer_received', payload);
      req.io.emit('internal_transfer_updated', payload);
    }

    res.json(payload);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error receiving individual item:', err);
    res.status(500).json({ error: err.message || 'Failed to receive item' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/items/:itemId/modify-time - Supplying branch updates item need-by time
router.put('/transfers/:id/items/:itemId/modify-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id, itemId } = req.params;
    const { needed_by_time, reason } = req.body;

    if (!needed_by_time || !String(needed_by_time).trim()) {
      return res.status(400).json({ error: 'New Need By Time is required.' });
    }

    await client.query('BEGIN');

    const itRes = await client.query(`SELECT * FROM internal_branch_transfer_items WHERE id = $1 AND transfer_id = $2 FOR UPDATE`, [itemId, id]);
    if (itRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer item not found.' });
    }
    const currentItem = itRes.rows[0];

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];

    const origTime = currentItem.original_needed_by_time || currentItem.needed_by_time || transfer.needed_by_time || 'ASAP';
    const modifierName = req.user.name || req.user.username || 'Supplying Staff';

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP
      WHERE id = $5 AND transfer_id = $6
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, itemId, id]);

    await client.query(`
      UPDATE internal_branch_transfers
      SET time_status = 'Time Updated',
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `, [id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ITEM_TIME_MODIFIED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: origTime,
      newValue: String(needed_by_time).trim(),
      reason: reason || 'Delivery time modified by supplying branch',
      details: `Item "${currentItem.dish_name}" need-by time changed from "${origTime}" to "${String(needed_by_time).trim()}" by ${modifierName}. Approval Required.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_updated', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error modifying item time:', err);
    res.status(500).json({ error: 'Failed to modify item need-by time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/modify-all-times - Supplying branch updates need-by time for all items
router.put('/transfers/:id/modify-all-times', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    const { needed_by_time, reason } = req.body;

    if (!needed_by_time || !String(needed_by_time).trim()) {
      return res.status(400).json({ error: 'New Need By Time is required.' });
    }

    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];
    const modifierName = req.user.name || req.user.username || 'Supplying Staff';
    const origTime = transfer.original_needed_by_time || transfer.needed_by_time || 'ASAP';

    await client.query(`
      UPDATE internal_branch_transfers
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $5
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, id]);

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP
      WHERE transfer_id = $5
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ALL_TIMES_MODIFIED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: origTime,
      newValue: String(needed_by_time).trim(),
      reason: reason || 'All items delivery time modified by supplying branch',
      details: `All items need-by time changed to "${String(needed_by_time).trim()}" by ${modifierName}. Approval Required.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_updated', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error modifying all times:', err);
    res.status(500).json({ error: 'Failed to modify all items need-by time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/items/:itemId/approve-time - Requesting branch approves modified item time
router.put('/transfers/:id/items/:itemId/approve-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id, itemId } = req.params;
    await client.query('BEGIN');

    const itRes = await client.query(`SELECT * FROM internal_branch_transfer_items WHERE id = $1 AND transfer_id = $2 FOR UPDATE`, [itemId, id]);
    if (itRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Item not found.' });
    }
    const item = itRes.rows[0];
    const newTime = item.proposed_needed_by_time || item.needed_by_time;
    const approverName = req.user.name || req.user.username || 'Requesting Branch';

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          time_modified_at = CURRENT_TIMESTAMP
      WHERE id = $1 AND transfer_id = $2
    `, [itemId, id]);

    const pendingTimes = await client.query(`
      SELECT COUNT(*) as count FROM internal_branch_transfer_items
      WHERE transfer_id = $1 AND time_status = 'Time Updated'
    `, [id]);

    if (parseInt(pendingTimes.rows[0].count) === 0) {
      await client.query(`
        UPDATE internal_branch_transfers
        SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
            time_status = 'Approved',
            updated_at = CURRENT_TIMESTAMP
        WHERE id = $1
      `, [id]);
    }

    await logTransferActivity(client, {
      transferId: id,
      action: 'ITEM_TIME_APPROVED',
      fromBranch: req.user.branch,
      toBranch: '',
      user: req.user,
      userRole: req.user.role,
      previousValue: item.original_needed_by_time,
      newValue: newTime,
      reason: 'Modified time approved by requesting branch',
      details: `Item "${item.dish_name}" modified need-by time (${newTime}) approved by ${approverName}.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_approved', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error approving item time:', err);
    res.status(500).json({ error: 'Failed to approve item time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/approve-time - Requesting branch approves all modified times
router.put('/transfers/:id/approve-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];
    const newTime = transfer.proposed_needed_by_time || transfer.needed_by_time;
    const approverName = req.user.name || req.user.username || 'Requesting Branch';

    await client.query(`
      UPDATE internal_branch_transfers
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `, [id]);

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          time_modified_at = CURRENT_TIMESTAMP
      WHERE transfer_id = $1
    `, [id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ALL_TIMES_APPROVED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: transfer.original_needed_by_time,
      newValue: newTime,
      reason: 'Modified delivery time approved by requesting branch',
      details: `All items modified need-by time (${newTime}) approved by ${approverName}.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_approved', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error approving all times:', err);
    res.status(500).json({ error: 'Failed to approve transfer time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/complete - Mark transfer as Completed
router.put('/transfers/:id/complete', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found' });
    }

    const transfer = tRes.rows[0];
    const updateRes = await client.query(`
      UPDATE internal_branch_transfers
      SET status = 'Completed', updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
      RETURNING *
    `, [transfer.id]);

    const updated = updateRes.rows[0];

    await logTransferActivity(client, {
      transferId: transfer.id,
      action: 'TRANSFER_COMPLETED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: transfer.status,
      newValue: 'Completed',
      details: `Transfer marked as Completed.`
    });

    await client.query('COMMIT');

    if (req.io) {
      req.io.emit('internal_transfer_completed', updated);
    }

    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error completing transfer:', err);
    res.status(500).json({ error: 'Failed to complete transfer' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/items/:itemId/modify-time - Supplying branch updates item need-by time
router.put('/transfers/:id/items/:itemId/modify-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id, itemId } = req.params;
    const { needed_by_time, reason } = req.body;

    if (!needed_by_time || !String(needed_by_time).trim()) {
      return res.status(400).json({ error: 'New Need By Time is required.' });
    }

    await client.query('BEGIN');

    const itRes = await client.query(`SELECT * FROM internal_branch_transfer_items WHERE id = $1 AND transfer_id = $2 FOR UPDATE`, [itemId, id]);
    if (itRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer item not found.' });
    }
    const currentItem = itRes.rows[0];

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];

    const origTime = currentItem.original_needed_by_time || currentItem.needed_by_time || transfer.needed_by_time || 'ASAP';
    const modifierName = req.user.name || req.user.username || 'Supplying Staff';

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP
      WHERE id = $5 AND transfer_id = $6
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, itemId, id]);

    await client.query(`
      UPDATE internal_branch_transfers
      SET time_status = 'Time Updated',
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `, [id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ITEM_TIME_MODIFIED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: origTime,
      newValue: String(needed_by_time).trim(),
      reason: reason || 'Delivery time modified by supplying branch',
      details: `Item "${currentItem.dish_name}" need-by time changed from "${origTime}" to "${String(needed_by_time).trim()}" by ${modifierName}. Approval Required.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_updated', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error modifying item time:', err);
    res.status(500).json({ error: 'Failed to modify item need-by time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/modify-all-times - Supplying branch updates need-by time for all items
router.put('/transfers/:id/modify-all-times', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    const { needed_by_time, reason } = req.body;

    if (!needed_by_time || !String(needed_by_time).trim()) {
      return res.status(400).json({ error: 'New Need By Time is required.' });
    }

    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];
    const modifierName = req.user.name || req.user.username || 'Supplying Staff';
    const origTime = transfer.original_needed_by_time || transfer.needed_by_time || 'ASAP';

    await client.query(`
      UPDATE internal_branch_transfers
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $5
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, id]);

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP
      WHERE transfer_id = $5
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ALL_TIMES_MODIFIED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: origTime,
      newValue: String(needed_by_time).trim(),
      reason: reason || 'All items delivery time modified by supplying branch',
      details: `All items need-by time changed to "${String(needed_by_time).trim()}" by ${modifierName}. Approval Required.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_updated', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error modifying all times:', err);
    res.status(500).json({ error: 'Failed to modify all items need-by time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/items/:itemId/approve-time - Requesting branch approves modified item time
router.put('/transfers/:id/items/:itemId/approve-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id, itemId } = req.params;
    await client.query('BEGIN');

    const itRes = await client.query(`SELECT * FROM internal_branch_transfer_items WHERE id = $1 AND transfer_id = $2 FOR UPDATE`, [itemId, id]);
    if (itRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Item not found.' });
    }
    const item = itRes.rows[0];
    const newTime = item.proposed_needed_by_time || item.needed_by_time;
    const approverName = req.user.name || req.user.username || 'Requesting Branch';

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          time_modified_at = CURRENT_TIMESTAMP
      WHERE id = $1 AND transfer_id = $2
    `, [itemId, id]);

    const pendingTimes = await client.query(`
      SELECT COUNT(*) as count FROM internal_branch_transfer_items
      WHERE transfer_id = $1 AND time_status = 'Time Updated'
    `, [id]);

    if (parseInt(pendingTimes.rows[0].count) === 0) {
      await client.query(`
        UPDATE internal_branch_transfers
        SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
            time_status = 'Approved',
            updated_at = CURRENT_TIMESTAMP
        WHERE id = $1
      `, [id]);
    }

    await logTransferActivity(client, {
      transferId: id,
      action: 'ITEM_TIME_APPROVED',
      fromBranch: req.user.branch,
      toBranch: '',
      user: req.user,
      userRole: req.user.role,
      previousValue: item.original_needed_by_time,
      newValue: newTime,
      reason: 'Modified time approved by requesting branch',
      details: `Item "${item.dish_name}" modified need-by time (${newTime}) approved by ${approverName}.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_approved', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error approving item time:', err);
    res.status(500).json({ error: 'Failed to approve item time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/approve-time - Requesting branch approves all modified times
router.put('/transfers/:id/approve-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];
    const newTime = transfer.proposed_needed_by_time || transfer.needed_by_time;
    const approverName = req.user.name || req.user.username || 'Requesting Branch';

    await client.query(`
      UPDATE internal_branch_transfers
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `, [id]);

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          time_modified_at = CURRENT_TIMESTAMP
      WHERE transfer_id = $1
    `, [id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ALL_TIMES_APPROVED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: transfer.original_needed_by_time,
      newValue: newTime,
      reason: 'Modified delivery time approved by requesting branch',
      details: `All items modified need-by time (${newTime}) approved by ${approverName}.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_approved', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error approving all times:', err);
    res.status(500).json({ error: 'Failed to approve transfer time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/cancel - Cancel transfer
router.put('/transfers/:id/cancel', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    const { reason } = req.body;

    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found' });
    }

    const transfer = tRes.rows[0];
    if (transfer.status === 'Completed' || transfer.status === 'Cancelled') {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: `Transfers in "${transfer.status}" status cannot be cancelled.` });
    }

    const superUser = isSuperUser(req.user);
    const userBranch = req.user.branch;

    if (!superUser && userBranch && userBranch !== 'All' && userBranch !== transfer.from_branch && userBranch !== transfer.to_branch) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Unauthorized to cancel this transfer.' });
    }

    const cancelNote = reason 
      ? (transfer.notes ? `${transfer.notes}\n[Cancelled]: ${reason.trim()}` : `[Cancelled]: ${reason.trim()}`)
      : transfer.notes;

    const updateRes = await client.query(`
      UPDATE internal_branch_transfers
      SET status = 'Cancelled', notes = $1, updated_at = CURRENT_TIMESTAMP
      WHERE id = $2
      RETURNING *
    `, [cancelNote, transfer.id]);

    await logTransferActivity(client, {
      transferId: transfer.id,
      action: 'TRANSFER_CANCELLED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: transfer.status,
      newValue: 'Cancelled',
      reason: reason || 'N/A',
      details: `Transfer cancelled. Reason: ${reason || 'N/A'}`
    });

    await client.query('COMMIT');

    const payload = updateRes.rows[0];
    if (req.io) {
      req.io.emit('internal_transfer_cancelled', payload);
    }

    res.json(payload);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error cancelling transfer:', err);
    res.status(500).json({ error: 'Failed to cancel transfer' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/items/:itemId/modify-time - Supplying branch updates item need-by time
router.put('/transfers/:id/items/:itemId/modify-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id, itemId } = req.params;
    const { needed_by_time, reason } = req.body;

    if (!needed_by_time || !String(needed_by_time).trim()) {
      return res.status(400).json({ error: 'New Need By Time is required.' });
    }

    await client.query('BEGIN');

    const itRes = await client.query(`SELECT * FROM internal_branch_transfer_items WHERE id = $1 AND transfer_id = $2 FOR UPDATE`, [itemId, id]);
    if (itRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer item not found.' });
    }
    const currentItem = itRes.rows[0];

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];

    const origTime = currentItem.original_needed_by_time || currentItem.needed_by_time || transfer.needed_by_time || 'ASAP';
    const modifierName = req.user.name || req.user.username || 'Supplying Staff';

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP
      WHERE id = $5 AND transfer_id = $6
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, itemId, id]);

    await client.query(`
      UPDATE internal_branch_transfers
      SET time_status = 'Time Updated',
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `, [id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ITEM_TIME_MODIFIED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: origTime,
      newValue: String(needed_by_time).trim(),
      reason: reason || 'Delivery time modified by supplying branch',
      details: `Item "${currentItem.dish_name}" need-by time changed from "${origTime}" to "${String(needed_by_time).trim()}" by ${modifierName}. Approval Required.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_updated', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error modifying item time:', err);
    res.status(500).json({ error: 'Failed to modify item need-by time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/modify-all-times - Supplying branch updates need-by time for all items
router.put('/transfers/:id/modify-all-times', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    const { needed_by_time, reason } = req.body;

    if (!needed_by_time || !String(needed_by_time).trim()) {
      return res.status(400).json({ error: 'New Need By Time is required.' });
    }

    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];
    const modifierName = req.user.name || req.user.username || 'Supplying Staff';
    const origTime = transfer.original_needed_by_time || transfer.needed_by_time || 'ASAP';

    await client.query(`
      UPDATE internal_branch_transfers
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $5
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, id]);

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP
      WHERE transfer_id = $5
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ALL_TIMES_MODIFIED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: origTime,
      newValue: String(needed_by_time).trim(),
      reason: reason || 'All items delivery time modified by supplying branch',
      details: `All items need-by time changed to "${String(needed_by_time).trim()}" by ${modifierName}. Approval Required.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_updated', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error modifying all times:', err);
    res.status(500).json({ error: 'Failed to modify all items need-by time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/items/:itemId/approve-time - Requesting branch approves modified item time
router.put('/transfers/:id/items/:itemId/approve-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id, itemId } = req.params;
    await client.query('BEGIN');

    const itRes = await client.query(`SELECT * FROM internal_branch_transfer_items WHERE id = $1 AND transfer_id = $2 FOR UPDATE`, [itemId, id]);
    if (itRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Item not found.' });
    }
    const item = itRes.rows[0];
    const newTime = item.proposed_needed_by_time || item.needed_by_time;
    const approverName = req.user.name || req.user.username || 'Requesting Branch';

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          time_modified_at = CURRENT_TIMESTAMP
      WHERE id = $1 AND transfer_id = $2
    `, [itemId, id]);

    const pendingTimes = await client.query(`
      SELECT COUNT(*) as count FROM internal_branch_transfer_items
      WHERE transfer_id = $1 AND time_status = 'Time Updated'
    `, [id]);

    if (parseInt(pendingTimes.rows[0].count) === 0) {
      await client.query(`
        UPDATE internal_branch_transfers
        SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
            time_status = 'Approved',
            updated_at = CURRENT_TIMESTAMP
        WHERE id = $1
      `, [id]);
    }

    await logTransferActivity(client, {
      transferId: id,
      action: 'ITEM_TIME_APPROVED',
      fromBranch: req.user.branch,
      toBranch: '',
      user: req.user,
      userRole: req.user.role,
      previousValue: item.original_needed_by_time,
      newValue: newTime,
      reason: 'Modified time approved by requesting branch',
      details: `Item "${item.dish_name}" modified need-by time (${newTime}) approved by ${approverName}.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_approved', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error approving item time:', err);
    res.status(500).json({ error: 'Failed to approve item time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/approve-time - Requesting branch approves all modified times
router.put('/transfers/:id/approve-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];
    const newTime = transfer.proposed_needed_by_time || transfer.needed_by_time;
    const approverName = req.user.name || req.user.username || 'Requesting Branch';

    await client.query(`
      UPDATE internal_branch_transfers
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `, [id]);

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          time_modified_at = CURRENT_TIMESTAMP
      WHERE transfer_id = $1
    `, [id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ALL_TIMES_APPROVED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: transfer.original_needed_by_time,
      newValue: newTime,
      reason: 'Modified delivery time approved by requesting branch',
      details: `All items modified need-by time (${newTime}) approved by ${approverName}.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_approved', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error approving all times:', err);
    res.status(500).json({ error: 'Failed to approve transfer time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/edit-request - Requesting branch modifies items, quantities, or details before dispatch
router.put('/transfers/:id/edit-request', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    const { items, priority, delivery_minutes, needed_by_time, notes, reason, delivery_day } = req.body;

    if (!items || !Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: 'At least one dish or item is required.' });
    }
    if (!hasMinimumReasonWords(reason)) {
      return res.status(400).json({ error: 'A modification reason of at least three words is required.' });
    }

    // Validate items & check for duplicates
    const seenItemIds = new Set();
    const seenNames = new Set();
    for (const [idx, item] of items.entries()) {
      if (!item.dish_name || !item.dish_name.trim()) {
        return res.status(400).json({ error: `Dish name is required for row #${idx + 1}.` });
      }
      const cleanName = item.dish_name.trim().toLowerCase();
      const itemIdStr = item.item_id ? String(item.item_id) : null;
      if ((itemIdStr && seenItemIds.has(itemIdStr)) || seenNames.has(cleanName)) {
        return res.status(400).json({ error: 'This menu item is already added. Duplicate items are not allowed.' });
      }
      if (itemIdStr) seenItemIds.add(itemIdStr);
      seenNames.add(cleanName);

      const qty = Number(item.requested_qty);
      if (!Number.isFinite(qty) || qty <= 0) {
        return res.status(400).json({ error: `Quantity for "${item.dish_name}" must be a positive number.` });
      }
      if (!item.uom) {
        return res.status(400).json({ error: `Unit of Measurement is required for "${item.dish_name}".` });
      }
    }

    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found' });
    }

    const transfer = tRes.rows[0];
    const superUser = isSuperUser(req.user);

    // Only admins/developers may override the normal pre-dispatch edit window.
    if (!superUser && ['Dispatched', 'In-Transit', 'Partially Dispatched', 'Partially Received', 'Received', 'Fully Received', 'Completed', 'Cancelled'].includes(transfer.status)) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: `Cannot modify transfer in '${transfer.status}' status.` });
    }

    const userBranch = req.user.branch;
    if (!superUser && userBranch && userBranch !== 'All' && userBranch !== transfer.from_branch) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Unauthorized. Only the originating requesting branch can modify this request.' });
    }

    // Retrieve previous items for audit log and acceptance checks
    const prevItemsRes = await client.query(`SELECT * FROM internal_branch_transfer_items WHERE transfer_id = $1 ORDER BY id ASC`, [transfer.id]);
    const prevItems = prevItemsRes.rows;

    // RULE: Enforce lock on accepted items
    const acceptedPrevItems = superUser ? [] : prevItems.filter(p => p.item_status === 'Accepted');
    for (const accItem of acceptedPrevItems) {
      const matchInPayload = items.find(it => String(it.id) === String(accItem.id));
      if (!matchInPayload) {
        await client.query('ROLLBACK');
        return res.status(400).json({
          error: `Item "${accItem.dish_name}" has already been accepted by receiving branch "${transfer.to_branch}" and cannot be removed.`
        });
      }
      const submittedQty = parseFloat(matchInPayload.requested_qty);
      const originalQty = parseFloat(accItem.requested_qty);
      if (Math.abs(submittedQty - originalQty) > 0.0001) {
        await client.query('ROLLBACK');
        return res.status(400).json({
          error: `Item "${accItem.dish_name}" has already been accepted by receiving branch "${transfer.to_branch}" and its quantity cannot be changed.`
        });
      }
    }

    // If every item was already accepted/rejected and none are pending, block full edit
    const pendingPrevItems = prevItems.filter(p => p.item_status === 'Pending' || !p.item_status);
    if (!superUser && prevItems.length > 0 && pendingPrevItems.length === 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({
        error: 'All items in this transfer request have already been accepted or processed and cannot be modified.'
      });
    }

    // Delete unaccepted items that were removed in the updated payload
    const payloadItemIds = new Set(items.filter(it => it.id).map(it => String(it.id)));
    for (const prev of prevItems) {
      if (superUser || prev.item_status !== 'Accepted') {
        if (!payloadItemIds.has(String(prev.id))) {
          await client.query(`DELETE FROM internal_branch_transfer_items WHERE id = $1 AND transfer_id = $2`, [prev.id, transfer.id]);
        }
      }
    }

    // Insert or update items preserving accepted rows
    const insertedItems = [];
    for (const item of items) {
      const itemSku = (item.sku && String(item.sku).trim()) || (item.short_code && String(item.short_code).trim()) || (item.item_id ? `SKU-${item.item_id}` : null);
      const itemBarcode = (item.barcode && String(item.barcode).trim()) || null;
      const reqQty = Number(item.requested_qty);

      const existing = prevItems.find(p => String(p.id) === String(item.id));
      if (existing) {
        if (superUser) {
          const acceptedStage = ['Accepted', 'Partially Accepted', 'Ready to Process', 'Partially Ready', 'Ready for Dispatch', 'Dispatched', 'In-Transit', 'Partially Dispatched', 'Partially Received', 'Received', 'Fully Received', 'Completed'].includes(transfer.status);
          const dispatchedStage = ['Dispatched', 'In-Transit', 'Partially Dispatched', 'Partially Received', 'Received', 'Fully Received', 'Completed'].includes(transfer.status);
          const receivedStage = ['Partially Received', 'Received', 'Fully Received', 'Completed'].includes(transfer.status);
          const acceptedQty = acceptedStage ? Number(item.accepted_qty ?? existing.accepted_qty ?? existing.confirmed_qty ?? reqQty) : existing.accepted_qty;
          const dispatchQty = dispatchedStage ? Number(item.dispatch_qty ?? existing.dispatched_qty ?? existing.sent_qty ?? 0) : null;
          const receivedQty = receivedStage ? Number(item.received_qty ?? existing.received_qty ?? 0) : null;

          if ((acceptedStage && (!Number.isFinite(acceptedQty) || acceptedQty < 0)) ||
              (dispatchedStage && (!Number.isFinite(dispatchQty) || dispatchQty < 0)) ||
              (receivedStage && (!Number.isFinite(receivedQty) || receivedQty < 0))) {
            await client.query('ROLLBACK');
            return res.status(400).json({ error: `Quantities for "${item.dish_name}" must be valid non-negative numbers.` });
          }

          let nextItemStatus = existing.item_status || 'Pending';
          if (existing.item_status !== 'Rejected') {
            if (receivedStage) {
              nextItemStatus = dispatchQty > 0 && receivedQty >= dispatchQty ? 'Fully Received' : (receivedQty > 0 ? 'Partially Received' : 'Pending Receive');
            } else if (dispatchedStage) {
              const acceptedBenchmark = acceptedQty ?? reqQty;
              nextItemStatus = dispatchQty > 0 ? (dispatchQty >= acceptedBenchmark ? 'Dispatched' : 'Partially Dispatched') : 'Ready to Process';
            } else if (acceptedStage && acceptedQty !== null && acceptedQty !== undefined) {
              nextItemStatus = existing.item_status === 'Ready to Process' ? 'Ready to Process' : 'Accepted';
            }
          }

          const updateItemRes = await client.query(`
            UPDATE internal_branch_transfer_items
            SET item_id = $1,
                dish_name = $2,
                uom = $3,
                requested_qty = $4::numeric,
                confirmed_qty = COALESCE($13::numeric, $4::numeric),
                accepted_qty = $13::numeric,
                sent_qty = COALESCE($14::numeric, sent_qty),
                dispatched_qty = COALESCE($14::numeric, dispatched_qty),
                received_qty = COALESCE($15::numeric, received_qty),
                pending_dispatch_qty = CASE WHEN $14 IS NULL THEN pending_dispatch_qty ELSE GREATEST(COALESCE($13::numeric, $4::numeric) - $14::numeric, 0::numeric) END,
                pending_receive_qty = CASE WHEN $14 IS NULL THEN pending_receive_qty ELSE GREATEST($14::numeric - COALESCE($15::numeric, received_qty, 0::numeric), 0::numeric) END,
                variance_qty = CASE WHEN $14 IS NULL THEN variance_qty WHEN $15 IS NULL THEN 0::numeric ELSE $15::numeric - $14::numeric END,
                item_status = $16,
                remarks = $5,
                image_url = $6,
                price = $7,
                sku = $8,
                barcode = $9,
                needed_by_time = $10,
                needed_by_date = $11,
                priority = $12
            WHERE id = $17 AND transfer_id = $18
            RETURNING *
          `, [
            item.item_id || null,
            item.dish_name.trim(),
            item.uom.trim(),
            reqQty,
            item.remarks ? item.remarks.trim() : null,
            item.image_url || null,
            item.price ? parseFloat(item.price) : null,
            itemSku,
            itemBarcode,
            item.needed_by_time || null,
            item.needed_by_date || null,
            item.priority || 'Normal',
            acceptedStage ? acceptedQty : null,
            dispatchedStage ? dispatchQty : null,
            receivedStage ? receivedQty : null,
            nextItemStatus,
            existing.id,
            transfer.id
          ]);
          insertedItems.push(updateItemRes.rows[0]);
        } else if (existing.item_status === 'Accepted') {
          // Keep accepted items completely intact
          insertedItems.push(existing);
        } else {
          // Update unaccepted item
          const updateItemRes = await client.query(`
            UPDATE internal_branch_transfer_items
            SET item_id = $1,
                dish_name = $2,
                uom = $3,
                requested_qty = $4,
                confirmed_qty = $4,
                remarks = $5,
                image_url = $6,
                price = $7,
                sku = $8,
                barcode = $9,
                needed_by_time = $10,
                needed_by_date = $11,
                priority = $12
            WHERE id = $13 AND transfer_id = $14
            RETURNING *
          `, [
            item.item_id || null,
            item.dish_name.trim(),
            item.uom.trim(),
            reqQty,
            item.remarks ? item.remarks.trim() : null,
            item.image_url || null,
            item.price ? parseFloat(item.price) : null,
            itemSku,
            itemBarcode,
            item.needed_by_time || null,
            item.needed_by_date || null,
            item.priority || 'Normal',
            existing.id,
            transfer.id
          ]);
          insertedItems.push(updateItemRes.rows[0]);
        }
      } else {
        // Insert newly added dish row
        const itemRes = await client.query(`
          INSERT INTO internal_branch_transfer_items (
            transfer_id, item_id, dish_name, uom, requested_qty, confirmed_qty, remarks, image_url, price, sku, barcode,
            needed_by_time, needed_by_date, priority, item_status
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, 'Pending')
          RETURNING *
        `, [
          transfer.id,
          item.item_id || null,
          item.dish_name.trim(),
          item.uom.trim(),
          reqQty,
          reqQty,
          item.remarks ? item.remarks.trim() : null,
          item.image_url || null,
          item.price ? parseFloat(item.price) : null,
          itemSku,
          itemBarcode,
          item.needed_by_time || null,
          item.needed_by_date || null,
          item.priority || 'Normal'
        ]);
        insertedItems.push(itemRes.rows[0]);
      }
    }

    // Update transfer metadata
    const finalPriority = priority || transfer.priority || 'Normal';
    const finalDeliveryDay = (delivery_day && String(delivery_day).trim()) ? String(delivery_day).trim() : (transfer.delivery_day || 'Today');
    const finalDeliveryMins = delivery_minutes !== undefined ? (parseInt(delivery_minutes, 10) || 30) : transfer.delivery_minutes;
    const finalNeededBy = needed_by_time || (delivery_minutes ? `${finalDeliveryMins} mins` : transfer.needed_by_time);
    const finalNotes = notes !== undefined ? notes : transfer.notes;

    const updateTransferRes = await client.query(`
      UPDATE internal_branch_transfers
      SET priority = $1,
          delivery_minutes = $2,
          needed_by_time = $3,
          notes = $4,
          delivery_day = $5,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $6
      RETURNING *
    `, [finalPriority, finalDeliveryMins, finalNeededBy, finalNotes, finalDeliveryDay, transfer.id]);

    if (superUser) {
      await recalculateTransferStatus(client, transfer.id);
    }
    const updatedTransferRes = await client.query('SELECT * FROM internal_branch_transfers WHERE id = $1', [transfer.id]);
    const updatedTransfer = updatedTransferRes.rows[0] || updateTransferRes.rows[0];

    // Audit log
    const prevSummary = prevItems.map(p => `${p.dish_name} (${p.requested_qty} ${p.uom})`).join(', ');
    const newSummary = insertedItems.map(n => `${n.dish_name} (${n.requested_qty} ${n.uom})`).join(', ');

    await logTransferActivity(client, {
      transferId: transfer.id,
      action: 'REQUEST_MODIFIED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: prevSummary,
      newValue: newSummary,
      reason: reason || 'Items / quantities adjusted by requesting branch',
      details: `Request items updated. Prev: [${prevSummary}] ➔ New: [${newSummary}]. Reason: ${reason || 'N/A'}`,
      metadata: { previousItems: prevItems, updatedItems: insertedItems }
    });

    // Notify supplying branch
    await createBranchNotification(client, {
      targetBranch: transfer.to_branch,
      message: `✏️ Transfer Request #${transfer.transfer_id} items were updated by ${transfer.from_branch}. Reason: ${reason || 'Quantity adjustment'}.`,
      type: 'INTERNAL_TRANSFER_REQUEST_MODIFIED'
    });

    await client.query('COMMIT');

    const responsePayload = {
      ...updatedTransfer,
      items: insertedItems
    };

    if (req.io) {
      req.io.emit('internal_transfer_updated', responsePayload);
      req.io.emit('internal_transfer_request_modified', responsePayload);
    }

    res.json(responsePayload);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error modifying transfer request:', err);
    res.status(500).json({ error: err.message || 'Failed to modify transfer request' });
  } finally {
    client.release();
  }
});


// PUT /api/internal-branch/transfers/:id/items/:itemId/modify-time - Supplying branch updates item need-by time
router.put('/transfers/:id/items/:itemId/modify-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id, itemId } = req.params;
    const { needed_by_time, reason } = req.body;

    if (!needed_by_time || !String(needed_by_time).trim()) {
      return res.status(400).json({ error: 'New Need By Time is required.' });
    }

    await client.query('BEGIN');

    const itRes = await client.query(`SELECT * FROM internal_branch_transfer_items WHERE id = $1 AND transfer_id = $2 FOR UPDATE`, [itemId, id]);
    if (itRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer item not found.' });
    }
    const currentItem = itRes.rows[0];

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];

    const origTime = currentItem.original_needed_by_time || currentItem.needed_by_time || transfer.needed_by_time || 'ASAP';
    const modifierName = req.user.name || req.user.username || 'Supplying Staff';

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP
      WHERE id = $5 AND transfer_id = $6
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, itemId, id]);

    await client.query(`
      UPDATE internal_branch_transfers
      SET time_status = 'Time Updated',
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `, [id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ITEM_TIME_MODIFIED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: origTime,
      newValue: String(needed_by_time).trim(),
      reason: reason || 'Delivery time modified by supplying branch',
      details: `Item "${currentItem.dish_name}" need-by time changed from "${origTime}" to "${String(needed_by_time).trim()}" by ${modifierName}. Approval Required.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_updated', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error modifying item time:', err);
    res.status(500).json({ error: 'Failed to modify item need-by time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/modify-all-times - Supplying branch updates need-by time for all items
router.put('/transfers/:id/modify-all-times', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    const { needed_by_time, reason } = req.body;

    if (!needed_by_time || !String(needed_by_time).trim()) {
      return res.status(400).json({ error: 'New Need By Time is required.' });
    }

    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];
    const modifierName = req.user.name || req.user.username || 'Supplying Staff';
    const origTime = transfer.original_needed_by_time || transfer.needed_by_time || 'ASAP';

    await client.query(`
      UPDATE internal_branch_transfers
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $5
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, id]);

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP
      WHERE transfer_id = $5
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ALL_TIMES_MODIFIED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: origTime,
      newValue: String(needed_by_time).trim(),
      reason: reason || 'All items delivery time modified by supplying branch',
      details: `All items need-by time changed to "${String(needed_by_time).trim()}" by ${modifierName}. Approval Required.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_updated', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error modifying all times:', err);
    res.status(500).json({ error: 'Failed to modify all items need-by time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/items/:itemId/approve-time - Requesting branch approves modified item time
router.put('/transfers/:id/items/:itemId/approve-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id, itemId } = req.params;
    await client.query('BEGIN');

    const itRes = await client.query(`SELECT * FROM internal_branch_transfer_items WHERE id = $1 AND transfer_id = $2 FOR UPDATE`, [itemId, id]);
    if (itRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Item not found.' });
    }
    const item = itRes.rows[0];
    const newTime = item.proposed_needed_by_time || item.needed_by_time;
    const approverName = req.user.name || req.user.username || 'Requesting Branch';

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          time_modified_at = CURRENT_TIMESTAMP
      WHERE id = $1 AND transfer_id = $2
    `, [itemId, id]);

    const pendingTimes = await client.query(`
      SELECT COUNT(*) as count FROM internal_branch_transfer_items
      WHERE transfer_id = $1 AND time_status = 'Time Updated'
    `, [id]);

    if (parseInt(pendingTimes.rows[0].count) === 0) {
      await client.query(`
        UPDATE internal_branch_transfers
        SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
            time_status = 'Approved',
            updated_at = CURRENT_TIMESTAMP
        WHERE id = $1
      `, [id]);
    }

    await logTransferActivity(client, {
      transferId: id,
      action: 'ITEM_TIME_APPROVED',
      fromBranch: req.user.branch,
      toBranch: '',
      user: req.user,
      userRole: req.user.role,
      previousValue: item.original_needed_by_time,
      newValue: newTime,
      reason: 'Modified time approved by requesting branch',
      details: `Item "${item.dish_name}" modified need-by time (${newTime}) approved by ${approverName}.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_approved', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error approving item time:', err);
    res.status(500).json({ error: 'Failed to approve item time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/approve-time - Requesting branch approves all modified times
router.put('/transfers/:id/approve-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];
    const newTime = transfer.proposed_needed_by_time || transfer.needed_by_time;
    const approverName = req.user.name || req.user.username || 'Requesting Branch';

    await client.query(`
      UPDATE internal_branch_transfers
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `, [id]);

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          time_modified_at = CURRENT_TIMESTAMP
      WHERE transfer_id = $1
    `, [id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ALL_TIMES_APPROVED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: transfer.original_needed_by_time,
      newValue: newTime,
      reason: 'Modified delivery time approved by requesting branch',
      details: `All items modified need-by time (${newTime}) approved by ${approverName}.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_approved', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error approving all times:', err);
    res.status(500).json({ error: 'Failed to approve transfer time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/items/:itemId/modify-time - Supplying branch updates item need-by time
router.put('/transfers/:id/items/:itemId/modify-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id, itemId } = req.params;
    const { needed_by_time, reason } = req.body;

    if (!needed_by_time || !String(needed_by_time).trim()) {
      return res.status(400).json({ error: 'New Need By Time is required.' });
    }

    await client.query('BEGIN');

    const itRes = await client.query(`SELECT * FROM internal_branch_transfer_items WHERE id = $1 AND transfer_id = $2 FOR UPDATE`, [itemId, id]);
    if (itRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer item not found.' });
    }
    const currentItem = itRes.rows[0];

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];

    const origTime = currentItem.original_needed_by_time || currentItem.needed_by_time || transfer.needed_by_time || 'ASAP';
    const modifierName = req.user.name || req.user.username || 'Supplying Staff';

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP
      WHERE id = $5 AND transfer_id = $6
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, itemId, id]);

    await client.query(`
      UPDATE internal_branch_transfers
      SET time_status = 'Time Updated',
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `, [id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ITEM_TIME_MODIFIED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: origTime,
      newValue: String(needed_by_time).trim(),
      reason: reason || 'Delivery time modified by supplying branch',
      details: `Item "${currentItem.dish_name}" need-by time changed from "${origTime}" to "${String(needed_by_time).trim()}" by ${modifierName}. Approval Required.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_updated', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error modifying item time:', err);
    res.status(500).json({ error: 'Failed to modify item need-by time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/modify-all-times - Supplying branch updates need-by time for all items
router.put('/transfers/:id/modify-all-times', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    const { needed_by_time, reason } = req.body;

    if (!needed_by_time || !String(needed_by_time).trim()) {
      return res.status(400).json({ error: 'New Need By Time is required.' });
    }

    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];
    const modifierName = req.user.name || req.user.username || 'Supplying Staff';
    const origTime = transfer.original_needed_by_time || transfer.needed_by_time || 'ASAP';

    await client.query(`
      UPDATE internal_branch_transfers
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $5
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, id]);

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET original_needed_by_time = COALESCE(original_needed_by_time, needed_by_time, $1),
          proposed_needed_by_time = $2,
          time_status = 'Time Updated',
          time_modification_reason = $3,
          time_modified_by = $4,
          time_modified_at = CURRENT_TIMESTAMP
      WHERE transfer_id = $5
    `, [origTime, String(needed_by_time).trim(), reason || null, modifierName, id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ALL_TIMES_MODIFIED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: origTime,
      newValue: String(needed_by_time).trim(),
      reason: reason || 'All items delivery time modified by supplying branch',
      details: `All items need-by time changed to "${String(needed_by_time).trim()}" by ${modifierName}. Approval Required.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_updated', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error modifying all times:', err);
    res.status(500).json({ error: 'Failed to modify all items need-by time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/items/:itemId/approve-time - Requesting branch approves modified item time
router.put('/transfers/:id/items/:itemId/approve-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id, itemId } = req.params;
    await client.query('BEGIN');

    const itRes = await client.query(`SELECT * FROM internal_branch_transfer_items WHERE id = $1 AND transfer_id = $2 FOR UPDATE`, [itemId, id]);
    if (itRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Item not found.' });
    }
    const item = itRes.rows[0];
    const newTime = item.proposed_needed_by_time || item.needed_by_time;
    const approverName = req.user.name || req.user.username || 'Requesting Branch';

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          time_modified_at = CURRENT_TIMESTAMP
      WHERE id = $1 AND transfer_id = $2
    `, [itemId, id]);

    const pendingTimes = await client.query(`
      SELECT COUNT(*) as count FROM internal_branch_transfer_items
      WHERE transfer_id = $1 AND time_status = 'Time Updated'
    `, [id]);

    if (parseInt(pendingTimes.rows[0].count) === 0) {
      await client.query(`
        UPDATE internal_branch_transfers
        SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
            time_status = 'Approved',
            updated_at = CURRENT_TIMESTAMP
        WHERE id = $1
      `, [id]);
    }

    await logTransferActivity(client, {
      transferId: id,
      action: 'ITEM_TIME_APPROVED',
      fromBranch: req.user.branch,
      toBranch: '',
      user: req.user,
      userRole: req.user.role,
      previousValue: item.original_needed_by_time,
      newValue: newTime,
      reason: 'Modified time approved by requesting branch',
      details: `Item "${item.dish_name}" modified need-by time (${newTime}) approved by ${approverName}.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_approved', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error approving item time:', err);
    res.status(500).json({ error: 'Failed to approve item time.' });
  } finally {
    client.release();
  }
});

// PUT /api/internal-branch/transfers/:id/approve-time - Requesting branch approves all modified times
router.put('/transfers/:id/approve-time', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    await client.query('BEGIN');

    const tRes = await client.query(`SELECT * FROM internal_branch_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (tRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transfer not found.' });
    }
    const transfer = tRes.rows[0];
    const newTime = transfer.proposed_needed_by_time || transfer.needed_by_time;
    const approverName = req.user.name || req.user.username || 'Requesting Branch';

    await client.query(`
      UPDATE internal_branch_transfers
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `, [id]);

    await client.query(`
      UPDATE internal_branch_transfer_items
      SET needed_by_time = COALESCE(proposed_needed_by_time, needed_by_time),
          time_status = 'Approved',
          time_modified_at = CURRENT_TIMESTAMP
      WHERE transfer_id = $1
    `, [id]);

    await logTransferActivity(client, {
      transferId: id,
      action: 'ALL_TIMES_APPROVED',
      fromBranch: transfer.from_branch,
      toBranch: transfer.to_branch,
      user: req.user,
      userRole: req.user.role,
      previousValue: transfer.original_needed_by_time,
      newValue: newTime,
      reason: 'Modified delivery time approved by requesting branch',
      details: `All items modified need-by time (${newTime}) approved by ${approverName}.`
    });

    await client.query('COMMIT');

    const updated = await fetchFullTransfer(id);
    if (req.io && updated) {
      req.io.emit('internal_transfer_time_approved', updated);
      req.io.emit('internal_transfer_updated', updated);
    }
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error approving all times:', err);
    res.status(500).json({ error: 'Failed to approve transfer time.' });
  } finally {
    client.release();
  }
});

// GET /api/internal-branch/stats - Summary counts for badges and overview
router.get('/stats', authenticateToken, async (req, res) => {
  try {
    const superUser = isSuperUser(req.user);
    const userBranch = req.user.branch;
    const effectiveBranch = superUser
      ? ((req.query.branch && req.query.branch !== 'All') ? req.query.branch : null)
      : (userBranch && userBranch !== 'All' ? userBranch : 'Branch 1');
    const targetBranch = effectiveBranch;

    let branchClause = '';
    const params = [];

    if (targetBranch) {
      params.push(targetBranch);
      params.push(targetBranch);
      branchClause = ` AND (LOWER(TRIM(from_branch)) = LOWER(TRIM($1)) OR LOWER(TRIM(to_branch)) = LOWER(TRIM($2)))`;
    }

    const countsRes = await pool.query(`
      SELECT 
        COUNT(*) FILTER (WHERE status = 'Pending') as pending_count,
        COUNT(*) FILTER (WHERE status = 'In Progress') as in_progress_count,
        COUNT(*) FILTER (WHERE status = 'Ready for Dispatch') as ready_count,
        COUNT(*) FILTER (WHERE status IN ('Dispatched', 'In-Transit')) as dispatched_count,
        COUNT(*) FILTER (WHERE status = 'Partially Received') as partially_received_count,
        COUNT(*) FILTER (WHERE status = 'Fully Received') as fully_received_count,
        COUNT(*) FILTER (WHERE status = 'Completed') as completed_count,
        COUNT(*) FILTER (WHERE status = 'Cancelled') as cancelled_count
      FROM internal_branch_transfers
      WHERE 1=1 ${branchClause}
    `, params);

    // Incoming active count for badge (Active incoming requests until receiving is fully completed)
    let incomingPendingCount = 0;
    if (targetBranch) {
      const incRes = await pool.query(`
        SELECT COUNT(*) as count FROM internal_branch_transfers
        WHERE LOWER(TRIM(to_branch)) = LOWER(TRIM($1)) AND LOWER(TRIM(from_branch)) != LOWER(TRIM($1)) AND status NOT IN ('Received', 'Fully Received', 'Completed', 'Complete', 'Cancelled')
      `, [targetBranch]);
      incomingPendingCount = parseInt(incRes.rows[0]?.count || 0, 10);
    } else {
      const incRes = await pool.query(`
        SELECT COUNT(*) as count FROM internal_branch_transfers
        WHERE LOWER(TRIM(from_branch)) != LOWER(TRIM(to_branch)) AND status NOT IN ('Received', 'Fully Received', 'Completed', 'Complete', 'Cancelled')
      `);
      incomingPendingCount = parseInt(incRes.rows[0]?.count || 0, 10);
    }

    // Pending receivals count for badge (Dispatched where from_branch = targetBranch and to_branch != targetBranch)
    let pendingReceivalsCount = 0;
    if (targetBranch) {
      const recRes = await pool.query(`
        SELECT COUNT(*) as count FROM internal_branch_transfers
        WHERE LOWER(TRIM(from_branch)) = LOWER(TRIM($1)) AND LOWER(TRIM(to_branch)) != LOWER(TRIM($1)) AND status IN ('Dispatched', 'In-Transit', 'Partially Received', 'Partially Dispatched')
      `, [targetBranch]);
      pendingReceivalsCount = parseInt(recRes.rows[0]?.count || 0, 10);
    } else {
      const recRes = await pool.query(`
        SELECT COUNT(*) as count FROM internal_branch_transfers
        WHERE status IN ('Dispatched', 'In-Transit', 'Partially Received', 'Partially Dispatched')
      `);
      pendingReceivalsCount = parseInt(recRes.rows[0]?.count || 0, 10);
    }

    // Sent active count for badge (Orders sent by active branch that are active until completed)
    let sentActiveCount = 0;
    if (targetBranch) {
      const sentRes = await pool.query(`
        SELECT COUNT(*) as count FROM internal_branch_transfers
        WHERE LOWER(TRIM(from_branch)) = LOWER(TRIM($1)) AND status NOT IN ('Completed', 'Complete', 'Received', 'Fully Received', 'Cancelled')
      `, [targetBranch]);
      sentActiveCount = parseInt(sentRes.rows[0]?.count || 0, 10);
    } else {
      const sentRes = await pool.query(`
        SELECT COUNT(*) as count FROM internal_branch_transfers
        WHERE status NOT IN ('Completed', 'Complete', 'Received', 'Fully Received', 'Cancelled')
      `);
      sentActiveCount = parseInt(sentRes.rows[0]?.count || 0, 10);
    }

    res.json({
      ...countsRes.rows[0],
      incoming_pending_count: incomingPendingCount,
      pending_receivals_count: pendingReceivalsCount,
      sent_active_count: sentActiveCount
    });
  } catch (err) {
    console.error('Error fetching transfer stats:', err);
    res.json({
      pending_count: 0,
      in_progress_count: 0,
      ready_count: 0,
      dispatched_count: 0,
      partially_received_count: 0,
      fully_received_count: 0,
      completed_count: 0,
      cancelled_count: 0,
      incoming_pending_count: 0,
      pending_receivals_count: 0
    });
  }
});

module.exports = router;
