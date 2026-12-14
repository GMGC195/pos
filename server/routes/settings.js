const express = require('express');
const router = express.Router();
const net = require('net');
const Pusher = require('pusher');
const pool = require('../db');
const { authenticateToken, isAdmin, blockSalaryPayOperator } = require('../middleware/auth');

let pusher = null;
try {
  if (process.env.PUSHER_APP_ID && process.env.PUSHER_KEY && process.env.PUSHER_SECRET && process.env.PUSHER_CLUSTER) {
    pusher = new Pusher({
      appId: process.env.PUSHER_APP_ID,
      key: process.env.PUSHER_KEY,
      secret: process.env.PUSHER_SECRET,
      cluster: process.env.PUSHER_CLUSTER,
      useTLS: true
    });
  }
} catch (err) {
  console.warn('Pusher initialization in settings skipped:', err.message);
}

router.use(blockSalaryPayOperator);

// GET /api/settings - Fetch the current POS settings
router.get('/', authenticateToken, async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM settings ORDER BY id ASC LIMIT 1');
    if (result.rows.length > 0) {
      const data = result.rows[0];
      if (!data.report_emails || (Array.isArray(data.report_emails) && data.report_emails.length === 0)) {
        data.report_emails = ['mr.caffee25@gmail.com'];
      }
      res.json(data);
    } else {
      res.json({ 
        auto_print_enabled: false, 
        printer_ip: '127.0.0.1', 
        low_stock_behavior: 'block',
        report_emails: ['mr.caffee25@gmail.com']
      });
    }
  } catch (err) {
    console.error('Error fetching settings:', err);
    res.status(500).json({ error: 'Failed to fetch settings' });
  }
});

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Normalises the submitted recipient list. Returns { emails } or { error }.
function parseReportEmails(input) {
  let list;
  if (Array.isArray(input)) list = input;
  else if (typeof input === 'string') list = input.split(',');
  else return { error: 'report_emails must be a list of email addresses.' };

  const emails = [];
  for (const raw of list) {
    if (typeof raw !== 'string') return { error: 'Each recipient must be an email address.' };
    const email = raw.trim().toLowerCase();
    if (!email) continue;
    if (!EMAIL_RE.test(email)) return { error: `"${raw.trim()}" is not a valid email address.` };
    if (!emails.includes(email)) emails.push(email);
  }
  if (emails.length === 0) return { error: 'At least one recipient email is required.' };
  return { emails };
}

// smtp_config used to be created only by the one-off migration.js script; databases set up
// without it had no such column, and every settings save failed. Make sure it exists.
let smtpColumnReady = null;
function ensureSmtpConfigColumn() {
  if (!smtpColumnReady) {
    smtpColumnReady = pool
      .query("ALTER TABLE settings ADD COLUMN IF NOT EXISTS smtp_config JSONB DEFAULT '{}'::jsonb")
      .catch(err => { smtpColumnReady = null; throw err; });
  }
  return smtpColumnReady;
}

// PUT /api/settings - Update POS settings. Only the fields sent are changed.
router.put('/', authenticateToken, async (req, res) => {
  const { auto_print_enabled, printer_ip, low_stock_behavior, report_emails, smtp_config } = req.body || {};
  const userRole = (req.user?.role || '').trim().toLowerCase();
  const isAdminRole = userRole === 'admin' || userRole === 'developer';

  // Protect inventory behavior, report email recipient modifications, and SMTP config for admin/developer
  if ((low_stock_behavior !== undefined || report_emails !== undefined || smtp_config !== undefined) && !isAdminRole) {
    return res.status(403).json({ error: 'Admin access required to modify global inventory or report email settings' });
  }

  const fields = {};
  if (auto_print_enabled !== undefined) fields.auto_print_enabled = !!auto_print_enabled;
  if (printer_ip !== undefined) fields.printer_ip = printer_ip;
  if (low_stock_behavior !== undefined) fields.low_stock_behavior = low_stock_behavior;
  if (report_emails !== undefined) {
    const parsed = parseReportEmails(report_emails);
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    fields.report_emails = JSON.stringify(parsed.emails);
  }
  if (smtp_config !== undefined) {
    fields.smtp_config = typeof smtp_config === 'object' ? JSON.stringify(smtp_config) : smtp_config;
  }

  try {
    if (fields.smtp_config !== undefined) await ensureSmtpConfigColumn();

    const check = await pool.query('SELECT id FROM settings ORDER BY id ASC LIMIT 1');
    const columns = Object.keys(fields);
    let result;

    if (check.rows.length > 0) {
      if (columns.length === 0) {
        result = await pool.query('SELECT * FROM settings WHERE id = $1', [check.rows[0].id]);
      } else {
        const sets = columns.map((c, i) => `${c} = $${i + 1}`).join(', ');
        result = await pool.query(
          `UPDATE settings SET ${sets} WHERE id = $${columns.length + 1} RETURNING *`,
          [...columns.map(c => fields[c]), check.rows[0].id]
        );
      }
    } else {
      const row = {
        auto_print_enabled: false,
        printer_ip: '127.0.0.1',
        low_stock_behavior: 'block',
        report_emails: JSON.stringify(['mr.caffee25@gmail.com']),
        ...fields
      };
      const cols = Object.keys(row);
      result = await pool.query(
        `INSERT INTO settings (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING *`,
        cols.map(c => row[c])
      );
    }

    res.json(result.rows[0]);
  } catch (err) {
    console.error('Error updating settings:', err);
    res.status(500).json({ error: `Failed to update settings: ${err.message}` });
  }
});

