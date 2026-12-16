// Reading pictures of item lists and purchase invoices with Google Cloud Vision.
//   GET  /api/store/ocr        is it set up, and how many pages were read this month
//   POST /api/store/ocr/page   one picture (field "file") → its words; this is the paid call
//   POST /api/store/ocr/read   { kind: 'items' | 'invoice', pages } → rows to check; saves nothing
//
// GOOGLE_VISION_API_KEY is the key. PDF files are turned into pictures by the browser, because
// Vision does not take PDF files with an API key. Google's free quota is 1,000 pages a month, so
// the app stops there; STORE_OCR_MONTHLY_PAGES allows more (Google then charges for them).
const express = require('express');
const crypto = require('crypto');
const multer = require('multer');
const pool = require('../../db');
const { requireStoreRoles, getSaudiTodayAndYesterday, getUserAllowedBranches, getRole, isFullAccessRole } = require('../../middleware/storeAuth');
const { fileType } = require('./purchaseFiles');
const { wordsOfVision, readRows, invoiceFacts, matchVendor, matchItem } = require('./ocrParse');
const { findUnit } = require('./itemImport');
const { unitList } = require('./itemRecords');

const router = express.Router();
const USERS = requireStoreRoles(['admin', 'developer', 'store man', 'data entry']);
const MAX_MB = 7; // Google takes 10 MB per request and the picture grows by a third on the way
const MAX_PAGES = 30;
const TIMEOUT_MS = 45000;
const USAGE_KEY = 'ocr_usage';

const limitOf = () => {
  const n = parseInt(process.env.STORE_OCR_MONTHLY_PAGES, 10);
  return Number.isFinite(n) && n >= 0 ? n : 1000;
};
const monthNow = () => getSaudiTodayAndYesterday().today.slice(0, 7);

async function usage() {
  const value = (await pool.query('SELECT value FROM store_settings WHERE key = $1', [USAGE_KEY])).rows[0]?.value;
  return { ready: !!process.env.GOOGLE_VISION_API_KEY, used: value?.month === monthNow() ? value.pages : 0, limit: limitOf(), max_pages: MAX_PAGES };
}

// Count a page before it is sent, so two users cannot pass the limit together. false = no page left.
async function takePage() {
  if (limitOf() < 1) return false;
  const res = await pool.query(`
    INSERT INTO store_settings (key, value, description)
    VALUES ($1, jsonb_build_object('month', $2::text, 'pages', 1), 'Pages read with Google Vision this month')
    ON CONFLICT (key) DO UPDATE SET updated_at = NOW(), value = jsonb_build_object('month', $2::text, 'pages',
      CASE WHEN store_settings.value->>'month' = $2::text THEN (store_settings.value->>'pages')::int + 1 ELSE 1 END)
    WHERE store_settings.value->>'month' <> $2::text OR (store_settings.value->>'pages')::int < $3::int
    RETURNING key`, [USAGE_KEY, monthNow(), limitOf()]);
  return res.rows.length > 0;
}
const returnPage = () => pool.query(`
  UPDATE store_settings SET value = jsonb_set(value, '{pages}', to_jsonb(GREATEST(0, (value->>'pages')::int - 1)))
  WHERE key = $1 AND value->>'month' = $2`, [USAGE_KEY, monthNow()]).catch(err => console.error('OCR page could not be returned:', err.message));

const failure = (message, status = 502) => Object.assign(new Error(message), { status });

async function askVision(buffer) {
  let res;
  try {
    res = await fetch(process.env.STORE_OCR_URL || 'https://vision.googleapis.com/v1/images:annotate', {
      method: 'POST',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': process.env.GOOGLE_VISION_API_KEY },
      body: JSON.stringify({ requests: [{ image: { content: buffer.toString('base64') }, features: [{ type: 'DOCUMENT_TEXT_DETECTION' }] }] })
    });
  } catch (err) {
    throw failure(err.name === 'TimeoutError' ? 'Google Vision did not answer in time. Try again.'
      : 'Google Vision could not be reached. Check the internet connection and try again.');
  }
  const body = await res.json().catch(() => ({}));
  const error = body.error || body.responses?.[0]?.error;
  if (!res.ok || error) {
    console.error('Google Vision error:', res.status, error?.status || error?.code, error?.message);
    if (res.status === 429) throw failure('Google Vision is busy. Wait a moment and try again.');
    if ([400, 401, 403].includes(res.status)) throw failure('Google Vision refused the request. An Admin must check the key, the enabled Vision API and the billing account in Google Cloud.');
    throw failure('Google Vision could not read this picture. Try a sharper picture.');
  }
  return wordsOfVision(body.responses?.[0]?.fullTextAnnotation);
}

