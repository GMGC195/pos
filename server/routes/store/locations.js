const express = require('express');
const router = express.Router();
const pool = require('../../db');
const { authenticateToken, isAdmin } = require('../../middleware/auth');
const { getUserAllowedBranches, enforceBranchAccess } = require('../../middleware/storeAuth');

// Only Admin & Developer can modify store locations, categories, or units
const isStoreAdminOrManager = (req, res, next) => {
  const role = req.user?.role?.trim().toLowerCase();
  if (['admin', 'developer'].includes(role)) {
    next();
  } else {
    res.status(403).json({ error: 'Admin or Developer authorization required' });
  }
};

// -------------------------------------------------------------
// BRANCHES (Canonical Active Branches: B1, B2, B3)
// -------------------------------------------------------------
router.get('/branches', authenticateToken, async (req, res) => {
  try {
    const allowed = getUserAllowedBranches(req.user);
    if (allowed !== null) {
      return res.json(allowed);
    }
    res.json(['Branch 1', 'Branch 2', 'Branch 3']);
  } catch (err) {
    console.error('Error fetching store branches:', err);
    res.status(500).json({ error: 'Failed to fetch branches' });
  }
});

// -------------------------------------------------------------
// STORE LOCATIONS
// -------------------------------------------------------------
router.get('/locations', authenticateToken, async (req, res) => {
  try {
    const { branch } = req.query;
    const access = await enforceBranchAccess(req, res, { branch });
    if (!access.ok) return;

    let query = 'SELECT * FROM store_locations WHERE 1=1';
    const params = [];

    if (access.allowedBranches) {
      params.push(access.allowedBranches);
      query += ` AND branch = ANY($${params.length})`;
    }

    if (branch && branch !== 'All') {
      if (/branch\s*1\b/i.test(branch) || /restaurant\s*1\b/i.test(branch) || branch === 'B1') {
        query += " AND (branch = 'Branch 1' OR branch = 'Restaurant 1')";
      } else if (/branch\s*2\b/i.test(branch) || /restaurant\s*2\b/i.test(branch) || branch === 'B2') {
        query += " AND (branch = 'Branch 2' OR branch = 'Restaurant 2')";
      } else if (/branch\s*3\b/i.test(branch) || /restaurant\s*3\b/i.test(branch) || branch === 'B3') {
        query += " AND (branch = 'Branch 3' OR branch = 'Restaurant 3')";
      } else {
        params.push(branch);
        query += ` AND branch = $${params.length}`;
      }
    }

    query += ' ORDER BY branch ASC, name ASC';
    const result = await pool.query(query, params);
    res.json(result.rows);
  } catch (err) {
    console.error('Error fetching store locations:', err);
    res.status(500).json({ error: 'Failed to fetch store locations' });
  }
});

router.post('/locations', authenticateToken, isStoreAdminOrManager, async (req, res) => {
  const { name, branch, code, store_type, description } = req.body;
  if (!name || !branch) {
    return res.status(400).json({ error: 'Location name and branch are required' });
  }

  try {
    let finalCode = code?.trim();
    if (!finalCode) {
      const branchSlug = branch.replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
      const randomSuffix = Math.floor(100 + Math.random() * 900);
      finalCode = `STR-${branchSlug}-${randomSuffix}`;
    }

    const result = await pool.query(
      `INSERT INTO store_locations (name, branch, code, store_type, description, is_active)
       VALUES ($1, $2, $3, $4, $5, true) RETURNING *`,
      [name.trim(), branch.trim(), finalCode, store_type || 'Branch Store', description || null]
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    console.error('Error creating store location:', err);
    if (err.code === '23505') {
      return res.status(400).json({ error: 'A store location with this code already exists' });
    }
    res.status(500).json({ error: 'Failed to create store location' });
  }
});

router.put('/locations/:id', authenticateToken, isStoreAdminOrManager, async (req, res) => {
  const { id } = req.params;
  const { name, branch, code, store_type, description, is_active } = req.body;

  try {
    const result = await pool.query(
      `UPDATE store_locations
       SET name = COALESCE($1, name),
           branch = COALESCE($2, branch),
           code = COALESCE($3, code),
           store_type = COALESCE($4, store_type),
           description = COALESCE($5, description),
           is_active = COALESCE($6, is_active),
           updated_at = NOW()
       WHERE id = $7 RETURNING *`,
      [name, branch, code, store_type, description, is_active, id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Store location not found' });
    }
    res.json(result.rows[0]);
  } catch (err) {
    console.error('Error updating store location:', err);
    res.status(500).json({ error: 'Failed to update store location' });
  }
});

router.delete('/locations/:id', authenticateToken, isAdmin, async (req, res) => {
  const { id } = req.params;
  try {
    // Check if location has stock
    const invCheck = await pool.query('SELECT COUNT(*) FROM store_inventory WHERE store_id = $1 AND current_stock > 0', [id]);
    if (parseInt(invCheck.rows[0].count) > 0) {
      return res.status(400).json({ error: 'Cannot delete location that still has active stock. Please transfer or adjust stock first.' });
    }

    const result = await pool.query('DELETE FROM store_locations WHERE id = $1 RETURNING *', [id]);
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Store location not found' });
    }
    res.json({ message: 'Store location deleted successfully' });
  } catch (err) {
    console.error('Error deleting store location:', err);
    res.status(500).json({ error: 'Failed to delete store location' });
  }
});

// -------------------------------------------------------------
// DYNAMIC STORE CATEGORIES
// -------------------------------------------------------------
router.get('/categories', authenticateToken, async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM store_categories ORDER BY sort_order ASC, name ASC');
    res.json(result.rows);
  } catch (err) {
    console.error('Error fetching store categories:', err);
    res.status(500).json({ error: 'Failed to fetch categories' });
  }
});

