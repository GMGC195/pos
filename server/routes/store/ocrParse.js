// From recognised words to item and invoice rows. Nothing is guessed: a value that is missing,
// hard to read or does not fit stays empty or is reported in `unclear` / `problems`.
const { r2, r4 } = require('./stockMath');
const { nameKey, codeKey } = require('./itemRecords');
const { languageOf, readNumber, clean } = require('./itemImport');

const UNCLEAR_BELOW = 0.6; // confidence of the recognition, 0 to 1
const VAT = 1.15;

// ---------------------------------------------------------------------------------------------
// Words of a Google Vision answer: { text, conf, x0, y0, x1, y1 }, turned upright
// ---------------------------------------------------------------------------------------------
function wordsOfVision(annotation) {
  const words = [];
  for (const page of annotation?.pages || []) for (const block of page.blocks || []) for (const par of block.paragraphs || []) {
    let glued = null; // "12" "." "50" without spaces between them are one word
    for (const w of par.words || []) {
      const symbols = w.symbols || [];
      const text = symbols.map(s => s.text || '').join('');
      const box = (w.boundingBox?.vertices?.length ? w.boundingBox.vertices : w.boundingBox?.normalizedVertices || [])
        .map(v => [Number(v.x) || 0, Number(v.y) || 0]);
      if (!text || box.length < 4) { glued = null; continue; }
      const conf = typeof w.confidence === 'number' ? w.confidence : 1;
      if (glued && /^[\d.,٠-٩۰-۹٫٬/-]+$/.test(glued.text + text)) {
        glued.text += text;
        glued.conf = Math.min(glued.conf, conf);
        glued.points.push(...box);
      } else {
        glued = { text, conf, points: [...box], dir: [box[1][0] - box[0][0], box[1][1] - box[0][1]] };
        words.push(glued);
      }
      if (symbols[symbols.length - 1]?.property?.detectedBreak) glued = null;
    }
  }
  // The first corner is always the top left of the readable text, so the first edge gives the
  // direction of the text: a sideways or tilted photo is turned back.
  const long = words.filter(w => w.text.length >= 3);
  const [dx, dy] = (long.length ? long : words).reduce((s, w) => [s[0] + w.dir[0], s[1] + w.dir[1]], [0, 0]);
  const angle = Math.atan2(dy, dx);
  const [cos, sin] = [Math.cos(-angle), Math.sin(-angle)];
  const round = (n) => Math.round(n * 10) / 10;
  return words.map(({ text, conf, points }) => {
    const turned = points.map(([x, y]) => [x * cos - y * sin, x * sin + y * cos]);
    const xs = turned.map(p => p[0]);
    const ys = turned.map(p => p[1]);
    return {
      text, conf: Math.round(conf * 100) / 100,
      x0: round(Math.min(...xs)), x1: round(Math.max(...xs)), y0: round(Math.min(...ys)), y1: round(Math.max(...ys))
    };
  });
}

// ---------------------------------------------------------------------------------------------
// Lines and cells
// ---------------------------------------------------------------------------------------------
const height = (w) => Math.max(1, w.y1 - w.y0);
const isArabic = (t) => ['ar', 'ur'].includes(languageOf(t));

function linesOf(words) {
  const lines = [];
  for (const w of [...words].sort((a, b) => (a.y0 + a.y1) - (b.y0 + b.y1))) {
    const mid = (w.y0 + w.y1) / 2;
    const line = lines.slice(-4).find(l => Math.abs(l.mid - mid) < 0.5 * Math.min(l.h, height(w)) + 0.1 * l.h);
    if (line) {
      line.words.push(w);
      line.mid += (mid - line.mid) / line.words.length;
      line.h += (height(w) - line.h) / line.words.length;
    } else lines.push({ mid, h: height(w), words: [w] });
  }
  return lines.sort((a, b) => a.mid - b.mid).map(l => ({ mid: l.mid, h: l.h, cells: cellsOf(l) }));
}