// The same picture sent again (a retry, the page opened twice) is not paid twice.
const seen = new Map();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_MB * 1024 * 1024, files: 1 } }).single('file');
const receive = (req, res, next) => upload(req, res, (err) => (err
  ? res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? `A picture can be at most ${MAX_MB} MB` : 'The picture could not be received' })
  : next()));

router.get('/', USERS, async (req, res) => {
  try {
    res.json(await usage());
  } catch (err) {
    console.error('Error reading the OCR usage:', err);
    res.status(500).json({ error: 'The scan settings could not be read' });
  }
});

router.post('/page', USERS, receive, async (req, res) => {
  if (!process.env.GOOGLE_VISION_API_KEY) return res.status(503).json({ error: 'Scanning is not set up yet: GOOGLE_VISION_API_KEY is missing on the server.' });
  const type = req.file && fileType(req.file.buffer);
  if (!type || type.mime === 'application/pdf') return res.status(400).json({ error: 'Only JPG, PNG and WEBP pictures can be read' });
  const hash = crypto.createHash('sha256').update(req.file.buffer).digest('hex');
  if (seen.has(hash)) return res.json({ words: seen.get(hash) });
  let counted = false;
  try {
    counted = await takePage();
    if (!counted) return res.status(429).json({ error: `The limit of ${limitOf()} scanned pages for this month is reached. Enter the items by hand, or ask an Admin to raise the limit.` });
    const words = await askVision(req.file.buffer);
    if (seen.size >= 60) seen.delete(seen.keys().next().value);
    seen.set(hash, words);
    return res.json({ words });
  } catch (err) {
    if (counted) await returnPage();
    if (!err.status) console.error('Error reading a picture:', err);
    return res.status(err.status || 500).json({ error: err.status ? err.message : 'The picture could not be read' });
  }
});

const isWord = (w) => w && typeof w.text === 'string' && ['x0', 'x1', 'y0', 'y1', 'conf'].every(k => Number.isFinite(w[k]));

router.post('/read', USERS, async (req, res) => {
  const { kind, pages } = req.body || {};
  if (!['items', 'invoice'].includes(kind)) return res.status(400).json({ error: 'Unknown kind of document' });
  if (kind === 'items' && !isFullAccessRole(getRole(req))) return res.status(403).json({ error: 'Only an Admin or Developer can import items' });
  if (!Array.isArray(pages) || pages.length === 0 || pages.length > MAX_PAGES
    || !pages.every(p => Array.isArray(p?.words) && p.words.length <= 5000 && p.words.every(isWord))) {
    return res.status(400).json({ error: `Send 1 to ${MAX_PAGES} pages` });
  }
  try {
    const { rows, unused } = readRows(pages, kind);
    const items = (await pool.query(`
      SELECT si.id, si.item_code, si.name, si.urdu_name, si.arabic_name, c.name AS category
      FROM store_items si LEFT JOIN store_categories c ON c.id = si.category_id WHERE si.status = 'Active' ORDER BY si.id`)).rows;
    const units = await unitList(pool);
    const code = (text) => (text ? findUnit(units, text)?.short_code || '' : '');
    const matched = rows.map(r => {
      const match = matchItem(r, items);
      // A suggestion only: the category of the most similar saved item
      const like = items.find(i => i.id === (match.item_id || match.similar[0]));
      return { ...r, ...match, unit_code: code(r.unit), secondary_code: code(r.secondary_unit), category_suggestion: (!r.category && like?.category) || '' };
    });
    if (kind === 'items') return res.json({ rows: matched, unused });
    const { text, ...invoice } = invoiceFacts(pages, getSaudiTodayAndYesterday().today);
    const allowed = getUserAllowedBranches(req.user);
    const vendors = (await pool.query("SELECT id, name, phone, tax_number, branches FROM store_vendors WHERE status = 'Active'")).rows
      .filter(v => allowed === null || !Array.isArray(v.branches) || v.branches.some(b => allowed.includes(b)));
    const vendor = matchVendor(text, vendors);
    return res.json({ rows: matched, unused, invoice: { ...invoice, vendor_id: vendor?.id || null, vendor_name: vendor?.name || null } });
  } catch (err) {
    console.error('Error reading the rows of a scan:', err);
    return res.status(500).json({ error: 'The text was read, but no rows could be made from it' });
  }
});

module.exports = router;
