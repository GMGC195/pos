// Invoice pictures and PDFs of a purchase. The files are kept in server/uploads/store-invoices
// and are only sent to signed-in users who may open the purchase.
const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const pool = require('../../db');
const { requireStoreRoles, enforceBranchAccess, isTodayOrYesterday, isOperationalStoreRole, getRole } = require('../../middleware/storeAuth');
const { recordActivityLog } = require('../activityLogs');

const router = express.Router();
const DIR = process.env.STORE_INVOICE_DIR || path.join(__dirname, '../../uploads/store-invoices');
const MAX_MB = 10;
const MAX_FILES = 10;
const VIEW = requireStoreRoles(['admin', 'developer', 'management', 'store man', 'data entry']);
const EDIT = requireStoreRoles(['admin', 'developer', 'store man', 'data entry']);
const userOf = (req) => req.user?.username || req.user?.name || 'Store Staff';

// The type comes from the file's first bytes, never from its name
function fileType(b) {
  const text = (from, to) => b.subarray(from, to).toString('latin1');
  if (text(0, 4) === '%PDF') return { mime: 'application/pdf', ext: '.pdf' };
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { mime: 'image/jpeg', ext: '.jpg' };
  if (b[0] === 0x89 && text(1, 4) === 'PNG') return { mime: 'image/png', ext: '.png' };
  if (text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP') return { mime: 'image/webp', ext: '.webp' };
  return null;
}

async function attachmentsOf(db, purchaseId) {
  const res = await db.query(`
    SELECT id, purchase_id, file_name, stored_name, mime_type, size_bytes, uploaded_by_name, created_at
    FROM store_purchase_attachments WHERE purchase_id = $1 ORDER BY id ASC
  `, [purchaseId]);
  return res.rows;
}

function removeFiles(storedNames) {
  for (const name of storedNames) {
    fs.promises.unlink(path.join(DIR, path.basename(name))).catch(err => {
      if (err.code !== 'ENOENT') console.error('Could not remove an invoice file:', err.message);
    });
  }
}

const uploadFiles = multer({
  storage: multer.memoryStorage(), limits: { fileSize: MAX_MB * 1024 * 1024, files: MAX_FILES }
}).array('files', MAX_FILES);
const receiveFiles = (req, res, next) => uploadFiles(req, res, (err) => {
  if (!err) return next();
  if (err.code === 'LIMIT_FILE_SIZE') return res.status(400).json({ error: `A file can be at most ${MAX_MB} MB` });
  if (err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE') {
    return res.status(400).json({ error: `Add at most ${MAX_FILES} files at a time` });
  }
  return res.status(400).json({ error: 'The files could not be read' });
});

const FIND_PURCHASE = 'SELECT id, purchase_number, branch, store_id FROM store_purchases WHERE id = $1';
const FIND_FILE = `
  SELECT pa.*, p.branch, p.store_id, p.purchase_number, to_char(pa.created_at AT TIME ZONE 'Asia/Riyadh', 'YYYY-MM-DD') AS added_on
  FROM store_purchase_attachments pa JOIN store_purchases p ON p.id = pa.purchase_id WHERE pa.id = $1`;

// Puts the purchase or file on req.found when it exists and the user may use its branch.
const find = (sql, param) => async (req, res, next) => {
  try {
    const id = parseInt(req.params[param], 10);
    const row = Number.isFinite(id) ? (await pool.query(sql, [id])).rows[0] : null;
    if (!row) return res.status(404).json({ error: param === 'id' ? 'Purchase not found' : 'File not found' });
    const access = await enforceBranchAccess(req, res, { branch: row.branch, store_id: row.store_id });
    if (!access.ok) return undefined;
    req.found = row;
    return next();
  } catch (err) {
    console.error('Error opening a purchase file:', err);
    return res.status(500).json({ error: 'The file could not be opened' });
  }
};

// POST /api/store/purchases/:id/attachments (multipart, field "files")
router.post('/:id/attachments', EDIT, find(FIND_PURCHASE, 'id'), receiveFiles, async (req, res) => {
  const files = (req.files || []).map(f => ({ ...f, type: fileType(f.buffer) }));
  if (files.length === 0) return res.status(400).json({ error: 'Choose a picture or a PDF' });
  if (files.some(f => !f.type)) return res.status(400).json({ error: 'Only pictures (JPG, PNG, WEBP) and PDF files can be added' });
  const purchase = req.found;
  const written = [];
  let client;
  try {
    await fs.promises.mkdir(DIR, { recursive: true });
    client = await pool.connect();
    await client.query('BEGIN');
    for (const f of files) {
      const stored = `${purchase.id}-${crypto.randomUUID()}${f.type.ext}`;
      written.push(stored);
      await fs.promises.writeFile(path.join(DIR, stored), f.buffer);
      // The upload library reads the UTF-8 file name as latin1
      const name = path.basename(Buffer.from(f.originalname || '', 'latin1').toString('utf8')).slice(-200) || `invoice${f.type.ext}`;
      await client.query(`
        INSERT INTO store_purchase_attachments (purchase_id, file_name, stored_name, mime_type, size_bytes, uploaded_by_name)
        VALUES ($1, $2, $3, $4, $5, $6)
      `, [purchase.id, name, stored, f.type.mime, f.size, userOf(req)]);
    }
    await recordActivityLog(client, {
      module: 'Store', action: 'PURCHASE_FILES_ADDED', entity_id: purchase.id, entity_name: purchase.purchase_number,
      description: `Added ${files.length} invoice file(s) to ${purchase.purchase_number}`, performed_by: userOf(req), branch: purchase.branch
    });
    await client.query('COMMIT');
    return res.status(201).json({ success: true, attachments: await attachmentsOf(client, purchase.id) });
  } catch (err) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    removeFiles(written);
    console.error('Error saving invoice files:', err);
    return res.status(500).json({ error: 'The invoice files could not be saved' });
  } finally {
    if (client) client.release();
  }
});

// GET /api/store/purchases/attachments/:fileId
router.get('/attachments/:fileId', VIEW, find(FIND_FILE, 'fileId'), (req, res) => {
  const full = path.join(DIR, path.basename(req.found.stored_name));
  if (!fs.existsSync(full)) return res.status(404).json({ error: 'This file is no longer on the server' });
  res.setHeader('Content-Type', req.found.mime_type);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(req.found.file_name)}`);
  return fs.createReadStream(full).on('error', () => res.destroy()).pipe(res);
});

// DELETE /api/store/purchases/attachments/:fileId
router.delete('/attachments/:fileId', EDIT, find(FIND_FILE, 'fileId'), async (req, res) => {
  const file = req.found;
  if (isOperationalStoreRole(getRole(req)) && !isTodayOrYesterday(file.added_on)) {
    return res.status(403).json({ error: 'Files older than yesterday can only be removed by an Admin.' });
  }
  try {
    await pool.query('DELETE FROM store_purchase_attachments WHERE id = $1', [file.id]);
    removeFiles([file.stored_name]);
    await recordActivityLog(pool, {
      module: 'Store', action: 'PURCHASE_FILE_DELETED', entity_id: file.purchase_id, entity_name: file.purchase_number,
      description: `Removed the invoice file ${file.file_name} from ${file.purchase_number}`, performed_by: userOf(req), branch: file.branch
    });
    return res.json({ success: true, message: 'File removed', attachments: await attachmentsOf(pool, file.purchase_id) });
  } catch (err) {
    console.error('Error removing an invoice file:', err);
    return res.status(500).json({ error: 'The file could not be removed' });
  }
});

module.exports = { router, attachmentsOf, removeFiles, fileType };
