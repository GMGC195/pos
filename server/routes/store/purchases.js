const express = require('express');
const router = express.Router();
const pool = require('../../db');
const { authenticateToken } = require('../../middleware/auth');
const { requireStoreRoles, enforceBranchAccess, resolveBranchStoreId, isFullAccessRole, getRole } = require('../../middleware/storeAuth');
const { recordActivityLog } = require('../activityLogs');
const { num, r2, r4, priceLine, sameUnit, purchaseUnits, convertLine } = require('./stockMath');
const { lockItems, receivePurchase } = require('./stockLedger');
const { attachmentsOf, removeFiles } = require('./purchaseFiles');

// Validated lines with their prices. The price the user typed (total or per item) is saved
// exactly as typed; only the other one is calculated.
// A line with purchase_quantity was bought in one of the item's purchase units: its quantity is
// converted to the stock unit here, with the conversion saved on the item.
const boughtQuantity = (it) => num(it.purchase_quantity) || num(it.quantity);

async function purchaseLines(db, items) {
  const ids = Array.from(new Set(items.map(it => parseInt(it.item_id, 10)).filter(Number.isFinite)));
  const rows = (await db.query(`
    SELECT id, name, primary_unit, secondary_unit, unit_conversion_ratio, convert_purchases, pack_unit, pack_size
    FROM store_items WHERE id = ANY($1::int[])`, [ids])).rows;
  const byId = Object.fromEntries(rows.map(r => [r.id, r]));
  return items.map(it => {
    const item = byId[parseInt(it.item_id, 10)];
    let p;
    let bought = { purchase_unit: null, purchase_quantity: null, purchase_factor: null };
    if (num(it.purchase_quantity) > 0) {
      const option = item && purchaseUnits(item).find(o => sameUnit(o.unit, it.purchase_unit));
      // The user saw a converted quantity: it must be the one that is saved.
      if (!option || (it.purchase_factor !== undefined && r4(it.purchase_factor) !== option.factor)) {
        const err = new Error(`The units of ${item?.name || 'an item'} have changed since this purchase was entered. Open it again and check the quantity.`);
        err.status = 400;
        throw err;
      }
      p = convertLine({ purchaseQuantity: it.purchase_quantity, factor: option.factor, total: it.total_price, unit: it.unit_price, source: it.price_source });
      bought = { purchase_unit: option.unit, purchase_quantity: p.purchaseQuantity, purchase_factor: option.factor };
    } else {
      p = priceLine({ quantity: it.quantity, total: it.total_price, unit: it.unit_price, source: it.price_source });
    }
    if (!(p.quantity > 0) || p.unitPrice < 0 || p.totalPrice < 0) {
      const err = new Error('Every item needs a quantity above 0 and a price of 0 or more.');
      err.status = 400;
      throw err;
    }
    const taxRate = num(it.tax_rate);
    const tax = r2(p.totalPrice * taxRate / 100);
    const unit = bought.purchase_unit ? item.primary_unit : (it.unit || item?.primary_unit || 'KG');
    return { ...it, item_id: parseInt(it.item_id, 10), ...p, ...bought, unit, taxRate, tax, lineTotal: r2(p.totalPrice + tax) };
  });
}

// Only Admin / Developer may buy an item that is not in the supplier's item list (the purchase then
// adds it to the list). For everyone else the purchase is refused.
async function checkVendorItems(db, req, vendorId, lines) {
  if (isFullAccessRole(getRole(req))) return;
  const other = (await db.query(`
    SELECT si.name FROM store_items si
    WHERE si.id = ANY($1::int[]) AND si.default_vendor_id IS DISTINCT FROM $2::int
      AND NOT EXISTS (SELECT 1 FROM store_vendor_items vi WHERE vi.item_id = si.id AND vi.vendor_id = $2::int)
    ORDER BY si.name`, [lines.map(l => l.item_id), vendorId])).rows;
  if (other.length === 0) return;
  throw Object.assign(new Error(`${other.map(o => o.name).join(', ')}: this item is not allowed for the selected vendor. Remove it, or ask an Admin to allow it.`), { status: 403 });
}

