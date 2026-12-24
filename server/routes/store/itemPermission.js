// "Allow User to Add Items": who may create Store items (New Store Item, Import, approving an
// item request that creates an item, the OCR "add missing item" step that posts a new item).
// users.can_add_items: NULL = the role's default (Admin / Developer yes, every other role no),
// TRUE = allowed, FALSE = not allowed. A Developer is always allowed.
// The value is read from the database on every check, never taken from the token or the page.
const pool = require('../../db');

const USERS_ADD_ITEMS_SQL = 'ALTER TABLE users ADD COLUMN IF NOT EXISTS can_add_items BOOLEAN';

const roleOf = (user) => String(user?.role || '').trim().toLowerCase();
const roleDefault = (role) => role === 'admin' || role === 'developer';

/** The flag as it applies to a user row { role, can_add_items }. */
function addItemsAllowed(row) {
  const role = roleOf(row);
  if (role === 'developer') return true;
  if (row?.can_add_items === true) return true;
  if (row?.can_add_items === false) return false;
  return roleDefault(role);
}

/** Whether the signed-in user may add items (Admin "Switch View": the simulated role's default). */
async function canAddItems(req, db = pool) {
  if (req.storeViewAs) return roleDefault(roleOf(req.user));
  const id = Number(req.user?.id);
  if (!Number.isInteger(id) || id <= 0) return false;
  const r = await db.query('SELECT role, can_add_items FROM users WHERE id = $1', [id]).catch(async (err) => {
    if (err.code !== '42703') throw err; // the column is not there yet: role default
    return db.query('SELECT role, NULL::boolean AS can_add_items FROM users WHERE id = $1', [id]);
  });
  return r.rows.length > 0 && addItemsAllowed(r.rows[0]);
}

/** Middleware for every route that creates an item. Use after authenticateToken. */
function requireAddItems(req, res, next) {
  canAddItems(req)
    .then(ok => (ok ? next() : res.status(403).json({
      error: 'You do not have permission to add items. Ask an Admin to turn on "Allow User to Add Items" for your account.',
      code: 'ADD_ITEMS_NOT_ALLOWED'
    })))
    .catch(err => {
      console.error('Error checking the add-items permission:', err);
      res.status(500).json({ error: 'Could not check your permission to add items' });
    });
}

module.exports = { USERS_ADD_ITEMS_SQL, addItemsAllowed, canAddItems, requireAddItems };