router.post('/categories', authenticateToken, isStoreAdminOrManager, async (req, res) => {
  const { name, description, icon, sort_order } = req.body;
  if (!name || !name.trim()) {
    return res.status(400).json({ error: 'Category name is required' });
  }

  try {
    const result = await pool.query(
      `INSERT INTO store_categories (name, description, icon, sort_order)
       VALUES ($1, $2, $3, $4) RETURNING *`,
      [name.trim(), description || null, icon || 'Package', parseInt(sort_order, 10) || 0]
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    console.error('Error creating store category:', err);
    if (err.code === '23505') {
      return res.status(400).json({ error: 'A category with this name already exists' });
    }
    res.status(500).json({ error: 'Failed to create category' });
  }
});

router.put('/categories/:id', authenticateToken, isStoreAdminOrManager, async (req, res) => {
  const { id } = req.params;
  const { name, description, icon, sort_order, is_active } = req.body;

  try {
    const result = await pool.query(
      `UPDATE store_categories
       SET name = COALESCE($1, name),
           description = COALESCE($2, description),
           icon = COALESCE($3, icon),
           sort_order = COALESCE($4, sort_order),
           is_active = COALESCE($5, is_active)
       WHERE id = $6 RETURNING *`,
      [name, description, icon, sort_order, is_active, id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Category not found' });
    }
    res.json(result.rows[0]);
  } catch (err) {
    console.error('Error updating category:', err);
    res.status(500).json({ error: 'Failed to update category' });
  }
});

router.delete('/categories/:id', authenticateToken, isAdmin, async (req, res) => {
  const { id } = req.params;
  try {
    const itemsCheck = await pool.query('SELECT COUNT(*) FROM store_items WHERE category_id = $1', [id]);
    if (parseInt(itemsCheck.rows[0].count) > 0) {
      return res.status(400).json({ error: 'Cannot delete category that is assigned to existing store items.' });
    }

    const result = await pool.query('DELETE FROM store_categories WHERE id = $1 RETURNING *', [id]);
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Category not found' });
    }
    res.json({ message: 'Category deleted successfully' });
  } catch (err) {
    console.error('Error deleting category:', err);
    res.status(500).json({ error: 'Failed to delete category' });
  }
});

// -------------------------------------------------------------
// STORE MEASUREMENT UNITS
// -------------------------------------------------------------
// The most used units come first in every unit list, the others follow by name.
const COMMON_UNITS = ['KG', 'PCS', 'LTR', 'L', 'GM', 'G', 'ML', 'BOX', 'CTN', 'PACK', 'PKT', 'BAG', 'BTL', 'DOZEN', 'TRAY', 'CAN', 'TIN'];

router.get('/units', authenticateToken, async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT * FROM store_units ORDER BY array_position($1::text[], UPPER(short_code)::text) ASC NULLS LAST, name ASC',
      [COMMON_UNITS]
    );
    res.json(result.rows);
  } catch (err) {
    console.error('Error fetching units:', err);
    res.status(500).json({ error: 'Failed to fetch units' });
  }
});