// Save the lines of a received purchase and add them to the stock (in the caller's transaction).
async function receiveLines(client, { purchase, lines, vendorName, userName }) {
  await lockItems(client, purchase.store_id, lines.map(l => l.item_id));
  for (const l of lines) {
    const previousQuantity = await receivePurchase(client, {
      storeId: purchase.store_id, itemId: l.item_id, quantity: l.quantity, unitPrice: l.unitPrice, totalPrice: l.lineTotal,
      reference: purchase.purchase_number, userName, businessDate: purchase.invoice_date_str,
      reason: `Purchased from ${vendorName} (Inv: ${purchase.invoice_number || 'N/A'})`
    });
    await client.query(`
      INSERT INTO store_purchase_items (
        purchase_id, item_id, quantity, unit, unit_price, tax_rate, tax_amount,
        total_price, expiry_date, batch_number, notes, previous_quantity,
        purchase_unit, purchase_quantity, purchase_factor
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
    `, [
      purchase.id, l.item_id, l.quantity, l.unit || 'KG', l.unitPrice, l.taxRate, l.tax, l.lineTotal,
      l.expiry_date || null, l.batch_number || null, l.notes || null, previousQuantity,
      l.purchase_unit, l.purchase_quantity, l.purchase_factor
    ]);
    await client.query(
      'UPDATE store_items SET last_purchase_price = $1, updated_at = NOW() WHERE id = $2',
      [l.unitPrice, l.item_id]
    );
    await client.query(`
      INSERT INTO store_vendor_items (vendor_id, item_id, last_quoted_price)
      VALUES ($1, $2, $3)
      ON CONFLICT (vendor_id, item_id) DO UPDATE SET last_quoted_price = EXCLUDED.last_quoted_price
    `, [purchase.vendor_id, l.item_id, l.unitPrice]);
  }
}

// Helper to generate unique purchase number (e.g. PUR-20261117-001)
async function generatePurchaseNumber(client) {
  const queryFn = client ? client.query.bind(client) : pool.query.bind(pool);
  // Two saves at the same moment take turns, so they never get the same number
  if (client) await queryFn("SELECT pg_advisory_xact_lock(hashtext('store_purchase_number'))");
  const now = new Date();
  const dateStr = now.toISOString().slice(0, 10).replace(/-/g, '');
  const prefix = `PUR-${dateStr}-`;

  const res = await queryFn(
    `SELECT purchase_number FROM store_purchases 
     WHERE purchase_number LIKE $1 
     ORDER BY purchase_number DESC LIMIT 1`,
    [`${prefix}%`]
  );

  let seq = 1;
  if (res.rows.length > 0) {
    const lastNum = parseInt(res.rows[0].purchase_number.split('-')[2], 10);
    seq = lastNum + 1;
  }
  return `${prefix}${String(seq).padStart(3, '0')}`;
}

// -------------------------------------------------------------
// GET /api/store/purchases (List purchases with filters)
// -------------------------------------------------------------
router.get('/', authenticateToken, requireStoreRoles(['admin', 'developer', 'management', 'store man', 'data entry']), async (req, res) => {
  try {
    const { store_id, branch, vendor_id, from_date, to_date, payment_status } = req.query;
    const access = await enforceBranchAccess(req, res, { branch, store_id });
    if (!access.ok) return;

    let query = `
      SELECT 
        p.*,
        to_char(p.invoice_date, 'YYYY-MM-DD') as invoice_date,
        COALESCE(v.name, p.vendor_name, 'Deleted supplier') as vendor_name,
        v.phone as vendor_phone,
        (SELECT COUNT(*)::int FROM store_purchase_attachments pa WHERE pa.purchase_id = p.id) as attachments_count,
        sl.name as store_name
      FROM store_purchases p
      LEFT JOIN store_vendors v ON p.vendor_id = v.id
      JOIN store_locations sl ON p.store_id = sl.id
      WHERE p.status NOT IN ('Draft', 'Cancelled')
    `;
    const params = [];

    if (access.allowedBranches) {
      params.push(access.allowedBranches);
      query += ` AND p.branch = ANY($${params.length})`;
    }

    if (store_id && store_id !== 'All') {
      params.push(parseInt(store_id, 10));
      query += ` AND p.store_id = $${params.length}`;
    }

    if (branch && branch !== 'All') {
      params.push(branch);
      query += ` AND p.branch = $${params.length}`;
    }

    if (vendor_id && vendor_id !== 'All') {
      params.push(parseInt(vendor_id, 10));
      query += ` AND p.vendor_id = $${params.length}`;
    }

    if (payment_status && payment_status !== 'All') {
      params.push(payment_status);
      query += ` AND p.payment_status = $${params.length}`;
    }

    if (from_date) {
      params.push(from_date);
      query += ` AND p.invoice_date >= $${params.length}`;
    }

    if (to_date) {
      params.push(to_date);
      query += ` AND p.invoice_date <= $${params.length}`;
    }

    query += ' ORDER BY p.invoice_date DESC, p.id DESC';
    const result = await pool.query(query, params);
    res.json(result.rows);
  } catch (err) {
    console.error('Error fetching purchases:', err);
    res.status(500).json({ error: 'Failed to fetch purchases' });
  }
});

