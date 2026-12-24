// The employee record of the signed-in user, read from the database on every request.
//
// The link is users.employee_id (set by the Admin under Users). The login token also
// carries an employee_id, but that copy is from the moment of login and goes stale when
// the Admin links or re-links the account, so it is never used here.
//
// Accounts made before the link existed are still found when the username is exactly
// one employee's code, or else exactly one employee's name, and that employee is not
// linked to another account. Several matches resolve to nobody instead of a guess.

const isEmployeeRole = (user) => (user?.role || '').trim().toLowerCase() === 'employee';

async function resolveEmployeeId(db, user) {
  if (!user?.id) return null;
  const linked = await db.query('SELECT employee_id FROM users WHERE id = $1', [user.id]);
  if (linked.rows[0]?.employee_id) return Number(linked.rows[0].employee_id);

  const name = String(user.username || '').trim();
  if (!name) return null;
  for (const column of ['employee_id', 'name']) {
    const res = await db.query(
      `SELECT e.id FROM employees e
       WHERE LOWER(TRIM(e.${column}::text)) = LOWER($1)
         AND NOT EXISTS (SELECT 1 FROM users u WHERE u.employee_id = e.id AND u.id <> $2)`,
      [name, user.id]
    );
    if (res.rows.length === 1) return Number(res.rows[0].id);
    if (res.rows.length > 1) return null;
  }
  return null;
}

/** Middleware: req.ownEmployeeId for Employee accounts (null when the account is not linked). */
function withOwnEmployee(db) {
  return async (req, res, next) => {
    if (!isEmployeeRole(req.user)) return next();
    try {
      req.ownEmployeeId = await resolveEmployeeId(db, req.user);
      next();
    } catch (err) {
      console.error('Error resolving the employee of the account:', err.message);
      res.status(500).json({ error: 'Failed to load your employee record' });
    }
  };
}

/**
 * Middleware: an Employee account may use only the listed routes of this router
 * ("METHOD /path", path as in the router, ":x" for a parameter). Other roles are not touched.
 */
function employeeOnly(allowed = []) {
  const rules = allowed.map(a => {
    const [method, path] = a.split(' ');
    return { method, re: new RegExp('^' + path.replace(/:[^/]+/g, '[^/]+') + '/?$') };
  });
  return (req, res, next) => {
    if (!isEmployeeRole(req.user)) return next();
    if (rules.some(r => r.method === req.method && r.re.test(req.path))) return next();
    return res.status(403).json({ error: 'Access denied: employees can only see their own records in My Portal.' });
  };
}

module.exports = { isEmployeeRole, resolveEmployeeId, withOwnEmployee, employeeOnly };
