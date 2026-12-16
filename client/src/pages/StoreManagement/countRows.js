import { num, r3 } from './stockMath.js'; // with .js: server/tests loads this file in Node

// The rows of a stock count (physical verification), as pure functions.
// Previous = everything that should be in the store now: the stock at the last count plus the
// deliveries recorded since (`recorded`). Receive = what arrived and is not recorded yet.
// Consumption = (Previous + Receive) − In Hand; below zero it is a stock increase.

export const FIELDS = [
  { key: 'previous', label: 'Previous' },
  { key: 'receive', label: 'Receive' },
  { key: 'in_hand', label: 'In Hand' }
];
export const isFilled = (v) => v !== '' && v !== null && v !== undefined;
export const categoryOf = (it) => it.category_name || 'Other';

const same = (a, b) => isFilled(a) === isFilled(b) && num(a) === num(b);
const changed = (row) => FIELDS.some(f => (f.key === 'receive'
  ? num(row.receive) !== num(row.orig.receive)
  : !same(row[f.key], row.orig[f.key])));
const isApplied = (row) => !!row.is_saved && !!row.stock_applied;
const withEdited = (row) => ({ ...row, edited: changed(row) || !!row.included_new || (row.is_saved && !row.stock_applied) });

/** An item of the server's sheet as a row of inputs. */
export function toRow(it) {
  const recorded = num(it.purchased_received);
  const typed = r3(num(it.received_stock) - recorded);
  const book = r3(num(it.previous_stock) + recorded);
  const orig = {
    previous: String(book),
    receive: typed > 0 ? String(typed) : '',
    in_hand: it.is_saved ? String(num(it.in_hand_count)) : ''
  };
  return withEdited({ ...it, ...orig, orig, recorded, book, recounted: false, included_new: false, base: it });
}

/** Saved, in the stock, and not changed since. */
export const isDone = (row) => isApplied(row) && !row.edited;

/** consumed is signed: 70 + 0 − 80 = −10 is a stock increase, never consumption. */
export function rowMath(row) {
  const total = r3(num(row.previous) + num(row.receive));
  const entered = isFilled(row.in_hand);
  return { entered, total, consumed: entered ? r3(total - num(row.in_hand)) : 0 };
}

export function editRow(row, field, value) {
  let next = { ...row, [field]: value };
  if (field === 'previous') next.previous_manual = true;
  if (field === 'in_hand') {
    next.recounted = true;
    // Counting again includes whatever was received since the last save of this row
    const extra = num(row.new_received);
    if (extra > 0) {
      next = {
        ...next, recorded: r3(row.recorded + extra), book: r3(row.book + extra), new_received: 0, included_new: true,
        previous: isFilled(row.previous) ? String(r3(num(row.previous) + extra)) : row.previous
      };
    }
  }
  return withEdited(next);
}

/** The row as it is saved. */
export const resetRow = (row) => toRow(row.base);

/** Why a row cannot be saved yet: { field, text }, or null. */
export function problemOf(row) {
  if (!isFilled(row.previous)) return { field: 'previous', text: 'Enter Previous' };
  if (!isFilled(row.in_hand)) return { field: 'in_hand', text: 'Enter In Hand' };
  return null;
}

/** The delivery that is new in this row: it needs a purchase price before it is saved. */
export const addedOf = (row) => Math.max(0, r3(num(row.receive) - num(row.orig.receive)));

/** What is sent to the server for one row. */
export function payloadOf(row) {
  const previous = num(row.previous);
  // Without received_stock the server takes Received from the recorded deliveries. It is sent
  // when something was typed in Receive, or when a Previous typed by hand replaces them.
  const explicit = num(row.receive) !== num(row.orig.receive) || previous < row.recorded || (isApplied(row) && row.previous_manual);
  return {
    item_id: row.item_id, item_name: row.item_name, unit: row.unit,
    previous_stock: Math.max(0, r3(previous - row.recorded)),
    previous_manual: !!row.previous_manual,
    in_hand_count: num(row.in_hand),
    // What the sheet had loaded when In Hand was counted: a later delivery stays on top of it
    ledger_seq: row.recounted || !isApplied(row) ? row.ledger_seq : undefined,
    unit_cost: num(row.unit_cost), notes: row.notes || '',
    ...(explicit ? { received_stock: r3(Math.min(previous, row.recorded) + num(row.receive)), saved_received: row.saved_received } : {})
  };
}

/** What has to be remembered of an edited row to continue it later. */
export const snapshotOf = (row) => ({
  item_id: row.item_id, previous: row.previous, receive: row.receive, in_hand: row.in_hand,
  recorded: row.recorded, book: row.book, ledger_seq: row.ledger_seq,
  previous_manual: !!row.previous_manual, recounted: !!row.recounted, included_new: !!row.included_new,
  was_saved: isApplied(row), orig: row.orig
});

/**
 * Put remembered values back on a freshly loaded row: { row, dropped }. When the row was saved
 * or deleted elsewhere in the meantime its saved values win (dropped: the typed ones differed);
 * `force` keeps the typed values, for a row the user is looking at right now.
 */
export function restoreRow(fresh, snap, { force = false } = {}) {
  const movedOn = isApplied(fresh) !== !!snap.was_saved
    || (isApplied(fresh) && !(same(fresh.orig.in_hand, snap.orig?.in_hand) && num(fresh.orig.receive) === num(snap.orig?.receive)));
  if (movedOn && !force) {
    const equal = isApplied(fresh) && same(fresh.in_hand, snap.in_hand) && num(fresh.receive) === num(snap.receive);
    return { row: fresh, dropped: !equal };
  }
  const typed = { receive: snap.receive ?? '', previous_manual: !!snap.previous_manual || !!fresh.previous_manual };
  if (!isFilled(snap.in_hand) || !snap.recounted) {
    // Not counted (again) yet: the newest stock figures apply
    const arrived = r3(fresh.recorded - num(snap.recorded));
    const manual = isFilled(snap.previous) ? String(Math.max(0, r3(num(snap.previous) + arrived))) : '';
    return { row: withEdited({ ...fresh, ...typed, in_hand: snap.in_hand ?? '', previous: snap.previous_manual ? manual : fresh.previous }), dropped: false };
  }
  return {
    row: withEdited({
      ...fresh, ...typed, previous: snap.previous, in_hand: snap.in_hand, recorded: num(snap.recorded), book: num(snap.book),
      ledger_seq: snap.ledger_seq, recounted: true, included_new: !!snap.included_new,
      new_received: snap.included_new ? 0 : fresh.new_received
    }),
    dropped: false
  };
}

/** Categories in the order of the sheet: [{ name, total, done, edited, complete }]. */
export function categoryProgress(rows) {
  const map = new Map();
  rows.forEach(r => {
    const name = categoryOf(r);
    const c = map.get(name) || { name, total: 0, done: 0, edited: 0 };
    c.total += 1;
    if (isDone(r)) c.done += 1;
    if (r.edited) c.edited += 1;
    map.set(name, c);
  });
  return Array.from(map.values(), c => ({ ...c, complete: c.done === c.total }));
}

/** The next category that is not complete, after `current` and then from the start; null when none. */
export function nextPending(progress, current) {
  const at = progress.findIndex(c => c.name === current);
  return [...progress.slice(at + 1), ...progress.slice(0, at + 1)].find(c => !c.complete)?.name || null;
}

export const inVendor = (vendor) => (row) => vendor === 'All' || (row.vendor_ids || []).some(id => String(id) === String(vendor));