// -------------------------------------------------------------
// GET /api/store/purchases/drafts (List saved draft purchases)
// -------------------------------------------------------------
router.get('/drafts', authenticateToken, requireStoreRoles(['admin', 'developer', 'store man', 'data entry']), async (req, res) => {
  try {
    const { branch, vendor_id } = req.query;
    const access = await enforceBranchAccess(req, res, { branch });
    if (!access.ok) return;

    let query = `
      SELECT 
        p.*,
        to_char(p.invoice_date, 'YYYY-MM-DD') as invoice_date,
        COALESCE(v.name, p.vendor_name, 'Deleted supplier') as vendor_name,
        v.phone as vendor_phone,
        (SELECT COUNT(*) FROM store_purchase_items pi WHERE pi.purchase_id = p.id) as items_count
      FROM store_purchases p
      LEFT JOIN store_vendors v ON p.vendor_id = v.id
      WHERE p.status = 'Draft'
    `;
    const params = [];

    if (access.allowedBranches) {
      params.push(access.allowedBranches);
      query += ` AND p.branch = ANY($${params.length})`;
    }
    if (branch && branch !== 'All') {
      params.push(branch);
      query += ` AND p.branch = $${params.length}`;
    }
    if (vendor_id && vendor_id !== 'All') {
      params.push(parseInt(vendor_id, 10));
      query += ` AND p.vendor_id = $${params.length}`;
    }

    query += ' ORDER BY p.updated_at DESC, p.id DESC';
    const result = await pool.query(query, params);
    res.json(result.rows);
  } catch (err) {
    console.error('Error fetching draft purchases:', err);
    res.status(500).json({ error: 'Failed to fetch draft purchases' });
  }
});

// -------------------------------------------------------------
// GET /api/store/purchases/drafts/active (Restore latest active draft)
// -------------------------------------------------------------
router.get('/drafts/active', authenticateToken, requireStoreRoles(['admin', 'developer', 'store man', 'data entry']), async (req, res) => {
  try {
    const { id, vendor_id, branch } = req.query;
    const access = await enforceBranchAccess(req, res, { branch });
    if (!access.ok) return;

    let query = `
      SELECT p.*, to_char(p.invoice_date, 'YYYY-MM-DD') as invoice_date, COALESCE(v.name, p.vendor_name, 'Deleted supplier') as vendor_name
      FROM store_purchases p
      LEFT JOIN store_vendors v ON p.vendor_id = v.id
      WHERE p.status = 'Draft'
    `;
    const params = [];

    if (access.allowedBranches) {
      params.push(access.allowedBranches);
      query += ` AND p.branch = ANY($${params.length})`;
    }
    if (id) {
      params.push(parseInt(id, 10));
      query += ` AND p.id = $${params.length}`;
    }
    if (vendor_id && vendor_id !== 'All') {
      params.push(parseInt(vendor_id, 10));
      query += ` AND p.vendor_id = $${params.length}`;
    }
    if (branch && branch !== 'All') {
      params.push(branch);
      query += ` AND p.branch = $${params.length}`;
    }

    query += ' ORDER BY p.updated_at DESC, p.id DESC LIMIT 1';
    const dRes = await pool.query(query, params);
    if (dRes.rows.length === 0) {
      return res.json({ draft: null, items: [] });
    }

    const draft = dRes.rows[0];
    const itemsRes = await pool.query(`
      SELECT pi.*, COALESCE(si.name, pi.item_name) as item_name, COALESCE(si.item_code, pi.item_code) as item_code, sc.name as category_name,
        si.primary_unit, si.secondary_unit, si.unit_conversion_ratio, si.convert_purchases, si.pack_unit, si.pack_size
      FROM store_purchase_items pi
      LEFT JOIN store_items si ON pi.item_id = si.id
      LEFT JOIN store_categories sc ON si.category_id = sc.id
      WHERE pi.purchase_id = $1
      ORDER BY pi.id ASC
    `, [draft.id]);

    res.json({ draft, items: itemsRes.rows, attachments: await attachmentsOf(pool, draft.id) });
  } catch (err) {
    console.error('Error restoring active draft:', err);
    res.status(500).json({ error: 'Failed to restore active draft' });
  }
});