// "12,50" is a decimal comma on an invoice; currency signs are left out.
function amount(text) {
  let t = clean(text).replace(/SAR|S\.?R\.?|ر\.?\s?س\.?|ريال|﷼|⃁/gi, '').replace(/%$/, '').trim();
  if (/^[\d٠-٩۰-۹]+[,٬][\d٠-٩۰-۹]{1,2}$/.test(t)) t = t.replace(/[,٬]/, '.');
  const n = t === '' ? null : readNumber(t);
  return n === null || Number.isNaN(n) ? null : n;
}

// In reading order: Arabic words from right to left, the rest from left to right.
const joined = (words) => (words.some(w => isArabic(w.text)) ? [...words].sort((a, b) => b.x0 - a.x0) : words).map(w => w.text).join(' ');

function cellsOf(line) {
  const cells = [];
  for (const w of [...line.words].sort((a, b) => a.x0 - b.x0)) {
    const last = cells[cells.length - 1];
    const bothNumbers = last && amount(last.words[last.words.length - 1].text) !== null && amount(w.text) !== null;
    if (last && !bothNumbers && w.x0 - last.x1 <= 0.8 * line.h) {
      last.words.push(w);
      last.x1 = Math.max(last.x1, w.x1);
    } else cells.push({ x0: w.x0, x1: w.x1, words: [w] });
  }
  return cells.map(c => {
    const text = joined(c.words);
    return { ...c, text, conf: Math.min(...c.words.map(w => w.conf)), number: amount(text) };
  });
}

/** The names in some words by their script: { name, urdu_name, arabic_name }. */
function namesOf(words) {
  const arabic = words.filter(w => isArabic(w.text));
  const rest = words.filter(w => !isArabic(w.text) && w.text !== '|');
  const out = { name: '', urdu_name: '', arabic_name: '' };
  const latin = rest.some(w => /\p{L}/u.test(w.text));
  const tidy = (t) => clean(t).replace(/^[\s\-–•*.:,/|]+|[\s\-–:,/|]+$/g, '').replace(/\s+([.,)])/g, '$1');
  if (latin) out.name = tidy(rest.map(w => w.text).join(' '));
  if (arabic.length > 0) {
    const text = tidy(joined(latin ? arabic : words.filter(w => w.text !== '|')));
    out[languageOf(text) === 'ur' ? 'urdu_name' : 'arabic_name'] = text;
  }
  return out;
}
const hasName = (n) => !!(n.name || n.urdu_name || n.arabic_name);

