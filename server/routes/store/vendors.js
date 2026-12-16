const express = require('express');
const router = express.Router();
const pool = require('../../db');
const { authenticateToken, isAdmin } = require('../../middleware/auth');
const { requireStoreRoles, parseBranchList, branchListCondition, getUserAllowedBranches } = require('../../middleware/storeAuth');
const { PRIMARY_STORES_SQL } = require('./stockLedger');
const { pageOf, queryPage } = require('./paging');

// A supplier is used only in the branches it is assigned to (default: all three).
async function vendorVisibleToUser(vendorId, user) {
  const allowed = getUserAllowedBranches(user);
  if (allowed === null) return true;
  const r = await pool.query('SELECT 1 FROM store_vendors WHERE id = $1 AND branches ?| $2::text[]', [vendorId, allowed]);
  return r.rows.length > 0;
}

// -------------------------------------------------------------
// GET /api/store/vendors (List all vendors)
// -------------------------------------------------------------
router.get('/', authenticateToken, async (req, res) => {
  try {
    const { status, search, branch } = req.query;
    const select = `
      SELECT 
        v.*,
        (SELECT COUNT(*) FROM store_purchases WHERE vendor_id = v.id) as total_purchases_count,
        (SELECT COALESCE(SUM(total_amount), 0) FROM store_purchases WHERE vendor_id = v.id) as total_purchases_value`;
    const from = 'FROM store_vendors v';
    let query = 'WHERE 1=1';
    const params = [];
    // Only suppliers assigned to the user's branches (and to ?branch= when given)
    query += branchListCondition('v.branches', req.user, branch, params);

    if (status && status !== 'All') {
      params.push(status);
      query += ` AND v.status = $${params.length}`;
    }

    if (search && search.trim()) {
      params.push(`%${search.trim().toLowerCase()}%`);
      query += ` AND (LOWER(v.name) LIKE $${params.length} OR LOWER(COALESCE(v.contact_person, '')) LIKE $${params.length} OR LOWER(COALESCE(v.phone, '')) LIKE $${params.length})`;
    }

    const order = 'ORDER BY v.name ASC, v.id ASC';
    const paging = pageOf(req.query);
    if (paging) return res.json(await queryPage(pool, { select, from, where: query, order, params, paging }));
    const result = await pool.query(`${select} ${from} ${query} ${order}`, params);
    res.json(result.rows);
  } catch (err) {
    console.error('Error fetching vendors:', err);
    res.status(500).json({ error: 'Failed to fetch vendors' });
  }
});

// -------------------------------------------------------------
// GET /api/store/vendors/:id/items (All active menu items supplied by vendor)
// -------------------------------------------------------------
router.get('/:id/items', authenticateToken, async (req, res) => {
  const { id } = req.params;
  const { branch } = req.query;
  const vendorId = parseInt(id, 10);
  if (isNaN(vendorId)) {
    return res.status(400).json({ error: 'Valid vendor ID is required' });
  }
  try {
    if (!(await vendorVisibleToUser(vendorId, req.user))) {
      return res.status(403).json({ error: 'This supplier is not assigned to your branch.' });
    }
    const hasBranch = branch && branch !== 'All' && branch !== 'undefined';
    const params = hasBranch ? [vendorId, branch] : [vendorId];
    // Available Qty = stock of the branch's own store (the one Stock Entry and Purchases
    // post to). Other store locations labelled with the same branch are not added in.
    const invJoin = hasBranch
      ? `LEFT JOIN (${PRIMARY_STORES_SQL}) ps ON ps.branch = $2
         LEFT JOIN store_inventory inv ON (inv.item_id = si.id AND inv.store_id = ps.id)`
      : `LEFT JOIN store_inventory inv ON (inv.item_id = si.id AND inv.store_id IN (SELECT id FROM (${PRIMARY_STORES_SQL}) ps0))`;

    const result = await pool.query(`
      SELECT
        si.id AS item_id,
        si.item_code,
        si.name AS item_name,
        si.arabic_name,
        si.primary_unit,
        si.secondary_unit, si.unit_conversion_ratio, si.convert_purchases, si.pack_unit, si.pack_size,
        si.category_id,
        si.last_purchase_price,
        sc.name AS category_name,
        COALESCE(MAX(vi.last_quoted_price), si.last_purchase_price, 0) AS unit_price,
        COALESCE(SUM(inv.current_stock), 0) AS available_quantity
      FROM store_items si
      LEFT JOIN store_vendor_items vi ON (vi.item_id = si.id AND vi.vendor_id = $1)
      LEFT JOIN store_categories sc ON si.category_id = sc.id
      ${invJoin}
      WHERE si.status = 'Active'
        AND (si.default_vendor_id = $1 OR vi.vendor_id = $1)
        ${hasBranch ? 'AND si.branches ? $2' : ''}
      GROUP BY si.id, si.item_code, si.name, si.arabic_name, si.primary_unit, si.category_id, si.last_purchase_price, sc.name, sc.sort_order
      ORDER BY sc.sort_order ASC NULLS LAST, si.name ASC
    `, params);
    res.json(result.rows);
  } catch (err) {
    console.error('Error fetching vendor items:', err);
    res.status(500).json({ error: 'Failed to fetch vendor items' });
  }
});