// -------------------------------------------------------------
// POST /api/store/purchases/draft (Save as Draft / Save & Next Category)
// -------------------------------------------------------------
router.post('/draft', authenticateToken, requireStoreRoles(['admin', 'developer', 'store man', 'data entry']), async (req, res) => {
  const {
    draft_id, vendor_id, branch, invoice_number, invoice_date,
    payment_method, payment_status, notes, completed_categories,
    last_active_category, items
  } = req.body;

  if (!vendor_id || !branch || branch === 'All') {
    return res.status(400).json({ error: 'Vendor and branch are required to save a draft' });
  }

  const resolvedStoreId = await resolveBranchStoreId(pool, branch);
  if (!resolvedStoreId) {
    return res.status(400).json({ error: 'Valid branch (Branch 1, Branch 2, or Branch 3) is required' });
  }

  const access = await enforceBranchAccess(req, res, { branch, store_id: resolvedStoreId });
  if (!access.ok) return;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const lines = await purchaseLines(client, Array.isArray(items) ? items.filter(it => it.item_id && boughtQuantity(it) > 0) : []);
    await checkVendorItems(client, req, vendor_id, lines);
    const subtotal = r2(lines.reduce((s, l) => s + l.totalPrice, 0));

    const userName = req.user?.username || req.user?.name || 'Store Staff';
    const completedCatsJson = JSON.stringify(Array.isArray(completed_categories) ? completed_categories : []);
    const activeCat = last_active_category || 'All';
    const invDate = invoice_date || new Date().toISOString().slice(0, 10);

    let draftRow;
    if (draft_id) {
      const existing = await client.query('SELECT * FROM store_purchases WHERE id = $1 FOR UPDATE', [draft_id]);
      if (existing.rows.length > 0 && existing.rows[0].status === 'Draft') {
        const upd = await client.query(`
          UPDATE store_purchases
          SET vendor_id = $1, store_id = $2, branch = $3, invoice_number = $4,
              invoice_date = $5, delivery_date = $5, subtotal = $6, total_amount = $6,
              payment_method = $7, payment_status = $8, notes = $9,
              completed_categories = $10::jsonb, last_active_category = $11, updated_at = NOW()
          WHERE id = $12
          RETURNING *
        `, [
          vendor_id, resolvedStoreId, branch, invoice_number?.trim() || null,
          invDate, subtotal, payment_method || 'Cash', payment_status || 'Unpaid',
          notes || null, completedCatsJson, activeCat, draft_id
        ]);
        draftRow = upd.rows[0];
        await client.query('DELETE FROM store_purchase_items WHERE purchase_id = $1', [draftRow.id]);
      }
    }

    if (!draftRow) {
      const draftNum = `DFT-${Date.now().toString().slice(-8)}-${Math.floor(10 + Math.random() * 90)}`;
      const ins = await client.query(`
        INSERT INTO store_purchases (
          purchase_number, vendor_id, store_id, branch, invoice_number, invoice_date,
          delivery_date, subtotal, tax_amount, total_amount, payment_method, payment_status,
          status, received_by_user_id, received_by_name, notes, completed_categories, last_active_category
        ) VALUES ($1, $2, $3, $4, $5, $6, $6, $7, 0, $7, $8, $9, 'Draft', $10, $11, $12, $13::jsonb, $14)
        RETURNING *
      `, [
        draftNum, vendor_id, resolvedStoreId, branch, invoice_number?.trim() || null,
        invDate, subtotal, payment_method || 'Cash', payment_status || 'Unpaid',
        req.user?.id || null, userName, notes || null, completedCatsJson, activeCat
      ]);
      draftRow = ins.rows[0];
    }

    for (const l of lines) {
      await client.query(`
        INSERT INTO store_purchase_items (
          purchase_id, item_id, quantity, unit, unit_price, tax_rate, tax_amount, total_price,
          purchase_unit, purchase_quantity, purchase_factor
        ) VALUES ($1, $2, $3, $4, $5, 0, 0, $6, $7, $8, $9)
      `, [draftRow.id, l.item_id, l.quantity, l.unit, l.unitPrice, l.totalPrice, l.purchase_unit, l.purchase_quantity, l.purchase_factor]);
    }

    await client.query('COMMIT');
    res.json({ success: true, message: 'Draft saved', draft: draftRow });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error saving draft purchase:', err);
    res.status(err.status || 500).json({ error: err.status ? err.message : 'Failed to save draft purchase: ' + err.message });
  } finally {
    client.release();
  }
});

