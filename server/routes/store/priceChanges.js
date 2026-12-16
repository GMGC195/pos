// Purchase price monitoring of the dashboard. Prices are per stock unit (a carton price is already
// converted) and are only compared inside one branch.
const { num, r2, r4 } = require('./stockMath');
const { PRIMARY_STORES_SQL, priceEventsSql } = require('./stockLedger');

const DAYS = 7; // today and the six days before it

const statusOf = (previous, latest) => {
  if (latest > previous) return 'HIGH';
  return latest < previous ? 'LOW' : 'EQUAL';
};

/**
 * daily:  items received today, compared with the delivery right before (of any date).
 * weekly: items received in the last 7 days, compared with the first price of these 7 days, or,
 *         when the item came only once in them, with the last price before.
 * An item with a single price has nothing to compare and is left out.
 */
async function priceChanges(db, { branch = null, today }) {
  const start = new Date(`${today}T00:00:00Z`);
  start.setUTCDate(start.getUTCDate() - (DAYS - 1));
  const from = start.toISOString().slice(0, 10);
  const res = await db.query(`
    WITH ranked AS (
      SELECT pe.*, ROW_NUMBER() OVER (PARTITION BY pe.store_id, pe.item_id ORDER BY pe.bdate DESC, pe.id DESC) AS n,
             MAX(pe.bdate) OVER (PARTITION BY pe.store_id, pe.item_id) AS last_date
      FROM (${priceEventsSql(`sh.store_id IN (SELECT ps.id FROM (${PRIMARY_STORES_SQL}) ps WHERE $1::text IS NULL OR ps.branch = $1)`)}) pe
    )
    SELECT r.store_id, r.item_id, r.unit_price, to_char(r.bdate, 'YYYY-MM-DD') AS date,
           si.name AS item_name, si.item_code, si.primary_unit AS unit, sl.branch
    FROM ranked r
    JOIN store_items si ON si.id = r.item_id AND si.status = 'Active'
    JOIN store_locations sl ON sl.id = r.store_id
    WHERE r.last_date >= $2::date AND (r.n <= 2 OR r.bdate >= $2::date)
    ORDER BY r.store_id, r.item_id, r.n
  `, [branch, from]);

  const byItem = new Map();
  res.rows.forEach(r => {
    const key = `${r.store_id}|${r.item_id}`;
    if (!byItem.has(key)) byItem.set(key, []);
    byItem.get(key).push({ ...r, unit_price: num(r.unit_price) });
  });
  const compare = (latest, previous) => {
    const difference = r4(latest.unit_price - previous.unit_price);
    return {
      store_id: latest.store_id, branch: latest.branch, item_id: latest.item_id, item_name: latest.item_name, item_code: latest.item_code, unit: latest.unit,
      previous_price: previous.unit_price, previous_date: previous.date, latest_price: latest.unit_price, latest_date: latest.date,
      difference, percent: r2((difference / previous.unit_price) * 100), status: statusOf(previous.unit_price, latest.unit_price)
    };
  };
  const daily = [];
  const weekly = [];
  for (const events of byItem.values()) { // newest first
    const [latest, before] = events;
    if (!before) continue;
    const week = events.filter(e => e.date >= from);
    if (latest.date === today) daily.push(compare(latest, before));
    weekly.push(compare(latest, week.length > 1 ? week[week.length - 1] : before));
  }
  // Increases first, the largest change at the top
  const rank = { HIGH: 0, LOW: 1, EQUAL: 2 };
  const order = (a, b) => rank[a.status] - rank[b.status] || Math.abs(b.percent) - Math.abs(a.percent) || a.item_name.localeCompare(b.item_name);
  return { today, from, daily: daily.sort(order), weekly: weekly.sort(order) };
}

module.exports = { priceChanges };