// ---------------------------------------------------------------------------------------------
// Table heading (patterns are for text after nameKey: ة is ه, أ is ا)
// ---------------------------------------------------------------------------------------------
const HEADINGS = [
  ['min', /\bmin/], ['max', /\bmax/], ['ratio', /ratio|conversion/], ['branches', /branch|الفرع/], ['status', /status|الحاله/],
  ['total', /total|amount|\bvalue|\bnet\b|اجمالي|المجموع|مجموع|المبلغ|القيمه|الصافي|کل رقم|كل رقم/],
  ['discount', /disc|خصم/], ['price', /price|\brate\b|cost|سعر|قيمت|افرادي/], ['quantity', /qty|quantity|quan|كميه|العدد|مقدار|تعداد/],
  ['secondary_unit', /secondary/], ['unit', /\bunit|uom|وحده|يونت/],
  ['code', /code|sku|item no|\bref\b|رمز|كود|رقم الصنف|رقم الماده/], ['category', /categor|group|الفئه|القسم|التصنيف/],
  ['name', /item|descri|product|\bname|particular|goods|صنف|البيان|الوصف|الماده|المنتج|اسم|نام|ايتم|تفصيل/],
  ['serial', /^(#|no|s\.? ?no|sr|sn|sl|م|ت|رقم|نمبر)\.?$/]
];
const TAX = /\bvat\b|\btax\b|ضريبه|%/;
function headingOf(text) {
  const t = nameKey(text);
  if (TAX.test(t) && !/total|incl|اجمالي|شامل|excl|before|قبل/.test(t)) return 'tax';
  return HEADINGS.find(([, re]) => re.test(t))?.[0] || null;
}
const NUMBERS = ['serial', 'min', 'max', 'ratio', 'total', 'discount', 'price', 'quantity', 'tax'];
const TEXTS = ['name', 'unit', 'secondary_unit', 'code', 'category', 'branches', 'status'];

const headingCells = (line) => line.cells.filter(c => c.number === null).map(c => ({ key: headingOf(c.text), x0: c.x0, x1: c.x1 })).filter(c => c.key);

function columnsOf(lines) {
  let best = null;
  lines.forEach((line, at) => {
    const found = headingCells(line);
    const kinds = new Set(found.map(c => c.key));
    const useful = (kinds.has('name') || kinds.has('quantity')) && kinds.size >= 2 && line.cells.every(c => c.number === null);
    if (useful && (!best || kinds.size > best.kinds)) best = { at, from: at, to: at, kinds: kinds.size, columns: found };
  });
  if (!best) return null;
  // A heading in two languages has a second line above or below
  for (const next of [best.at - 1, best.at + 1]) {
    const line = lines[next];
    if (!line || Math.abs(line.mid - lines[best.at].mid) > 2.6 * lines[best.at].h || line.cells.some(c => c.number !== null)) continue;
    const more = headingCells(line);
    if (more.length === 0 || more.length * 2 < line.cells.length) continue;
    for (const c of more) {
      const same = best.columns.find(b => Math.min(b.x1, c.x1) - Math.max(b.x0, c.x0) > 0);
      if (same) {
        same.x0 = Math.min(same.x0, c.x0);
        same.x1 = Math.max(same.x1, c.x1);
      } else best.columns.push(c);
    }
    best.from = Math.min(best.from, next);
    best.to = Math.max(best.to, next);
  }
  return best;
}

const distance = (cell, col) => Math.max(0, Math.max(cell.x0, col.x0) - Math.min(cell.x1, col.x1));
const nearest = (cell, columns, keys) => columns.filter(c => keys.includes(c.key))
  .map(c => ({ c, d: distance(cell, c), m: Math.abs((c.x0 + c.x1) - (cell.x0 + cell.x1)) }))
  .sort((a, b) => a.d - b.d || a.m - b.m)[0]?.c || null;

// ---------------------------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------------------------
const SUMMARY = /^(sub ?-?total|grand|total|net |vat|tax|discount|amount due|balance|المجموع|مجموع|الاجمالي|اجمالي|الضريبه|ضريبه|الصافي|صافي|الخصم|المبلغ|كل رقم)/;
const near = (a, b) => Math.abs(a - b) <= Math.max(0.02, Math.abs(b) * 0.005);

// "5 KG" → 5 and KG
function quantityAndUnit(text) {
  const t = clean(text);
  const m = t.match(/^([\d٠-٩۰-۹.,٫٬]+)\s*([^\d\s].*)$/);
  if (m && amount(m[1]) !== null) return { quantity: amount(m[1]), unit: m[2] };
  const back = t.match(/^([^\d٠-٩۰-۹]*[^\d٠-٩۰-۹\s])\s*([\d٠-٩۰-۹.,٫٬]+)$/);
  return back && amount(back[2]) !== null ? { quantity: amount(back[2]), unit: back[1].trim() } : null;
}

// Quantity, price and total: the missing price or total is calculated from the other two. A
// quantity is never calculated.
function finish(row, totals) {
  const { quantity: q, unit_price: p } = row;
  let total = totals.find(t => q > 0 && p > 0 && near(t, q * p));
  if (total === undefined && q > 0 && p > 0) {
    const gross = totals.find(t => near(t, q * p * VAT));
    if (gross !== undefined) {
      row.total_price = gross;
      row.unit_price = r4(gross / q);
      row.calculated.push('unit_price');
      row.problems.push('The total on the invoice includes 15% VAT, so the price per unit does too.');
      return;
    }
  }
  if (total === undefined && totals.length > 0) total = totals[totals.length - 1];
  const unreadTotal = row.unclear.includes('total_price');
  row.total_price = unreadTotal ? null : (total ?? null);
  if (q > 0 && p > 0 && row.total_price !== null && !near(row.total_price, q * p)) {
    row.problems.push(`${q} × ${p} is ${r2(q * p)}, but the invoice says ${row.total_price}.`);
  } else if (q > 0 && p > 0 && row.total_price === null && !unreadTotal) {
    row.total_price = r2(q * p);
    row.calculated.push('total_price');
  } else if (q > 0 && p === null && row.total_price > 0 && !row.unclear.includes('unit_price')) {
    row.unit_price = r4(row.total_price / q);
    row.calculated.push('unit_price');
  }
}

function emptyRow(page) {
  return {
    page, name: '', urdu_name: '', arabic_name: '', code: '', category: '', unit: '', secondary_unit: '', ratio: null, min: null, max: null,
    quantity: null, unit_price: null, total_price: null, branches: '', status: '', unclear: [], calculated: [], problems: []
  };
}

const FIELD = { price: 'unit_price', total: 'total_price' };
function rowFromColumns(line, columns, page) {
  const row = emptyRow(page);
  const totals = [];
  const nameWords = [];
  for (const c of line.cells) {
    const pair = c.number === null ? quantityAndUnit(c.text) : null;
    const textual = nearest(c, columns, TEXTS);
    const numeric = nearest(c, columns, NUMBERS);
    if (pair && numeric?.key === 'quantity' && (!textual || distance(c, numeric) < distance(c, textual) || textual.key === 'unit')) {
      row.unit = row.unit || pair.unit;
      if (c.conf < UNCLEAR_BELOW) row.unclear.push('quantity'); else row.quantity = pair.quantity;
      continue;
    }
    const col = c.number === null ? (textual || { key: 'name' }) : nearest(c, columns, [...NUMBERS, 'code']);
    if (!col) continue;
    if (col.key === 'name') { nameWords.push(...c.words); continue; }
    if (col.key === 'code') { row.code = row.code || c.text; continue; }
    if (TEXTS.includes(col.key)) { row[col.key] = row[col.key] ? `${row[col.key]} ${c.text}` : c.text; continue; }
    if (['serial', 'tax', 'discount'].includes(col.key)) continue;
    const field = FIELD[col.key] || col.key;
    if (c.conf < UNCLEAR_BELOW) { row.unclear.push(field); continue; }
    if (col.key === 'total') totals.push(c.number);
    else if (row[field] === null && !row.unclear.includes(field)) row[field] = c.number;
    else { row[field] = null; row.unclear.push(field); } // two numbers for one column
  }
  nameWords.sort((a, b) => a.x0 - b.x0);
  Object.assign(row, namesOf(nameWords));
  if (nameWords.some(w => w.conf < UNCLEAR_BELOW)) row.unclear.push('name');
  row.unclear = [...new Set(row.unclear)];
  finish(row, totals);
  return row;
}

// Without a table heading only a total that is the product of two other numbers is certain.
function rowWithoutColumns(line, page) {
  const row = emptyRow(page);
  const numbers = [];
  const words = [];
  for (const c of line.cells) {
    const pair = c.number === null && c.words.length <= 3 ? quantityAndUnit(c.text) : null;
    if (c.number !== null) numbers.push(c.number);
    else if (pair && row.quantity === null && line.cells.length > 1) {
      if (c.conf < UNCLEAR_BELOW) row.unclear.push('quantity'); else row.quantity = pair.quantity;
      row.unit = pair.unit;
    } else words.push(...c.words);
  }
  Object.assign(row, namesOf(words));
  if (words.some(w => w.conf < UNCLEAR_BELOW)) row.unclear.push('name');
  const all = row.quantity === null ? numbers : [row.quantity, ...numbers];
  const total = all.find((t, i) => all.some((a, j) => all.some((b, k) => j < k && i !== j && i !== k && a > 0 && b > 0 && t >= a && t >= b && near(t, a * b))));
  if (total !== undefined) {
    row.total_price = total;
    if (row.quantity > 0) {
      row.unit_price = r4(total / row.quantity);
      row.calculated.push('unit_price');
    } else row.unclear.push('quantity');
  } else if (numbers.length > 0) row.unclear.push(...(row.quantity === null ? ['quantity'] : []), 'total_price');
  row.unclear = [...new Set(row.unclear)];
  return { row, numbers: numbers.length };
}

const NAMES = ['name', 'urdu_name', 'arabic_name'];

/**
 * Item rows of the pages [{ words }]. kind 'invoice': rows have prices and end at the totals;
 * 'items': a list of items, with or without a heading. `unused`: text that was not used.
 */
function readRows(pages, kind) {
  const rows = [];
  const unused = [];
  let known = null;
  pages.forEach((p, i) => {
    const lines = linesOf(p.words || []);
    const text = (l) => l.cells.map(c => c.text).join('  ');
    const heading = columnsOf(lines);
    if (heading) known = heading.columns;
    const columns = heading ? heading.columns : known; // a following page without its own heading
    if (heading) lines.slice(0, heading.from).forEach(l => unused.push(text(l)));
    let ended = false;
    let before = null;
    for (const line of lines.slice(heading ? heading.to + 1 : 0)) {
      const words = line.cells.filter(c => c.number === null);
      const summary = kind === 'invoice' && words.some(c => SUMMARY.test(nameKey(c.text)));
      if (summary && columns && rows.length > 0) ended = true;
      if (ended || summary || words.length === 0) { unused.push(text(line)); continue; }
      if (columns) {
        const row = rowFromColumns(line, columns, i + 1);
        const figures = ['quantity', 'unit_price', 'total_price'].some(f => row[f] !== null || row.unclear.includes(f));
        // A second line of the same item: its name in the other language
        if (kind === 'invoice' && !figures && before && line.mid - before.mid < 2.2 * line.h && hasName(row) && NAMES.every(f => !row[f] || !before.row[f])) {
          for (const f of NAMES) before.row[f] = before.row[f] || row[f];
          continue;
        }
        if (!hasName(row) || (kind === 'invoice' && !figures)) { unused.push(text(line)); continue; }
        rows.push(row);
        before = { row, mid: line.mid };
      } else {
        const { row, numbers } = rowWithoutColumns(line, i + 1);
        const priced = row.total_price !== null || (row.quantity > 0 && numbers > 0);
        if (!hasName(row) || (kind === 'invoice' && !priced)) { unused.push(text(line)); continue; }
        rows.push(row);
      }
    }
  });
  return { rows, unused: unused.filter(Boolean) };
}

// ---------------------------------------------------------------------------------------------
// Heading of an invoice, supplier and items
// ---------------------------------------------------------------------------------------------
const digits = (t) => String(t || '').replace(/[٠-٩]/g, d => d.charCodeAt(0) - 0x660).replace(/[۰-۹]/g, d => d.charCodeAt(0) - 0x6F0);

function invoiceFacts(pages, today) {
  const lines = pages.flatMap(p => linesOf(p.words || []));
  const texts = lines.flatMap(l => [l.cells.map(c => c.text).join(' '), [...l.cells].reverse().map(c => c.text).join(' ')]).map(t => digits(clean(t)));
  let number = '';
  let date = '';
  for (const t of texts) {
    const n = t.match(/\b(?:invoice|inv|bill)\b\.?\s*(?:no|number|num|#)?\s*[.:#-]*\s*([a-z]{0,5}[-/]?\d[\w/-]{0,20})/i)
      || nameKey(t).match(/(?:رقم الفاتوره|فاتوره رقم|فاتوره)\D{0,14}(\d[\w/-]{0,20})/);
    if (!number && n && !/^\d{1,2}[/-]\d{1,2}[/-]\d{2,4}$|^\d{4}-\d\d-\d\d$/.test(n[1])) number = n[1].toUpperCase();
    const a = t.match(/\b(\d{1,2})[/.-](\d{1,2})[/.-](20\d{2})\b/);
    const b = t.match(/\b(20\d{2})[/.-](\d{1,2})[/.-](\d{1,2})\b/);
    const parts = a ? [a[3], a[2], a[1]] : (b ? [b[1], b[2], b[3]] : null);
    if (!date && parts) {
      const iso = `${parts[0]}-${parts[1].padStart(2, '0')}-${parts[2].padStart(2, '0')}`;
      const real = new Date(`${iso}T00:00:00Z`);
      if (!Number.isNaN(real.getTime()) && real.toISOString().slice(0, 10) === iso && iso <= today) date = iso;
    }
  }
  const totals = lines.filter(l => l.cells.some(c => c.number === null && SUMMARY.test(nameKey(c.text))))
    .flatMap(l => l.cells.map(c => c.number).filter(n => n !== null && n < 1e7));
  const heading = lines.filter(l => l.cells.some(c => /\p{L}{3}/u.test(c.text))).slice(0, 3).map(l => l.cells.map(c => c.text).join(' '));
  return { number, date, printed_total: totals.length ? Math.max(...totals) : null, heading, text: texts.join('\n') };
}

const COMMON = new Set(['company', 'trading', 'est', 'establishment', 'for', 'and', 'the', 'co', 'ltd', 'llc', 'group', 'foods', 'food', 'store',
  'شركه', 'موسسه', 'التجاريه', 'للتجاره', 'المحدوده']);
const plain = (t) => nameKey(t).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** The one saved supplier that this invoice names (VAT number, phone or name), or null. */
function matchVendor(text, vendors) {
  const key = ` ${plain(text)} `;
  const numbers = digits(text).split('\n').map(l => l.replace(/\D/g, '')).join(' ');
  const scored = vendors.map(v => {
    const tax = String(v.tax_number || '').replace(/\D/g, '');
    const phone = String(v.phone || '').replace(/\D/g, '').slice(-9);
    const tokens = plain(v.name).split(' ').filter(t => t.length > 1 && !COMMON.has(t));
    const byName = tokens.join('').length >= 4 && tokens.every(t => key.includes(` ${t} `));
    return {
      v,
      score: (tax.length >= 10 && numbers.includes(tax) ? 4 : 0) + (phone.length === 9 && numbers.includes(phone) ? 2 : 0) + (byName ? 1 + tokens.length / 10 : 0)
    };
  }).filter(s => s.score > 0).sort((a, b) => b.score - a.score);
  return scored.length > 0 && (scored.length === 1 || scored[0].score > scored[1].score) ? scored[0].v : null;
}

const tokensOf = (t) => plain(t).split(' ').filter(Boolean).map(x => (/^ال.{2}/.test(x) ? x.slice(2) : x.replace(/(?<=[a-z]{3})s$/, '')));
function likeness(x, y) {
  if (x.length === 0 || y.length === 0) return 0;
  const left = [...y];
  let same = 0;
  for (const t of x) {
    const i = left.indexOf(t);
    if (i >= 0) { left.splice(i, 1); same += 1; }
  }
  return (2 * same) / (x.length + y.length);
}

const namesOfItem = (i) => NAMES.map(f => i[f]).filter(Boolean);

/**
 * The saved item of a row: { item_id } when its code or a name is the same, otherwise
 * { item_id: null, similar: [ids] } for the user to choose from.
 */
function matchItem(row, items) {
  const keys = namesOfItem(row).map(nameKey);
  const exact = [
    items.filter(i => row.code && i.item_code && codeKey(i.item_code) === codeKey(row.code)),
    items.filter(i => namesOfItem(i).some(n => keys.includes(nameKey(n))))
  ].find(list => list.length > 0);
  if (exact?.length === 1) return { item_id: exact[0].id, similar: [] };
  const mine = namesOfItem(row).map(tokensOf);
  const similar = exact || items.map(i => ({ i, s: Math.max(0, ...namesOfItem(i).map(tokensOf).flatMap(t => mine.map(m => likeness(m, t)))) }))
    .filter(x => x.s >= 0.5).sort((a, b) => b.s - a.s).map(x => x.i);
  return { item_id: null, similar: similar.slice(0, 4).map(i => i.id) };
}

module.exports = { wordsOfVision, readRows, invoiceFacts, matchVendor, matchItem, amount };
