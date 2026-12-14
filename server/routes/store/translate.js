// POST /api/store/translate — item name in English, Urdu or Arabic → the other two.
//
// Provider:
//  - GOOGLE_TRANSLATE_API_KEY set: Google Cloud Translation (Basic, v2). Paid per character
//    (first 500,000 characters a month free; then about USD 20 per million). Item names are
//    short, so a typical shop stays inside the free tier.
//  - otherwise: MyMemory public API (free, no key; limited to about 5,000 characters a day
//    per server IP, 50,000 when MYMEMORY_EMAIL is set). Quality is lower for Urdu.
// Results are cached in memory, so the same name is never translated twice per server run.
const express = require('express');
const router = express.Router();
const { authenticateToken } = require('../../middleware/auth');
const { requireStoreRoles } = require('../../middleware/storeAuth');

const LANGS = ['en', 'ur', 'ar'];
const cache = new Map(); // `${source}|${target}|${text}` -> translation
const CACHE_MAX = 2000;
const TIMEOUT_MS = 8000;

function remember(key, value) {
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
  cache.set(key, value);
}

async function fetchJson(url, options = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const r = await fetch(url, { ...options, signal: ctrl.signal });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) {
      const msg = body?.error?.message || body?.responseDetails || `HTTP ${r.status}`;
      throw new Error(msg);
    }
    return body;
  } finally {
    clearTimeout(timer);
  }
}

async function translateGoogle(text, source, target, key) {
  const body = await fetchJson(`https://translation.googleapis.com/language/translate/v2?key=${encodeURIComponent(key)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ q: text, source, target, format: 'text' })
  });
  const out = body?.data?.translations?.[0]?.translatedText;
  if (!out) throw new Error('Empty translation');
  return out;
}

async function translateMyMemory(text, source, target) {
  const params = new URLSearchParams({ q: text, langpair: `${source}|${target}` });
  if (process.env.MYMEMORY_EMAIL) params.set('de', process.env.MYMEMORY_EMAIL);
  const body = await fetchJson(`https://api.mymemory.translated.net/get?${params}`);
  if (Number(body?.responseStatus) !== 200) throw new Error(body?.responseDetails || 'Translation failed');
  const out = body?.responseData?.translatedText;
  if (!out || /MYMEMORY WARNING|QUERY LENGTH LIMIT/i.test(out)) throw new Error(out || 'Empty translation');
  return out;
}

async function translateOne(text, source, target) {
  const key = `${source}|${target}|${text}`;
  if (cache.has(key)) return cache.get(key);
  const googleKey = process.env.GOOGLE_TRANSLATE_API_KEY;
  const out = googleKey
    ? await translateGoogle(text, source, target, googleKey)
    : await translateMyMemory(text, source, target);
  remember(key, out);
  return out;
}

router.post('/', authenticateToken, requireStoreRoles(['admin', 'developer']), async (req, res) => {
  const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
  const source = String(req.body?.source || '').toLowerCase();
  if (!text) return res.status(400).json({ error: 'Text to translate is required.' });
  if (text.length > 200) return res.status(400).json({ error: 'Item names longer than 200 characters are not translated.' });
  if (!LANGS.includes(source)) return res.status(400).json({ error: 'Source language must be en, ur or ar.' });

  const targets = (Array.isArray(req.body?.targets) ? req.body.targets : LANGS)
    .map(t => String(t).toLowerCase())
    .filter(t => LANGS.includes(t) && t !== source);

  const translations = { [source]: text };
  const errors = {};
  await Promise.all(targets.map(async (t) => {
    try {
      translations[t] = await translateOne(text, source, t);
    } catch (err) {
      errors[t] = err.name === 'AbortError' ? 'Translation service timed out' : err.message;
    }
  }));

  const provider = process.env.GOOGLE_TRANSLATE_API_KEY ? 'google' : 'mymemory';
  if (Object.keys(errors).length === targets.length && targets.length > 0) {
    return res.status(502).json({ error: 'Automatic translation is unavailable right now; you can type the names manually.', details: errors, provider });
  }
  res.json({ translations, errors, provider });
});

module.exports = router;