// POST /api/settings/test-email - Trigger diagnostic test email to verify SMTP / Zoho
router.post('/test-email', authenticateToken, isAdmin, async (req, res) => {
  try {
    const { getRecipientEmails, dispatchEmail } = require('../utils/emailService');
    const recipients = await getRecipientEmails();
    if (!recipients || recipients.length === 0) {
      return res.status(400).json({ error: 'No recipient emails configured in Settings or .env' });
    }

    console.log('[Settings Route] Running test-email dispatch to:', recipients);
    const result = await dispatchEmail({
      to: recipients,
      subject: '🍕 Al Rawaq ERP — Email Service Test',
      html: `
        <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; padding: 24px; border: 1px solid #e2e8f0; border-radius: 8px; max-width: 560px; margin: 0 auto; background: #ffffff;">
          <h2 style="color: #103C43; margin-top: 0;">Al Rawaq Restaurant ERP</h2>
          <p style="font-size: 15px; color: #334155; line-height: 1.5;">
            ✅ <strong>Email Service Verification Successful</strong><br/>
            Your email notification service (Zoho / SMTP / Resend) is configured correctly and functioning.
          </p>
          <div style="background: #f8fafc; border-left: 4px solid #10b981; padding: 12px 16px; margin: 16px 0; font-size: 13px;">
            <strong>Test Timestamp:</strong> ${new Date().toLocaleString('en-US', { timeZone: 'Asia/Riyadh' })} (KSA)<br/>
            <strong>Recipients:</strong> ${recipients.join(', ')}
          </div>
          <p style="font-size: 12px; color: #94a3b8; margin-bottom: 0;">
            Sent automatically from Al Rawaq Restaurant ERP System.
          </p>
        </div>
      `,
      text: `Al Rawaq ERP Email Service Test. Verification successful. Sent at ${new Date().toISOString()}`
    });

    if (result.success) {
      res.json({
        success: true,
        message: `Test email sent successfully via ${result.provider}!`,
        provider: result.provider,
        recipients,
        messageId: result.messageId
      });
    } else {
      res.status(500).json({
        success: false,
        error: result.error || 'Failed to dispatch test email',
        recipients
      });
    }
  } catch (err) {
    console.error('[Settings Route] Unexpected error in test-email:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/settings/salary-permissions - List all Salary Pay Operator users & their configured permissions
router.get('/salary-permissions', authenticateToken, isAdmin, async (req, res) => {
  try {
    const usersRes = await pool.query(`
      SELECT 
        u.id, 
        u.username, 
        COALESCE(e.name, u.username) as name,
        u.email, 
        u.role, 
        u.branch,
        COALESCE(spp.permission_type, 'pay_now') as permission_type,
        COALESCE(spp.allowed_months, '[]'::jsonb) as allowed_months,
        COALESCE(spp.allowed_view_months, spp.allowed_months, '[]'::jsonb) as allowed_view_months,
        COALESCE(spp.allowed_pay_months, CASE WHEN spp.permission_type = 'pay_now' THEN spp.allowed_months ELSE '[]'::jsonb END, '[]'::jsonb) as allowed_pay_months,
        spp.updated_at,
        spp.updated_by
      FROM users u
      LEFT JOIN employees e ON (e.id::text = u.employee_id::text OR e.employee_id = u.employee_id::text)
      LEFT JOIN salary_payable_permissions spp ON spp.user_id = u.id
      WHERE LOWER(u.role) = 'salary pay operator'
      ORDER BY u.id ASC
    `);

    // Generate recent 12 months list for convenience
    const availableMonths = [];
    const now = new Date();
    for (let i = -1; i < 12; i++) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const mStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      availableMonths.push(mStr);
    }

    res.json({
      users: usersRes.rows,
      available_months: availableMonths
    });
  } catch (err) {
    console.error('Error fetching salary permissions:', err);
    res.status(500).json({ error: 'Failed to fetch salary permissions' });
  }
});

// PUT /api/settings/salary-permissions/:userId - Update a Salary Pay Operator user's permission settings
router.put('/salary-permissions/:userId', authenticateToken, isAdmin, async (req, res) => {
  const { userId } = req.params;
  const { permission_type, allowed_months, allowed_view_months, allowed_pay_months } = req.body;

  const validPermission = (permission_type === 'view_only') ? 'view_only' : 'pay_now';
  const filterMonths = (arr) => Array.isArray(arr) ? arr.filter(m => /^\d{4}-\d{2}$/.test(m)) : [];

  let viewArr = filterMonths(allowed_view_months);
  let payArr = filterMonths(allowed_pay_months);
  const legacyArr = filterMonths(allowed_months);

  if (viewArr.length === 0 && legacyArr.length > 0) viewArr = legacyArr;
  if (payArr.length === 0 && validPermission === 'pay_now' && legacyArr.length > 0) payArr = legacyArr;

  const validViewMonths = JSON.stringify(viewArr);
  const validPayMonths = JSON.stringify(payArr);
  const validLegacyMonths = JSON.stringify(viewArr);
  const updatedBy = req.user?.username || req.user?.name || 'Admin';

  try {
    const userCheck = await pool.query('SELECT id, username, role FROM users WHERE id = $1', [userId]);
    if (userCheck.rows.length === 0) {
      return res.status(404).json({ error: 'User not found' });
    }

    const result = await pool.query(`
      INSERT INTO salary_payable_permissions (
        user_id, permission_type, allowed_months, allowed_view_months, allowed_pay_months, updated_at, updated_by
      )
      VALUES ($1, $2, $3::jsonb, $4::jsonb, $5::jsonb, NOW(), $6)
      ON CONFLICT (user_id) DO UPDATE SET
        permission_type = EXCLUDED.permission_type,
        allowed_months = EXCLUDED.allowed_months,
        allowed_view_months = EXCLUDED.allowed_view_months,
        allowed_pay_months = EXCLUDED.allowed_pay_months,
        updated_at = NOW(),
        updated_by = EXCLUDED.updated_by
      RETURNING *
    `, [userId, validPermission, validLegacyMonths, validViewMonths, validPayMonths, updatedBy]);

    res.json({
      message: 'Salary payable user permissions updated successfully',
      permission: result.rows[0]
    });
  } catch (err) {
    console.error('Error updating salary permissions:', err);
    res.status(500).json({ error: 'Failed to update salary permissions' });
  }
});

// POST /api/settings/test-print - Send test kitchen receipt to verify printer connectivity
router.post('/test-print', authenticateToken, async (req, res) => {
  try {
    const { printerIp: reqIp, printerPort: reqPort, branchId: reqBranch } = req.body;
    const settingsRes = await pool.query('SELECT auto_print_enabled, printer_ip FROM settings ORDER BY id ASC LIMIT 1');
    const dbPrinterIp = settingsRes.rows.length > 0 && settingsRes.rows[0].printer_ip ? settingsRes.rows[0].printer_ip : '127.0.0.1';
    const printerIp = reqIp || dbPrinterIp;
    const printerPort = parseInt(reqPort || 9100);
    const branchNumber = String(reqBranch || req.user?.branch || '1').replace(/\D/g, '') || '1';
    const channelName = `branch-${branchNumber}-orders`;

    const ESC = '\x1B';
    const GS = '\x1D';
    const INIT = ESC + '@';
    const SELECT_FONT_A = ESC + 'M' + '\x00';
    const SET_LINE_SPACING = ESC + '3' + '\x26';
    const BOLD_ON = ESC + 'E' + '\x01';
    const BOLD_OFF = ESC + 'E' + '\x00';
    const CENTER = ESC + 'a' + '\x01';
    const LEFT = ESC + 'a' + '\x00';
    const TEXT_NORMAL = GS + '!' + '\x00';
    const TEXT_DOUBLE = GS + '!' + '\x11';
    const CUT = GS + 'V' + '\x41' + '\x03';
    const LF = '\n';
    const LINE_WIDTH = 42;

    const rightAlign = (leftStr, rightStr, width = LINE_WIDTH) => {
      const left = String(leftStr || '');
      const right = String(rightStr || '');
      const space = Math.max(1, width - (left.length + right.length));
      return left + ' '.repeat(space) + right;
    };

    let ticket = INIT + SELECT_FONT_A + SET_LINE_SPACING;
    ticket += CENTER + BOLD_ON + TEXT_DOUBLE + `B${branchNumber} - KITCHEN TEST` + TEXT_NORMAL + BOLD_OFF + LF;
    ticket += CENTER + 'Printer Hardware Diagnostic Slip' + LF;
    ticket += '='.repeat(LINE_WIDTH) + LF;

    ticket += LEFT;
    ticket += rightAlign('Order Type:', 'Dine-In (TEST)') + LF;
    ticket += rightAlign('Table:', 'T-01') + LF;
    ticket += rightAlign('Server / User:', req.user?.username || 'Admin') + LF;
    ticket += rightAlign('Target Printer:', `${printerIp}:${printerPort}`) + LF;
    ticket += rightAlign('Date & Time:', new Date().toLocaleString()) + LF;
    ticket += '-'.repeat(LINE_WIDTH) + LF;

    ticket += BOLD_ON + 'QTY  ITEM                         PRICE' + BOLD_OFF + LF;
    ticket += '-'.repeat(LINE_WIDTH) + LF;
    ticket += rightAlign('1x   Special Pizza (Large)', 'SAR 35.00') + LF;
    ticket += rightAlign('2x   Fresh Soft Drink', 'SAR 10.00') + LF;
    ticket += '-'.repeat(LINE_WIDTH) + LF;

    ticket += BOLD_ON + rightAlign('TOTAL AMOUNT:', 'SAR 45.00') + BOLD_OFF + LF;
    ticket += '='.repeat(LINE_WIDTH) + LF;
    ticket += CENTER + 'PRINTER STATUS: OK / VERIFIED' + LF;
    ticket += LF + LF + LF + LF + CUT;

    const rawBuffer = Buffer.from(ticket, 'latin1');
    const base64EscPos = rawBuffer.toString('base64');

    const payload = {
      orderId: 'TEST-999',
      orderNumber: 'TEST-999',
      branchId: parseInt(branchNumber),
      waiterName: req.user?.username || 'Staff',
      tableName: 'Table T-01',
      orderType: 'Dine-In (Test)',
      printerIp: printerIp,
      printerPort: printerPort,
      rawEscPos: base64EscPos,
      subtotal: 45,
      total: 45,
      items: [
        { name: 'Special Pizza (Large)', qty: 1, amount: 35 },
        { name: 'Fresh Soft Drink', qty: 2, amount: 5 }
      ]
    };

    let dispatchedPusher = false;
    let pusherError = null;

    if (pusher) {
      try {
        await pusher.trigger(channelName, 'print-kitchen-ticket', payload);
        dispatchedPusher = true;
      } catch (pErr) {
        pusherError = pErr.message;
      }
    }

    let tcpSuccess = false;
    try {
      await new Promise((resolve) => {
        const socket = new net.Socket();
        socket.setTimeout(2500);
        socket.connect(printerPort, printerIp, () => {
          socket.write(rawBuffer, (wErr) => {
            if (!wErr) tcpSuccess = true;
            socket.end();
            resolve();
          });
        });
        socket.on('error', () => { socket.destroy(); resolve(); });
        socket.on('timeout', () => { socket.destroy(); resolve(); });
      });
    } catch (e) {}

    if (!dispatchedPusher && !tcpSuccess) {
      return res.status(500).json({ 
        error: pusherError || 'Could not connect to printer at ' + printerIp + ':' + printerPort + '. Please ensure printer or print agent is active.' 
      });
    }

    return res.json({
      success: true,
      message: 'Test kitchen receipt sent to printer successfully!',
      target: `${printerIp}:${printerPort}`,
      channel: channelName,
      tcpDirect: tcpSuccess,
      pusherDispatched: dispatchedPusher
    });
  } catch (err) {
    console.error('Error in /test-print:', err);
    res.status(500).json({ error: err.message || 'Failed to send test print' });
  }
});

module.exports = router;
