// Menu item branch visibility (items.available_branches).
// R1/R2/R3 are the restaurants; INB is the Internal Branch, an independent
// option: an item appears there only when INB is explicitly selected.

export const INTERNAL_BRANCH = 'Internal Branch';

export const MENU_BRANCH_OPTIONS = [
  { value: 'Branch 1', short: 'R1', label: 'Restaurant 1' },
  { value: 'Branch 2', short: 'R2', label: 'Restaurant 2' },
  { value: 'Branch 3', short: 'R3', label: 'Restaurant 3' },
  { value: INTERNAL_BRANCH, short: 'INB', label: 'Internal Branch' },
];

// Default for a new item: the three restaurants (same as before INB existed).
export const DEFAULT_MENU_BRANCHES = ['Branch 1', 'Branch 2', 'Branch 3'];

export function parseItemBranches(value) {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return value.replace(/^{|}$/g, '').split(',').map(b => b.replace(/(^"|"$)/g, '').trim()).filter(Boolean);
    }
  }
  return [];
}

export function menuBranchShort(value) {
  return MENU_BRANCH_OPTIONS.find(o => o.value === value)?.short || value;
}

// Sorted in the standard R1, R2, R3, INB order.
export function sortMenuBranches(list) {
  const order = MENU_BRANCH_OPTIONS.map(o => o.value);
  return [...new Set(list)].sort((a, b) => {
    const ia = order.indexOf(a), ib = order.indexOf(b);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  });
}

export function isVisibleInInternalBranch(item) {
  return Boolean(item) && parseItemBranches(item.available_branches).includes(INTERNAL_BRANCH);
}

export function onlyInternalBranchItems(list) {
  return Array.isArray(list) ? list.filter(isVisibleInInternalBranch) : [];
}
