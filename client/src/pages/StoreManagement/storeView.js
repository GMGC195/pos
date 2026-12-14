// Admin "Switch View" for Store Management: the views an Admin / Developer can switch to.
// Only the view changes; the server narrows each request the same way (X-Store-View-As).
export const STORE_VIEW_KEY = 'store_view_as';

export const STORE_VIEWS = [
  { id: 'admin', label: 'Admin', short: 'Admin', role: null, branch: null },
  { id: 'management', label: 'Management', short: 'Mgmt', role: 'Management', branch: null },
  { id: 'store:Branch 1', label: 'Store 1 (B1)', short: 'B1', role: 'Store Man', branch: 'Branch 1' },
  { id: 'store:Branch 2', label: 'Store 2 (B2)', short: 'B2', role: 'Store Man', branch: 'Branch 2' },
  { id: 'store:Branch 3', label: 'Store 3 (B3)', short: 'B3', role: 'Store Man', branch: 'Branch 3' }
];

export const isRealStoreAdmin = (user) =>
  ['admin', 'developer'].includes(String(user?.role || '').trim().toLowerCase());

// The user Store Management pages should act as.
export function simulatedUser(user, viewId) {
  if (!user || !isRealStoreAdmin(user)) return user;
  const view = STORE_VIEWS.find(v => v.id === viewId);
  if (!view || !view.role) return user;
  return {
    ...user,
    role: view.role,
    branch: view.branch,
    assigned_branches: view.branch ? [view.branch] : [],
    real_role: user.role,
    store_view: view.id
  };
}

// Header value for API calls (null = no simulation).
export function currentStoreViewHeader(realUser) {
  if (!isRealStoreAdmin(realUser)) return null;
  const v = localStorage.getItem(STORE_VIEW_KEY);
  return v && v !== 'admin' && STORE_VIEWS.some(x => x.id === v) ? v : null;
}
