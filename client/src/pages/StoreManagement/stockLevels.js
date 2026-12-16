// Minimum and maximum stock of an item per branch, as typed in the item form:
// { 'Branch 1': { min: '5', max: '' }, … }. Empty means no alert.
import { formatBranchLabel } from './storeUtils';

const numberOf = (v) => (v === undefined || v === null || String(v).trim() === '' ? null : Number(v));
const textOf = (v) => (numberOf(v) === null ? '' : String(Number(v)));

/** Levels of a saved item for the form. */
export const levelsOf = (item, branches) => Object.fromEntries(branches.map(b => {
  const own = item?.branch_levels?.[b];
  return [b, { min: textOf(own ? own.min : item?.min_stock_level), max: textOf(own ? own.max : item?.max_stock_level) }];
}));

/** The first branch whose minimum is above its maximum, as a message; '' when all are fine. */
export function levelError(levels, branches) {
  const bad = branches.find(b => {
    const [min, max] = [numberOf(levels[b]?.min), numberOf(levels[b]?.max)];
    return min !== null && max !== null && min > max;
  });
  return bad ? `${formatBranchLabel(bad)}: the minimum stock cannot be more than the maximum stock.` : '';
}

/** What is sent to the server: numbers, only for the branches of the item. */
export const levelsToSend = (levels, branches) =>
  Object.fromEntries(branches.map(b => [b, { min: numberOf(levels[b]?.min), max: numberOf(levels[b]?.max) }]));