// A Unit's Sub-Unit: the smaller unit it is counted in and how many of them make one Unit
// (KG → G, 1000). Both empty = no Sub-Unit. Returns { sub_unit, sub_unit_factor } or { error }.
function parseSubUnit(body, shortCode) {
  const sub = typeof body.sub_unit === 'string' ? body.sub_unit.trim().toUpperCase() : '';
  const rawFactor = body.sub_unit_factor;
  if (!sub) {
    if (rawFactor !== undefined && rawFactor !== null && rawFactor !== '' && parseFloat(rawFactor) !== 0) {
      return { error: 'Choose the Sub-Unit for this conversion, or clear the conversion.' };
    }
    return { sub_unit: null, sub_unit_factor: null };
  }
  if (shortCode && sub === String(shortCode).trim().toUpperCase()) {
    return { error: 'A unit cannot be its own Sub-Unit.' };
  }
  const factor = parseFloat(rawFactor);
  if (!Number.isFinite(factor) || factor <= 0) {
    return { error: `Enter how many ${sub} make one ${shortCode || 'unit'} (a number greater than 0).` };
  }
  return { sub_unit: sub, sub_unit_factor: factor };
}

router.post('/units', authenticateToken, isStoreAdminOrManager, async (req, res) => {
  const { name, short_code, conversion_factor } = req.body;
  if (!name || !short_code) {
    return res.status(400).json({ error: 'Unit name and short code are required' });
  }
  const subUnit = parseSubUnit(req.body, short_code);
  if (subUnit.error) return res.status(400).json({ error: subUnit.error });

  try {
    const result = await pool.query(
      `INSERT INTO store_units (name, short_code, conversion_factor, sub_unit, sub_unit_factor)
       VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [name.trim(), short_code.trim().toUpperCase(), parseFloat(conversion_factor) || 1.0, subUnit.sub_unit, subUnit.sub_unit_factor]
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    console.error('Error creating unit:', err);
    if (err.code === '23505') {
      return res.status(400).json({ error: 'A unit with this short code already exists' });
    }
    res.status(500).json({ error: 'Failed to create unit' });
  }
});

router.put('/units/:id', authenticateToken, isStoreAdminOrManager, async (req, res) => {
  const { id } = req.params;
  const { name, short_code, conversion_factor, is_active } = req.body;
  try {
    // The Sub-Unit is updated only when the request sends it (older clients leave it as is).
    const sendsSubUnit = Object.prototype.hasOwnProperty.call(req.body, 'sub_unit');
    let subUnit = { sub_unit: null, sub_unit_factor: null };
    if (sendsSubUnit) {
      const current = await pool.query('SELECT short_code FROM store_units WHERE id = $1', [id]);
      if (current.rows.length === 0) return res.status(404).json({ error: 'Unit not found' });
      subUnit = parseSubUnit(req.body, short_code || current.rows[0].short_code);
      if (subUnit.error) return res.status(400).json({ error: subUnit.error });
    }
    const result = await pool.query(
      `UPDATE store_units
       SET name = COALESCE($1, name),
           short_code = COALESCE($2, short_code),
           conversion_factor = COALESCE($3, conversion_factor),
           is_active = COALESCE($4, is_active),
           sub_unit = CASE WHEN $6 THEN $7 ELSE sub_unit END,
           sub_unit_factor = CASE WHEN $6 THEN $8::numeric ELSE sub_unit_factor END
       WHERE id = $5 RETURNING *`,
      [name?.trim() || null, short_code?.trim().toUpperCase() || null, conversion_factor !== undefined ? parseFloat(conversion_factor) : null, is_active, id,
        sendsSubUnit, subUnit.sub_unit, subUnit.sub_unit_factor]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: 'Unit not found' });
    res.json(result.rows[0]);
  } catch (err) {
    console.error('Error updating unit:', err);
    if (err.code === '23505') {
      return res.status(400).json({ error: 'A unit with this short code already exists' });
    }
    res.status(500).json({ error: 'Failed to update unit' });
  }
});

router.delete('/units/:id', authenticateToken, isStoreAdminOrManager, async (req, res) => {
  const { id } = req.params;
  try {
    const uRes = await pool.query('SELECT short_code FROM store_units WHERE id = $1', [id]);
    if (uRes.rows.length === 0) return res.status(404).json({ error: 'Unit not found' });
    const shortCode = uRes.rows[0].short_code;
    const itemCheck = await pool.query(`
      SELECT COUNT(*) FROM store_items
      WHERE UPPER($1) IN (UPPER(primary_unit), UPPER(consumption_unit))
         OR (convert_purchases AND UPPER($1) IN (UPPER(secondary_unit), UPPER(pack_unit)))`, [shortCode]);
    if (parseInt(itemCheck.rows[0].count, 10) > 0) {
      return res.status(400).json({ error: 'Cannot delete unit that is assigned to existing store items.' });
    }
    await pool.query('DELETE FROM store_units WHERE id = $1', [id]);
    res.json({ message: 'Unit deleted successfully' });
  } catch (err) {
    console.error('Error deleting unit:', err);
    res.status(500).json({ error: 'Failed to delete unit' });
  }
});

module.exports = router;