// -------------------------------------------------------------
// GET /api/store/vendors/:id (Vendor profile + supplied items)
// -------------------------------------------------------------
router.get('/:id', authenticateToken, async (req, res) => {
  const { id } = req.params;
  try {
    if (!(await vendorVisibleToUser(id, req.user))) {
      return res.status(403).json({ error: 'This supplier is not assigned to your branch.' });
    }
    const vRes = await pool.query('SELECT * FROM store_vendors WHERE id = $1', [id]);
    if (vRes.rows.length === 0) {
      return res.status(404).json({ error: 'Vendor not found' });
    }

    const itemsRes = await pool.query(`
      SELECT 
        vi.*,
        si.name as item_name,
        si.item_code,
        si.primary_unit,
        sc.name as category_name
      FROM store_vendor_items vi
      JOIN store_items si ON vi.item_id = si.id
      LEFT JOIN store_categories sc ON si.category_id = sc.id
      WHERE vi.vendor_id = $1
      ORDER BY si.name ASC
    `, [id]);

    res.json({
      vendor: vRes.rows[0],
      items: itemsRes.rows
    });
  } catch (err) {
    console.error('Error fetching vendor profile:', err);
    res.status(500).json({ error: 'Failed to fetch vendor profile' });
  }
});

// -------------------------------------------------------------
// POST /api/store/vendors (Create Vendor)
// -------------------------------------------------------------
router.post('/', authenticateToken, requireStoreRoles(['admin', 'developer']), async (req, res) => {
  const {
    name, contact_person, phone, whatsapp, email,
    address, tax_number, payment_terms, notes, item_ids
  } = req.body;

  if (!name || !name.trim()) {
    return res.status(400).json({ error: 'Vendor name is required' });
  }
  const branchList = parseBranchList(req.body.branches);
  if (branchList.error) return res.status(400).json({ error: branchList.error });

  try {
    const result = await pool.query(`
      INSERT INTO store_vendors (
        name, contact_person, phone, whatsapp, email,
        address, tax_number, payment_terms, notes, status, branches
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'Active', $10::jsonb)
      RETURNING *
    `, [
      name.trim(), contact_person?.trim() || null, phone?.trim() || null,
      whatsapp?.trim() || null, email?.trim() || null, address?.trim() || null,
      tax_number?.trim() || null, payment_terms || 'Cash', notes || null,
      JSON.stringify(branchList.branches)
    ]);

    const createdVendor = result.rows[0];
    if (Array.isArray(item_ids) && item_ids.length > 0) {
      for (const rawItemId of item_ids) {
        const itemId = parseInt(rawItemId, 10);
        if (!isNaN(itemId)) {
          await pool.query(
            `INSERT INTO store_vendor_items (vendor_id, item_id) VALUES ($1, $2) ON CONFLICT (vendor_id, item_id) DO NOTHING`,
            [createdVendor.id, itemId]
          );
        }
      }
    }

    res.status(201).json(createdVendor);
  } catch (err) {
    console.error('Error creating vendor:', err);
    res.status(500).json({ error: 'Failed to create vendor' });
  }
});

// -------------------------------------------------------------
// PUT /api/store/vendors/:id (Update Vendor)
// -------------------------------------------------------------
router.put('/:id', authenticateToken, requireStoreRoles(['admin', 'developer']), async (req, res) => {
  const { id } = req.params;
  const {
    name, contact_person, phone, whatsapp, email,
    address, tax_number, payment_terms, notes, status, item_ids
  } = req.body;
  // Branches change only when sent (older clients leave them as they are)
  let branchJson = null;
  if (req.body.branches !== undefined) {
    const branchList = parseBranchList(req.body.branches);
    if (branchList.error) return res.status(400).json({ error: branchList.error });
    branchJson = JSON.stringify(branchList.branches);
  }

  try {
    const result = await pool.query(`
      UPDATE store_vendors
      SET name = COALESCE($1, name),
          contact_person = COALESCE($2, contact_person),
          phone = COALESCE($3, phone),
          whatsapp = COALESCE($4, whatsapp),
          email = COALESCE($5, email),
          address = COALESCE($6, address),
          tax_number = COALESCE($7, tax_number),
          payment_terms = COALESCE($8, payment_terms),
          notes = COALESCE($9, notes),
          status = COALESCE($10, status),
          branches = COALESCE($12::jsonb, branches),
          updated_at = NOW()
      WHERE id = $11 RETURNING *
    `, [
      name, contact_person, phone, whatsapp, email,
      address, tax_number, payment_terms, notes, status, id, branchJson
    ]);

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Vendor not found' });
    }

    if (Array.isArray(item_ids)) {
      const cleanItemIds = item_ids.map(x => parseInt(x, 10)).filter(x => !isNaN(x));
      await pool.query('DELETE FROM store_vendor_items WHERE vendor_id = $1', [id]);
      for (const itemId of cleanItemIds) {
        await pool.query(
          `INSERT INTO store_vendor_items (vendor_id, item_id) VALUES ($1, $2) ON CONFLICT (vendor_id, item_id) DO NOTHING`,
          [id, itemId]
        );
      }
    }

    res.json(result.rows[0]);
  } catch (err) {
    console.error('Error updating vendor:', err);
    res.status(500).json({ error: 'Failed to update vendor' });
  }
});