// -------------------------------------------------------------
// DELETE /api/store/purchases/drafts/:id
// -------------------------------------------------------------
router.delete('/drafts/:id', authenticateToken, requireStoreRoles(['admin', 'developer', 'store man', 'data entry']), async (req, res) => {
  const { id } = req.params;
  try {
    const check = await pool.query("SELECT id, branch, store_id, status FROM store_purchases WHERE id = $1", [id]);
    if (check.rows.length === 0) return res.status(404).json({ error: 'Draft not found' });
    if (check.rows[0].status !== 'Draft') return res.status(400).json({ error: 'Only Draft purchases can be deleted here' });

    const access = await enforceBranchAccess(req, res, { branch: check.rows[0].branch, store_id: check.rows[0].store_id });
    if (!access.ok) return;

    const files = await attachmentsOf(pool, id);
    const gone = await pool.query("DELETE FROM store_purchases WHERE id = $1 AND status = 'Draft'", [id]);
    if (gone.rowCount > 0) removeFiles(files.map(f => f.stored_name));
    res.json({ success: true, message: 'Draft deleted' });
  } catch (err) {
    console.error('Error deleting draft:', err);
    res.status(500).json({ error: 'Failed to delete draft' });
  }
});

// -------------------------------------------------------------
// GET /api/store/purchases/:id (Purchase details with line items)
// -------------------------------------------------------------
router.get('/:id', authenticateToken, requireStoreRoles(['admin', 'developer', 'management', 'store man', 'data entry']), async (req, res) => {
  const { id } = req.params;
  try {
    const pRes = await pool.query(`
      SELECT 
        p.*,
        to_char(p.invoice_date, 'YYYY-MM-DD') as invoice_date,
        COALESCE(v.name, p.vendor_name, 'Deleted supplier') as vendor_name,
        v.contact_person,
        v.phone as vendor_phone,
        v.tax_number as vendor_tax_number,
        sl.name as store_name
      FROM store_purchases p
      LEFT JOIN store_vendors v ON p.vendor_id = v.id
      JOIN store_locations sl ON p.store_id = sl.id
      WHERE p.id = $1
    `, [id]);

    if (pRes.rows.length === 0) {
      return res.status(404).json({ error: 'Purchase record not found' });
    }

    const access = await enforceBranchAccess(req, res, { branch: pRes.rows[0].branch, store_id: pRes.rows[0].store_id });
    if (!access.ok) return;

    const itemsRes = await pool.query(`
      SELECT 
        pi.*,
        COALESCE(si.name, pi.item_name) as item_name,
        si.arabic_name,
        COALESCE(si.item_code, pi.item_code) as item_code,
        sc.name as category_name
      FROM store_purchase_items pi
      LEFT JOIN store_items si ON pi.item_id = si.id
      LEFT JOIN store_categories sc ON si.category_id = sc.id
      WHERE pi.purchase_id = $1
      ORDER BY pi.id ASC
    `, [id]);

    res.json({
      purchase: pRes.rows[0],
      items: itemsRes.rows,
      attachments: await attachmentsOf(pool, id)
    });
  } catch (err) {
    console.error('Error fetching purchase details:', err);
    res.status(500).json({ error: 'Failed to fetch purchase details' });
  }
});

