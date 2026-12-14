// Menu item branch visibility (items.available_branches).
// R1/R2/R3 are the restaurants, stored as 'Branch 1'..'Branch 3' (an empty list
// means all three). INB is the Internal Branch: it is ON for every item by
// default and OFF only when the list holds the INB_OFF marker. Keep in sync
// with server/routes/items.js.

export const INTERNAL_BRANCH = 'Internal Branch';
export const INB_OFF = '!Internal Branch';
const R_BRANCHES = ['Branch 1', 'Branch 2', 'Branch 3'];

export const MENU_BRANCH_OPTIONS = [
  { value: 'Branch 1', short: 'R1', label: 'Restaurant 1' },
  { value: 'Branch 2', short: 'R2', label: 'Restaurant 2' },
  { value: 'Branch 3', short: 'R3', label: 'Restaurant 3' },
  { value: INTERNAL_BRANCH, short: 'INB', label: 'Internal Branch' },
];

// Default for a new item: R1, R2, R3 and INB.
export const DEFAULT_MENU_BRANCHES = [...R_BRANCHES, INTERNAL_BRANCH];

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

export function isVisibleInInternalBranch(item) {
  return Boolean(item) && !parseItemBranches(item.available_branches).includes(INB_OFF);
}

export function onlyInternalBranchItems(list) {
  return Array.isArray(list) ? list.filter(isVisibleInInternalBranch) : [];
}

// Is the item visible in this branch ('Branch 1'..'Branch 3' or INB)?
export function isVisibleInMenuBranch(item, branch) {
  if (branch === INTERNAL_BRANCH) return isVisibleInInternalBranch(item);
  return parseItemBranches(item?.available_branches).includes(branch);
}

// What the R1/R2/R3/INB checkboxes show for an item. An item with no
// restaurant set (empty list) is shown in all restaurants, so R1-R3 are ticked.
export function itemBranchSelection(item) {
  const stored = parseItemBranches(item?.available_branches);
  let r = R_BRANCHES.filter(b => stored.includes(b));
  if (r.length === 0 && !stored.includes(INTERNAL_BRANCH)) r = [...R_BRANCHES];
  return isVisibleInInternalBranch(item) ? [...r, INTERNAL_BRANCH] : r;
}

// Converts checkbox selections to the value sent to the server: INB is always
// stated explicitly (on or off).
export function selectionToStored(selection) {
  const sel = Array.isArray(selection) ? selection : [];
  const r = R_BRANCHES.filter(b => sel.includes(b));
  return [...r, sel.includes(INTERNAL_BRANCH) ? INTERNAL_BRANCH : INB_OFF];
}

export function menuBranchShort(value) {
  return MENU_BRANCH_OPTIONS.find(o => o.value === value)?.short || value;
}

// Sorted in the standard R1, R2, R3, INB order (markers dropped).
export function sortMenuBranches(list) {
  const order = MENU_BRANCH_OPTIONS.map(o => o.value);
  return [...new Set(list)].filter(b => b !== INB_OFF).sort((a, b) => {
    const ia = order.indexOf(a), ib = order.indexOf(b);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  });
}