// -------------------------------------------------------------
// DELETE /api/store/vendors/:id (Delete or Archive Vendor)
// -------------------------------------------------------------
router.delete('/:id', authenticateToken, requireStoreRoles(['admin', 'developer']), async (req, res) => {
  const { id } = req.params;
  try {
    const purCheck = await pool.query('SELECT COUNT(*) FROM store_purchases WHERE vendor_id = $1', [id]);
    if (parseInt(purCheck.rows[0].count, 10) > 0) {
      const archived = await pool.query(
        `UPDATE store_vendors SET status = 'Inactive', updated_at = NOW() WHERE id = $1 RETURNING *`,
        [id]
      );
      if (archived.rows.length === 0) return res.status(404).json({ error: 'Vendor not found' });
      return res.json({ message: 'Vendor has purchase history and was marked Inactive.', archived: true });
    }
    const delRes = await pool.query('DELETE FROM store_vendors WHERE id = $1 RETURNING id', [id]);
    if (delRes.rows.length === 0) return res.status(404).json({ error: 'Vendor not found' });
    res.json({ message: 'Vendor deleted successfully', archived: false });
  } catch (err) {
    console.error('Error deleting vendor:', err);
    res.status(500).json({ error: 'Failed to delete vendor' });
  }
});

// -------------------------------------------------------------
// GET /api/store/vendors/:id/ledger (or :id/statement)
// -------------------------------------------------------------
const getVendorLedgerHandler = async (req, res) => {
  const { id } = req.params;
  try {
    const vRes = await pool.query('SELECT name, current_balance, payment_terms FROM store_vendors WHERE id = $1', [id]);
    if (vRes.rows.length === 0) {
      return res.status(404).json({ error: 'Vendor not found' });
    }

    const txRes = await pool.query(`
      SELECT vt.*, p.purchase_number, p.invoice_number
      FROM store_vendor_transactions vt
      LEFT JOIN store_purchases p ON vt.purchase_id = p.id
      WHERE vt.vendor_id = $1
      ORDER BY vt.created_at DESC, vt.id DESC
    `, [id]);

    res.json({
      vendor: vRes.rows[0],
      transactions: txRes.rows
    });
  } catch (err) {
    console.error('Error fetching vendor ledger:', err);
    res.status(500).json({ error: 'Failed to fetch vendor ledger' });
  }
};

router.get('/:id/ledger', authenticateToken, getVendorLedgerHandler);
router.get('/:id/statement', authenticateToken, getVendorLedgerHandler);

// -------------------------------------------------------------
// POST /api/store/vendors/:id/payment (or :id/payments)
// -------------------------------------------------------------
const recordPaymentHandler = async (req, res) => {
  const { id } = req.params;
  const { amount, payment_method, reference_number, comments, notes } = req.body;

  const numAmount = parseFloat(amount);
  if (isNaN(numAmount) || numAmount <= 0) {
    return res.status(400).json({ error: 'Valid positive payment amount required' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const vCheck = await client.query('SELECT name, current_balance FROM store_vendors WHERE id = $1 FOR UPDATE', [id]);
    if (vCheck.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Vendor not found' });
    }

    const userName = req.user?.username || req.user?.name || 'Accountant';

    // Insert payment in vendor ledger
    const txRes = await client.query(`
      INSERT INTO store_vendor_transactions (
        vendor_id, transaction_type, amount, payment_method,
        reference_number, performed_by_name, comments
      ) VALUES ($1, 'PAYMENT', $2, $3, $4, $5, $6)
      RETURNING *
    `, [
      id, numAmount, payment_method || 'Cash',
      reference_number || `PV-${Date.now().toString().slice(-6)}`,
      userName, comments || notes || 'Payment to vendor'
    ]);

    // Decrement vendor balance
    const updRes = await client.query(`
      UPDATE store_vendors
      SET current_balance = current_balance - $1,
          updated_at = NOW()
      WHERE id = $2
      RETURNING current_balance
    `, [numAmount, id]);

    await client.query('COMMIT');
    res.status(201).json({
      success: true,
      message: 'Vendor payment recorded successfully.',
      new_balance: updRes.rows[0].current_balance,
      transaction: txRes.rows[0]
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error recording vendor payment:', err);
    res.status(500).json({ error: 'Failed to record vendor payment: ' + err.message });
  } finally {
    client.release();
  }
};

router.post('/:id/payment', authenticateToken, requireStoreRoles(['admin', 'developer']), recordPaymentHandler);
router.post('/:id/payments', authenticateToken, requireStoreRoles(['admin', 'developer']), recordPaymentHandler);

module.exports = router;
