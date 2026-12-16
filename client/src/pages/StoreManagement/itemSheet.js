// The Excel / CSV file of the item import: its columns, the empty template, and reading a filled one.
import { CANONICAL_BRANCHES } from './storeUtils';

const COLUMNS = [
  ['item_code', 'Item Code', ['code']],
  ['name', 'Item Name (English)', ['item name', 'name', 'english name']],
  ['urdu_name', 'Item Name (Urdu)', ['urdu name']],
  ['arabic_name', 'Item Name (Arabic)', ['arabic name']],
  ['category', 'Category', []],
  ['primary_unit', 'Primary Unit', ['unit']],
  ['secondary_unit', 'Secondary Unit (Optional)', []],
  ['conversion_ratio', 'Conversion Ratio (Optional)', []],
  ['min_stock', 'Minimum Stock (Optional)', ['min stock']],
  ['max_stock', 'Maximum Stock (Optional)', ['max stock']],
  ['branches', 'Branches', ['branch']],
  ['status', 'Status (Enabled/Disabled)', []]
];
export const IMPORT_FIELDS = COLUMNS.map(([key, label]) => ({ key, label: label.replace(/ \((Optional|Enabled\/Disabled)\)$/, '') }));

const plain = (v) => String(v ?? '').replace(/\((optional|enabled\/disabled)\)/gi, '').replace(/[_\s]+/g, ' ').trim().toLowerCase();
const fieldOf = (heading) => COLUMNS.find(([key, label, others]) => [key.replace(/_/g, ' '), plain(label), ...others].includes(plain(heading)))?.[0];

/** Download the empty file; a second sheet explains it with the saved categories and units. */
export async function downloadTemplate({ categories, units }) {
  const XLSX = await import('xlsx');
  const sheet = XLSX.utils.aoa_to_sheet([COLUMNS.map(([, label]) => label)]);
  sheet['!cols'] = COLUMNS.map(([, label]) => ({ wch: Math.max(14, label.length + 2) }));
  const rows = Array.from({ length: Math.max(categories.length, units.length, CANONICAL_BRANCHES.length) },
    (_, i) => [categories[i]?.name || '', units[i] ? `${units[i].short_code} (${units[i].name})` : '', CANONICAL_BRANCHES[i] || '', ['Enabled', 'Disabled'][i] || '']);
  const help = XLSX.utils.aoa_to_sheet([
    ['Fill in the first sheet, one item per row. One name is enough: the missing languages are translated.'],
    ['Leave Item Code empty for an automatic code. Branches: one or more with commas; empty means all branches.'],
    [],
    ['Categories', 'Units (use the short code)', 'Branches', 'Status'],
    ...rows
  ]);
  help['!cols'] = [{ wch: 30 }, { wch: 30 }, { wch: 14 }, { wch: 12 }];
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, 'Items');
  XLSX.utils.book_append_sheet(book, help, 'Help');
  XLSX.writeFile(book, 'Store_Items_Import_Template.xlsx');
}

// A CSV file is text: usually UTF-8, from an older Excel sometimes Arabic Windows
function csvText(buffer) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    return new TextDecoder('windows-1256').decode(buffer);
  }
}

/** The rows of a filled file: { rows: [{ row_no, item_code, name, … }], ignored: [headings] }. */
export async function readSheet(file) {
  const XLSX = await import('xlsx');
  const buffer = await file.arrayBuffer();
  const csv = /\.(csv|txt)$/i.test(file.name);
  // raw: a code such as 1-2 in a CSV file stays text and does not become a date
  const book = csv ? XLSX.read(csvText(buffer), { type: 'string', raw: true }) : XLSX.read(buffer, { type: 'array' });
  for (const name of book.SheetNames) {
    const lines = XLSX.utils.sheet_to_json(book.Sheets[name], { header: 1, raw: true, defval: '', blankrows: true });
    const top = XLSX.utils.decode_range(book.Sheets[name]['!ref'] || 'A1').s.r;
    const at = lines.slice(0, 20).findIndex(l => new Set(l.map(fieldOf).filter(Boolean)).size >= 3);
    if (at < 0) continue;
    const fields = lines[at].map(fieldOf);
    const found = new Set(fields);
    const missing = [
      !['name', 'urdu_name', 'arabic_name'].some(f => found.has(f)) && 'Item Name', !found.has('category') && 'Category', !found.has('primary_unit') && 'Primary Unit'
    ].filter(Boolean);
    if (missing.length > 0) throw new Error(`The file has no column ${missing.map(m => `"${m}"`).join(', ')}. Use the template.`);
    const rows = lines.slice(at + 1).map((line, i) => {
      const row = { row_no: top + at + i + 2 };
      fields.forEach((f, col) => { if (f && !row[f]) row[f] = String(line[col] ?? '').trim(); });
      return row;
    }).filter(row => Object.entries(row).some(([k, v]) => k !== 'row_no' && v !== ''));
    if (rows.length === 0) throw new Error('The file has no item rows under its headings.');
    return { rows, ignored: lines[at].filter((h, i) => String(h).trim() && !fields[i]).map(String) };
  }
  throw new Error('The columns were not recognised. Use the template, with its headings in the first row.');
}