// -------------------------------------------------------------
// POST /api/store/purchases (Register Purchase & update Store Stock)
// -------------------------------------------------------------
router.post('/', authenticateToken, requireStoreRoles(['admin', 'developer', 'store man', 'data entry']), async (req, res) => {
  const {
    vendor_id, store_id, branch, invoice_number, invoice_date,
    delivery_date, payment_method, payment_status, notes, items
  } = req.body;

  if (!vendor_id || (!store_id && (!branch || branch === 'All')) || !invoice_date) {
    return res.status(400).json({ error: 'Vendor, branch, and invoice date are required' });
  }

  if (!items || !Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: 'At least one line item is required' });
  }

  const resolvedStoreId = store_id && store_id !== 'All' ? parseInt(store_id, 10) : await resolveBranchStoreId(pool, branch);
  if (!resolvedStoreId) {
    return res.status(400).json({ error: 'Valid branch (Branch 1, Branch 2, or Branch 3) is required' });
  }

  const access = await enforceBranchAccess(req, res, { branch, store_id: resolvedStoreId });
  if (!access.ok) return;

  // The same save sent again (double tap, lost reply) returns the purchase it already made
  const requestKey = String(req.body.request_key || '').trim().slice(0, 80) || null;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (requestKey) {
      await client.query("SELECT pg_advisory_xact_lock(hashtext('store_purchase_key'), hashtext($1))", [requestKey]);
      const saved = (await client.query('SELECT * FROM store_purchases WHERE request_key = $1 AND store_id = $2', [requestKey, resolvedStoreId])).rows[0];
      if (saved) {
        await client.query('ROLLBACK');
        return res.json({
          success: true, already_saved: true, purchase: saved,
          message: `This purchase was already saved as ${saved.purchase_number}. It was not added again.`
        });
      }
    }

    // 1. Verify vendor and store
    const vCheck = await client.query('SELECT name, branches FROM store_vendors WHERE id = $1', [vendor_id]);
    if (vCheck.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Vendor not found' });
    }
    const vendorName = vCheck.rows[0].name;
    {
      const locBranch = (await client.query('SELECT branch FROM store_locations WHERE id = $1', [resolvedStoreId])).rows[0]?.branch;
      const vb = Array.isArray(vCheck.rows[0].branches) ? vCheck.rows[0].branches : null;
      if (vb && locBranch && ['Branch 1', 'Branch 2', 'Branch 3'].includes(locBranch) && !vb.includes(locBranch)) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: `Supplier '${vendorName}' is not assigned to ${locBranch}.` });
      }
    }

    // Check duplicate invoice number for the same vendor
    if (invoice_number && invoice_number.trim()) {
      const dupCheck = await client.query(
        'SELECT id, purchase_number FROM store_purchases WHERE vendor_id = $1 AND LOWER(TRIM(invoice_number)) = LOWER(TRIM($2)) AND status <> \'Cancelled\'',
        [vendor_id, invoice_number.trim()]
      );
      if (dupCheck.rows.length > 0) {
        await client.query('ROLLBACK');
        return res.status(400).json({
          error: `Invoice number '${invoice_number.trim()}' has already been registered for this vendor under purchase #${dupCheck.rows[0].purchase_number}.`
        });
      }
    }

    const sCheck = await client.query('SELECT branch, name FROM store_locations WHERE id = $1', [resolvedStoreId]);
    if (sCheck.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Branch store not found' });
    }
    const store = sCheck.rows[0];
    const finalBranch = store.branch;
    const userName = req.user?.username || req.user?.name || 'Store Staff';

    // 2. Calculate totals
    const lines = await purchaseLines(client, items);
    await checkVendorItems(client, req, vendor_id, lines);
    const subtotal = r2(lines.reduce((s, l) => s + l.totalPrice, 0));
    const totalTax = r2(lines.reduce((s, l) => s + l.tax, 0));
    const totalAmount = r2(subtotal + totalTax);
    const purchaseNum = await generatePurchaseNumber(client);

    // 3. Create purchase record
    const pIns = await client.query(`
      INSERT INTO store_purchases (
        purchase_number, vendor_id, store_id, branch, invoice_number, invoice_date,
        delivery_date, subtotal, tax_amount, total_amount, payment_method, payment_status,
        status, received_by_user_id, received_by_name, notes, request_key
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'Received', $13, $14, $15, $16)
      RETURNING *, to_char(invoice_date, 'YYYY-MM-DD') AS invoice_date_str
    `, [
      purchaseNum, vendor_id, resolvedStoreId, finalBranch, invoice_number?.trim() || null,
      invoice_date, delivery_date || invoice_date, subtotal, totalTax, totalAmount,
      payment_method || 'Cash', payment_status || (payment_method === 'Cash' ? 'Paid' : 'Unpaid'),
      req.user?.id || null, userName, notes || null, requestKey
    ]);

    const createdPurchase = pIns.rows[0];

    // 4. Insert line items and update store stock
    await receiveLines(client, { purchase: createdPurchase, lines, vendorName, userName });

    // 5. Vendor Ledger Entry
    await client.query(`
      INSERT INTO store_vendor_transactions (
        vendor_id, purchase_id, transaction_type, amount, payment_method,
        reference_number, performed_by_name, comments
      ) VALUES ($1, $2, 'PURCHASE_BILL', $3, $4, $5, $6, $7)
    `, [
      vendor_id, createdPurchase.id, totalAmount, payment_method || 'Cash',
      purchaseNum, userName, `Invoice #${invoice_number || 'N/A'} for ${store.name}`
    ]);

    // If marked Paid immediately, insert compensating payment in vendor ledger
    if (createdPurchase.payment_status === 'Paid') {
      await client.query(`
        INSERT INTO store_vendor_transactions (
          vendor_id, purchase_id, transaction_type, amount, payment_method,
          reference_number, performed_by_name, comments
        ) VALUES ($1, $2, 'PAYMENT', $3, $4, $5, $6, $7)
      `, [
        vendor_id, createdPurchase.id, totalAmount, payment_method || 'Cash',
        `PAY-${purchaseNum}`, userName, `Settlement for Invoice #${invoice_number || purchaseNum}`
      ]);
    } else {
      // Increase vendor balance
      await client.query(`
        UPDATE store_vendors SET current_balance = current_balance + $1, updated_at = NOW() WHERE id = $2
      `, [totalAmount, vendor_id]);
    }

    await recordActivityLog(client, {
      module: 'Store',
      action: 'PURCHASE_CREATED',
      entity_id: createdPurchase.id,
      entity_name: purchaseNum,
      description: `Registered purchase ${purchaseNum} from ${vendorName} (${items.length} items, total ${totalAmount})`,
      new_data: { store_id, branch: store.branch, vendor_id, total_amount: totalAmount },
      performed_by: userName,
      branch: store.branch
    });

    await client.query('COMMIT');
    res.status(201).json({
      success: true,
      message: 'Purchase registered successfully and store inventory incremented.',
      purchase: createdPurchase
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error creating purchase:', err);
    res.status(err.status || 500).json({ error: err.status ? err.message : 'Failed to create purchase: ' + err.message });
  } finally {
    client.release();
  }
});

