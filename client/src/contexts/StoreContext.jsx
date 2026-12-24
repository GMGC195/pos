import { createContext, useContext, useState, useEffect, useCallback, useMemo, useRef } from 'react';
import axios from '../api';
import { useAuth } from './AuthContext';
import { STORE_VIEW_KEY, STORE_VIEWS, isRealStoreAdmin, simulatedUser } from '../pages/StoreManagement/storeView';

const StoreContext = createContext(null);

export function StoreProvider({ children }) {
  const { user: authUser } = useAuth();

  // Admin "Switch View": an Admin / Developer can use Store Management as Management or as a
  // branch Store user. Only a view: the real account and its permissions never change, and
  // the server applies the same narrowing (X-Store-View-As header, see api.js).
  const realIsAdmin = isRealStoreAdmin(authUser);
  const [viewAs, setViewAsState] = useState(() => localStorage.getItem(STORE_VIEW_KEY) || 'admin');
  const effectiveViewAs = realIsAdmin && STORE_VIEWS.some(v => v.id === viewAs) ? viewAs : 'admin';
  const user = useMemo(() => simulatedUser(authUser, effectiveViewAs), [authUser, effectiveViewAs]);

  const setViewAs = useCallback((id) => {
    const next = STORE_VIEWS.some(v => v.id === id) ? id : 'admin';
    if (next === 'admin') localStorage.removeItem(STORE_VIEW_KEY);
    else localStorage.setItem(STORE_VIEW_KEY, next);
    setViewAsState(next);
  }, []);

  useEffect(() => {
    // A non-admin never carries a simulated view (e.g. after logging in as another user)
    if (authUser && !realIsAdmin && localStorage.getItem(STORE_VIEW_KEY)) {
      localStorage.removeItem(STORE_VIEW_KEY);
      setViewAsState('admin');
    }
  }, [authUser, realIsAdmin]);

  const [branches, setBranches] = useState(['Branch 1', 'Branch 2', 'Branch 3']);
  const [selectedBranch, setSelectedBranch] = useState(() => localStorage.getItem('store_selected_branch') || 'All');
  const [refreshTrigger, setRefreshTrigger] = useState(0);

  const userBranch = user?.branch || 'All';
  const role = (user?.role || '').trim().toLowerCase();
  const isUnrestrictedRole = ['developer', 'admin', 'management', 'management store'].includes(role);
  const allowedBranches = useMemo(() => {
    if (isUnrestrictedRole) return null;
    if (role === 'store man') {
      return user?.branch ? [user.branch] : (Array.isArray(user?.assigned_branches) ? user.assigned_branches.slice(0, 1) : []);
    }
    if (role === 'data entry') {
      if (Array.isArray(user?.assigned_branches) && user.assigned_branches.length > 0) return user.assigned_branches;
      if (user?.branch && user.branch !== 'All') return user.branch.split(',').map(s => s.trim()).filter(Boolean);
      return [];
    }
    return userBranch !== 'All' ? [userBranch] : null;
  }, [isUnrestrictedRole, role, user, userBranch]);
  const isBranchLocked = allowedBranches !== null && allowedBranches.length <= 1;

  // Only Store Management roles may read the store branch list (the server answers 403 to
  // everyone else), so other users (Cashier, Employee, ...) skip the request.
  const realRole = (authUser?.role || '').trim().toLowerCase();
  const hasStoreAccess = ['developer', 'admin', 'management', 'management store', 'store man', 'data entry'].includes(realRole);

  const fetchBranches = useCallback(async () => {
    if (!hasStoreAccess) return;
    try {
      const res = await axios.get('/api/store/locations/branches');
      const bList = res.data || ['Branch 1', 'Branch 2', 'Branch 3'];
      setBranches(bList);
      if (allowedBranches && allowedBranches.length > 0) {
        if (!allowedBranches.includes(selectedBranch)) {
          setSelectedBranch(allowedBranches[0]);
          localStorage.setItem('store_selected_branch', allowedBranches[0]);
        }
      } else if (bList.length > 0 && selectedBranch === 'All' && !localStorage.getItem('store_selected_branch')) {
        setSelectedBranch(bList[0]);
      }
    } catch (err) {
      console.error('Error fetching branches in StoreContext:', err);
    }
  }, [hasStoreAccess, allowedBranches, selectedBranch]);

  useEffect(() => {
    fetchBranches();
  }, [fetchBranches, refreshTrigger]);

  // ---------------------------------------------------------------------------------
  // Unsaved changes guard (Stock Entry quantities). A page registers
  // { hasChanges(), saveDraft(), discard() }; anything that leaves the page (store tab,
  // branch, sidebar navigation, category switch) calls requestLeave(proceed) first.
  // ---------------------------------------------------------------------------------
  const guardRef = useRef(null);
  const [leavePrompt, setLeavePrompt] = useState(null); // { proceed }
  const [leaveBusy, setLeaveBusy] = useState(false);

  const registerUnsavedGuard = useCallback((guard) => {
    guardRef.current = guard;
    return () => { if (guardRef.current === guard) guardRef.current = null; };
  }, []);

  const requestLeave = useCallback((proceed) => {
    const g = guardRef.current;
    if (g && g.hasChanges()) {
      setLeavePrompt({ proceed, label: g.label || 'entered quantities' });
      return false;
    }
    proceed();
    return true;
  }, []);

  useEffect(() => {
    const onBeforeUnload = (e) => {
      if (guardRef.current?.hasChanges()) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, []);

  const resolveLeave = async (choice) => {
    const prompt = leavePrompt;
    if (!prompt) return;
    if (choice === 'cancel') { setLeavePrompt(null); return; }
    const g = guardRef.current;
    setLeaveBusy(true);
    try {
      if (choice === 'save' && g) {
        const ok = await g.saveDraft();
        if (ok === false) return; // stay; the page shows the error
      }
      if (choice === 'discard' && g) g.discard();
      setLeavePrompt(null);
      prompt.proceed();
    } finally {
      setLeaveBusy(false);
    }
  };

  const handleSetSelectedBranch = (b) => {
    requestLeave(() => {
      setSelectedBranch(b);
      localStorage.setItem('store_selected_branch', b);
    });
  };

  const triggerRefresh = () => {
    setRefreshTrigger(prev => prev + 1);
  };

  return (
    <StoreContext.Provider value={{
      branches,
      selectedBranch,
      setSelectedBranch: handleSetSelectedBranch,
      refreshLocations: triggerRefresh,
      isBranchLocked,
      allowedBranches,
      // Switch View
      storeUser: user,
      realIsAdmin,
      viewAs: effectiveViewAs,
      setViewAs: (id) => requestLeave(() => setViewAs(id)),
      // Unsaved guard
      registerUnsavedGuard,
      requestLeave
    }}>
      {children}
      {leavePrompt && (
        <div className="store-modal-overlay" style={{ zIndex: 3000 }}>
          <div className="store-modal-dialog" style={{ maxWidth: 440 }} onClick={e => e.stopPropagation()} role="dialog" aria-modal="true">
            <div className="store-modal-header">
              <h3 className="store-modal-title">Unsaved changes</h3>
            </div>
            <div className="store-modal-body">
              <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5 }}>
                You have {leavePrompt.label} that are not saved yet. Save them as a Draft so you can
                continue later, or discard only these unsaved changes?
              </p>
            </div>
            <div className="store-modal-footer" style={{ flexWrap: 'wrap' }}>
              <button type="button" className="store-btn store-btn-secondary" disabled={leaveBusy} onClick={() => resolveLeave('cancel')}>
                Stay here
              </button>
              <button type="button" className="store-btn" disabled={leaveBusy} onClick={() => resolveLeave('discard')}
                style={{ background: '#fee2e2', color: '#b91c1c', border: '1px solid #fecaca', fontWeight: 700 }}>
                Discard Changes
              </button>
              <button type="button" className="store-btn store-btn-primary" disabled={leaveBusy} onClick={() => resolveLeave('save')}>
                {leaveBusy ? 'Saving…' : 'Save as Draft'}
              </button>
            </div>
          </div>
        </div>
      )}
    </StoreContext.Provider>
  );
}

export function useStore() {
  const context = useContext(StoreContext);
  if (!context) {
    return {
      branches: ['Branch 1', 'Branch 2', 'Branch 3'],
      selectedBranch: 'All',
      setSelectedBranch: () => {},
      refreshLocations: () => {},
      isBranchLocked: false,
      allowedBranches: null,
      storeUser: null,
      realIsAdmin: false,
      viewAs: 'admin',
      setViewAs: () => {},
      registerUnsavedGuard: () => () => {},
      requestLeave: (proceed) => { proceed(); return true; }
    };
  }
  return context;
}
