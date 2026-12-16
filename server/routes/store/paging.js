// Server-side pages of a list: ?page=1&limit=20. Without ?page a route returns its whole list as
// before (dropdowns, exports).
const MAX_LIMIT = 100;

function pageOf(query) {
  if (query.page === undefined) return null;
  const limit = Math.min(MAX_LIMIT, Math.max(1, parseInt(query.limit, 10) || 20));
  return { page: Math.max(1, parseInt(query.page, 10) || 1), limit };
}

/**
 * One page of a list in a fixed order: { rows, total, page, pages, limit }. A page after the last
 * one (rows were deleted meanwhile) gives the last page.
 */
async function queryPage(db, { select, from, where, order, params, paging }) {
  const total = parseInt((await db.query(`SELECT COUNT(*) AS n ${from} ${where}`, params)).rows[0].n, 10);
  const pages = Math.max(1, Math.ceil(total / paging.limit));
  const page = Math.min(paging.page, pages);
  const res = await db.query(
    `${select} ${from} ${where} ${order} LIMIT ${paging.limit} OFFSET ${(page - 1) * paging.limit}`, params);
  return { rows: res.rows, total, page, pages, limit: paging.limit };
}

module.exports = { pageOf, queryPage };