// -------------------------------------------------------------
// POST /api/store/purchases/:id/complete (Finalize a Draft Purchase)
// -------------------------------------------------------------
router.post('/:id/complete', authenticateToken, requireStoreRoles(['admin', 'developer', 'store man', 'data entry']), async (req, res) => {
  const { id } = req.params;
  const {
    vendor_id, branch, invoice_number, invoice_date,
    payment_method, payment_status, notes, items
  } = req.body;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const draftRes = await client.query('SELECT * FROM store_purchases WHERE id = $1 FOR UPDATE', [id]);
    if (draftRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Draft purchase not found' });
    }
    const existingDraft = draftRes.rows[0];
    if (existingDraft.status !== 'Draft') {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'This purchase has already been completed and stock has been updated.' });
    }

    const finalBranch = branch && branch !== 'All' ? branch : existingDraft.branch;
    const resolvedStoreId = await resolveBranchStoreId(client, finalBranch);
    const access = await enforceBranchAccess(req, res, { branch: finalBranch, store_id: resolvedStoreId });
    if (!access.ok) {
      await client.query('ROLLBACK');
      return;
    }

    const finalVendorId = vendor_id || existingDraft.vendor_id;
    const vCheck = await client.query('SELECT name FROM store_vendors WHERE id = $1', [finalVendorId]);
    if (vCheck.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Vendor not found' });
    }
    const vendorName = vCheck.rows[0].name;

    let finalItems = Array.isArray(items) && items.length > 0 ? items : null;
    if (!finalItems) {
      const dbItems = await client.query('SELECT * FROM store_purchase_items WHERE purchase_id = $1', [id]);
      finalItems = dbItems.rows;
    }
    const activeItems = finalItems.filter(it => it.item_id && boughtQuantity(it) > 0);
    if (activeItems.length === 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'At least one item with Quantity Received > 0 is required to complete purchase.' });
    }

    const lines = await purchaseLines(client, activeItems);
    await checkVendorItems(client, req, finalVendorId, lines);
    const totalAmount = r2(lines.reduce((s, l) => s + l.lineTotal, 0));
    const purchaseNum = await generatePurchaseNumber(client);
    const userName = req.user?.username || req.user?.name || 'Store Staff';
    const finalMethod = payment_method || existingDraft.payment_method || 'Cash';
    const finalPayStatus = payment_status || existingDraft.payment_status || (finalMethod === 'Cash' ? 'Paid' : 'Unpaid');
    const finalInvDate = invoice_date || existingDraft.invoice_date;

    const upd = await client.query(`
      UPDATE store_purchases
      SET purchase_number = $1, vendor_id = $2, store_id = $3, branch = $4,
          invoice_number = $5, invoice_date = $6, delivery_date = $6,
          subtotal = $7, tax_amount = 0, total_amount = $7,
          payment_method = $8, payment_status = $9, status = 'Received',
          received_by_user_id = $10, received_by_name = $11, notes = $12, updated_at = NOW()
      WHERE id = $13
      RETURNING *, to_char(invoice_date, 'YYYY-MM-DD') AS invoice_date_str
    `, [
      purchaseNum, finalVendorId, resolvedStoreId, finalBranch,
      invoice_number?.trim() || existingDraft.invoice_number || null, finalInvDate,
      totalAmount, finalMethod, finalPayStatus,
      req.user?.id || null, userName, notes || existingDraft.notes || null, id
    ]);
    const completedPurchase = upd.rows[0];

    await client.query('DELETE FROM store_purchase_items WHERE purchase_id = $1', [id]);

    await receiveLines(client, { purchase: completedPurchase, lines, vendorName, userName });

    await client.query(`
      INSERT INTO store_vendor_transactions (
        vendor_id, purchase_id, transaction_type, amount, payment_method,
        reference_number, performed_by_name, comments
      ) VALUES ($1, $2, 'PURCHASE_BILL', $3, $4, $5, $6, $7)
    `, [finalVendorId, id, totalAmount, finalMethod, purchaseNum, userName, `Completed Purchase #${purchaseNum}`]);

    if (completedPurchase.payment_status === 'Paid') {
      await client.query(`
        INSERT INTO store_vendor_transactions (
          vendor_id, purchase_id, transaction_type, amount, payment_method,
          reference_number, performed_by_name, comments
        ) VALUES ($1, $2, 'PAYMENT', $3, $4, $5, $6, $7)
      `, [finalVendorId, id, totalAmount, finalMethod, `PAY-${purchaseNum}`, userName, `Settlement for #${purchaseNum}`]);
    } else {
      await client.query(
        'UPDATE store_vendors SET current_balance = current_balance + $1, updated_at = NOW() WHERE id = $2',
        [totalAmount, finalVendorId]
      );
    }

    await recordActivityLog(client, {
      module: 'Store',
      action: 'PURCHASE_COMPLETED_FROM_DRAFT',
      entity_id: id,
      entity_name: purchaseNum,
      description: `Completed draft purchase ${purchaseNum} from ${vendorName} (${activeItems.length} items, total ${totalAmount})`,
      new_data: { branch: finalBranch, vendor_id: finalVendorId, total_amount: totalAmount },
      performed_by: userName,
      branch: finalBranch
    });

    await client.query('COMMIT');
    res.json({
      success: true,
      message: 'Draft purchase completed and store inventory updated.',
      purchase: completedPurchase
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error completing draft purchase:', err);
    res.status(err.status || 500).json({ error: err.status ? err.message : 'Failed to complete draft purchase: ' + err.message });
  } finally {
    client.release();
  }
});

module.exports = router;
