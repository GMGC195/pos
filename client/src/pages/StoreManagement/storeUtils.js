/**
 * Utility functions and formatting helpers for Store Management module
 */

/**
 * Standardize branch display labels to All, B1, B2, B3.
 * Maps 'Restaurant 1' -> 'B1', 'Restaurant 3' -> 'B3', etc.
 */
export const CANONICAL_BRANCHES = ['Branch 1', 'Branch 2', 'Branch 3'];

export function formatBranchLabel(b) {
  if (!b || b === 'All') return 'All';
  const str = String(b).trim();
  if (/branch\s*1\b/i.test(str) || /restaurant\s*1\b/i.test(str) || str === '1' || str === 'B1') return 'B1';
  if (/branch\s*2\b/i.test(str) || /restaurant\s*2\b/i.test(str) || str === '2' || str === 'B2') return 'B2';
  if (/branch\s*3\b/i.test(str) || /restaurant\s*3\b/i.test(str) || str === '3' || str === 'B3') return 'B3';
  return str.replace(/branch\s*/i, 'B');
}

export function mapToCanonicalBranch(b) {
  if (!b || b === 'All') return 'All';
  const str = String(b).trim();
  if (/branch\s*1\b/i.test(str) || /restaurant\s*1\b/i.test(str) || str === '1' || str === 'B1') return 'Branch 1';
  if (/branch\s*2\b/i.test(str) || /restaurant\s*2\b/i.test(str) || str === '2' || str === 'B2') return 'Branch 2';
  if (/branch\s*3\b/i.test(str) || /restaurant\s*3\b/i.test(str) || str === '3' || str === 'B3') return 'Branch 3';
  return b;
}

/**
 * Common standard shift options
 */
export const SHIFT_OPTIONS = [
  { id: 'All', label: 'All Shifts' },
  { id: 'Day', label: '☀️ Day' },
  { id: 'Night', label: '🌙 Night' }
];

/** A key that is sent with one save, so that sending it again never records it twice. */
export const newRequestKey = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

/** A category's emoji. Icon names such as "Package" are not pictures, so they are not printed. */
export const categoryEmoji = (icon) => (icon && !/^[\w\s-]+$/.test(icon) ? icon : '');

/**
 * Units & Sub-Units: "1 KG = 1000 G" for a unit with a Sub-Unit, '' otherwise.
 */
export const subUnitText = (u) => (u?.sub_unit && Number(u.sub_unit_factor) > 0
  ? `1 ${u.short_code} = ${Number(u.sub_unit_factor).toLocaleString()} ${u.sub_unit}`
  : '');

/** The unit record for a short code (case-insensitive). */
export const findUnit = (units, code) =>
  (units || []).find(u => String(u.short_code).toUpperCase() === String(code || '').toUpperCase()) || null;

/** Short labels for the canonical branches. */
export const BRANCH_CHOICES = [
  { id: 'Branch 1', label: 'B1' },
  { id: 'Branch 2', label: 'B2' },
  { id: 'Branch 3', label: 'B3' }
];

/** Branch list of a supplier / store item (all three when not set). */
export const branchesOf = (row) => (Array.isArray(row?.branches) && row.branches.length > 0 ? row.branches : CANONICAL_BRANCHES);
