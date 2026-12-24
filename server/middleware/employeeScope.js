// Employee accounts see only their own records.
//
// The routes of Employees, Attendance, Payroll and Khata were written for the staff who
// manage them; most only check that the user is signed in. Mounted in front of them, this
// keeps an Employee account to the few routes that My Portal and My Attendance use, and to
// its own employee on those. Other roles pass through unchanged.
const jwt = require('jsonwebtoken');
const pool = require('../db');
const { isEmployeeRole, resolveEmployeeId, employeeOnly } = require('../utils/employeeIdentity');

// The routes authenticate the token themselves; this only reads who it is.
function peekUser(req, res, next) {
  if (req.user) return next();
  const token = (req.headers.authorization || '').split(' ')[1];
  if (!token) return next();
  jwt.verify(token, process.env.JWT_SECRET || 'fallback_secret', (err, user) => {
    if (!err) req.user = user;
    next();
  });
}

// Attendance actions that name an employee: an Employee may only name itself.
const SELF_ACTIONS = new Set(['/check-in', '/check-out', '/toggle-break']);
async function ownEmployeeOnly(req, res, next) {
  if (!isEmployeeRole(req.user)) return next();
  try {
    req.ownEmployeeId = await resolveEmployeeId(pool, req.user);
    if (req.method === 'POST' && SELF_ACTIONS.has(req.path.replace(/\/$/, ''))) {
      if (!req.ownEmployeeId || Number(req.body?.employee_id) !== req.ownEmployeeId) {
        return res.status(403).json({ error: 'You can only record your own attendance.' });
      }
    }
    next();
  } catch (err) {
    console.error('Error resolving the employee of the account:', err.message);
    res.status(500).json({ error: 'Failed to load your employee record' });
  }
}

const employeeScope = {
  attendance: [peekUser, employeeOnly([
    'GET /today', 'GET /notifications', 'GET /personal-stats', 'GET /edit-requests', 'POST /edit-requests',
    'POST /check-in', 'POST /check-out', 'POST /toggle-break'
  ]), ownEmployeeOnly],
  employees: [peekUser, employeeOnly(['GET /working-hours/list'])],
  payroll: [peekUser, employeeOnly([])],
  credit: [peekUser, employeeOnly([])],
};

module.exports = { employeeScope, peekUser };
