import { num, r3 } from './stockMath';

/** What "opening" means in each reporting period of Stock Entry. */
export const OPENING_LABEL = {
  total: 'Previous Receiving', today: 'Previous Day Stock', week: 'Stock at Start of Week',
  month: 'Stock at Start of Month', custom: 'Opening Stock'
};

/** Total: everything received before the latest delivery. Other periods: the carried-forward stock. */
export const openingOf = (row, isTotal) => r3(num(row.opening_stock) + (isTotal ? num(row.previous_receiving) : 0));

export const dateText = (date) => new Date(`${date}T00:00:00Z`)
  .toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/** "15 Dec 2026, 16:05" in Saudi time */
export const dateTimeText = (at) => (at ? new Date(at).toLocaleString('en-GB', {
  day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Riyadh'
}) : '—');
