import React, { useState } from 'react';
import toast from 'react-hot-toast';
import { useAuth } from '../../contexts/AuthContext';
import { useStore } from '../../contexts/StoreContext';
import './storeManagement.css';
import { 
  LayoutDashboard, 
  ClipboardCheck, 
  Boxes, 
  ShoppingBag, 
  Truck, 
  Package, 
  GitPullRequest, 
  BarChart3, 
  TrendingUp, 
  Settings, 
  RefreshCw,
  Menu
} from 'lucide-react';

// Sub-components
import StoreDashboard from './StoreDashboard';
import StockEntry from './StockEntry';
import StockHistory from './StockHistory';
import PurchaseManagement from './PurchaseManagement';
import VendorManagement from './VendorManagement';
import InventoryItems from './InventoryItems';
import ItemRequests from './ItemRequests';
import ConsumptionReports from './ConsumptionReports';
import PriceComparison from './PriceComparison';
import StoreSettings from './StoreSettings';
import { STORE_VIEWS } from './storeView';

export default function StoreManagement({ user: propUser }) {
  const { user: authUser } = useAuth();

  // Store context for branch, Admin "Switch View" and the unsaved-changes guard
  const {
    selectedBranch,
    refreshLocations,
    storeUser,
    realIsAdmin,
    viewAs,
    setViewAs,
    requestLeave
  } = useStore();

  // The user the pages act as: the simulated view for an Admin who switched, else the real user
  const user = storeUser || propUser || authUser;
  const userRole = (user?.role || '').trim().toLowerCase();
  const activeView = STORE_VIEWS.find(v => v.id === viewAs) || STORE_VIEWS[0];

  // Exact requested 10-tab navigation order:
  // 1. Dashboard, 2. Purchases, 3. Stock Entry, 4. In Stock, 5. Consumption, 6. Suppliers,
  // 7. Store Items, 8. Requisitions, 9. Price Trends, 10. Store Settings
  const allTabs = [
    { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { id: 'purchases', label: 'Purchases', icon: ShoppingBag },
    { id: 'entry', label: 'Stock Entry', icon: ClipboardCheck },
    { id: 'history', label: 'In Stock', icon: Boxes },
    { id: 'reports', label: 'Consumption', icon: BarChart3 },
    { id: 'vendors', label: 'Suppliers', icon: Truck },
    { id: 'items', label: 'Store Items', icon: Package },
    { id: 'requests', label: 'Requisitions', icon: GitPullRequest },
    { id: 'price-comparison', label: 'Price Trends', icon: TrendingUp },
    { id: 'settings', label: 'Store Settings', icon: Settings }
  ];

  const tabs = React.useMemo(() => {
    if (userRole === 'developer' || userRole === 'admin') return allTabs;
    const roleTabs = tabsForRole();
    // A real Admin keeps Store Settings (with Switch View) in every simulated view
    if (realIsAdmin && !roleTabs.some(t => t.id === 'settings')) {
      return [...roleTabs, allTabs.find(t => t.id === 'settings')];
    }
    return roleTabs;
  }, [userRole, realIsAdmin]);

  function tabsForRole() {
    if (userRole === 'store man' || userRole === 'data entry') {
      return allTabs.filter(t => ['purchases', 'entry', 'history', 'items'].includes(t.id));
    }
    if (userRole === 'management store') {
      return allTabs.filter(t => ['dashboard', 'history', 'vendors', 'items', 'reports', 'price-comparison', 'settings'].includes(t.id));
    }
    if (userRole === 'management') {
      return allTabs.filter(t => ['dashboard', 'purchases', 'history', 'vendors', 'items', 'requests', 'reports', 'price-comparison', 'settings'].includes(t.id));
    }
    return allTabs.filter(t => ['items', 'history'].includes(t.id));
  }

  // Store users (Store Man / Data Entry) work from phones: on small screens their store
  // tabs move to a fixed bottom bar (icons + short labels). It hides while typing so it
  // never covers an input.
  const isStoreUserRole = userRole === 'store man' || userRole === 'data entry';
  const SHORT_LABELS = { purchases: 'Purchase', entry: 'Stock Entry', history: 'In Stock', items: 'Items' };
  const [typing, setTyping] = useState(false);
  React.useEffect(() => {
    if (!isStoreUserRole) return undefined;
    const isTextField = (el) => !!(el && el.matches &&
      el.matches('input:not([type=checkbox]):not([type=radio]):not([type=date]):not([type=button]), textarea'));
    const onIn = (e) => { if (isTextField(e.target)) setTyping(true); };
    const onOut = () => setTimeout(() => setTyping(isTextField(document.activeElement)), 60);
    document.addEventListener('focusin', onIn);
    document.addEventListener('focusout', onOut);
    return () => {
      document.removeEventListener('focusin', onIn);
      document.removeEventListener('focusout', onOut);
    };
  }, [isStoreUserRole]);

  // Navigation tab state
  const [activeTab, setActiveTab] = useState(() => {
    if (userRole === 'store man' || userRole === 'data entry') return 'purchases';
    return 'dashboard';
  });

  // Opened from the Dashboard with a filter, e.g. In Stock with { state: 'reorder' }
  const [tabOptions, setTabOptions] = useState({});
  const openTab = (id, options = {}) => { setTabOptions(options); setActiveTab(id); };

  React.useEffect(() => {
    if (tabs.length > 0 && !tabs.some(t => t.id === activeTab)) {
      setActiveTab(tabs[0].id);
    }
  }, [tabs, activeTab]);

  const [dataRefreshKey, setDataRefreshKey] = useState(0);
  // Reload every page when the Admin switches view (data is filtered differently)
  React.useEffect(() => { setDataRefreshKey(prev => prev + 1); }, [viewAs]);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const handleRefresh = async () => {
    setIsRefreshing(true);
    try {
      if (typeof refreshLocations === 'function') {
        refreshLocations();
      }
      setDataRefreshKey(prev => prev + 1);
      toast.success('Store data refreshed');
    } catch (err) {
      console.error('Failed to refresh store data:', err);
      toast.error('Failed to refresh data');
    } finally {
      setTimeout(() => setIsRefreshing(false), 500);
    }
  };

  return (
    <div className={`store-shell${isStoreUserRole ? ' has-bottom-nav' : ''}${isStoreUserRole && typing ? ' is-typing' : ''}`} style={{ display: 'flex', flexDirection: 'column', gap: 18, paddingBottom: 32 }}>
      {/* Navigation Tabs Bar in clean horizontal row with Refresh button at far right */}
      <div 
        className="card store-nav-tabs-card"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          padding: '6px 12px',
          borderRadius: 12,
          border: '1px solid var(--border)',
          background: 'var(--surface)',
          boxShadow: '0 1px 3px rgba(0,0,0,0.06)'
        }}
      >
        {/* Scrollable Tab Buttons */}
        <div 
          className="store-tabs-container"
          style={{ 
            display: 'flex', 
            alignItems: 'center', 
            gap: 6, 
            overflowX: 'auto',
            padding: '2px 0',
            scrollbarWidth: 'none',
            msOverflowStyle: 'none'
          }}
        >
          {tabs.map(tab => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => tab.id !== activeTab && requestLeave(() => openTab(tab.id))}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  padding: '7px 14px',
                  borderRadius: 8,
                  fontSize: 13,
                  fontWeight: isActive ? 700 : 500,
                  border: 'none',
                  cursor: 'pointer',
                  transition: 'all 0.15s ease-in-out',
                  whiteSpace: 'nowrap',
                  background: isActive ? 'var(--primary)' : 'transparent',
                  color: isActive ? '#000000' : 'var(--text-muted)'
                }}
                onMouseOver={(e) => {
                  if (!isActive) {
                    e.currentTarget.style.background = 'var(--surface-2)';
                    e.currentTarget.style.color = 'var(--text)';
                  }
                }}
                onMouseOut={(e) => {
                  if (!isActive) {
                    e.currentTarget.style.background = 'transparent';
                    e.currentTarget.style.color = 'var(--text-muted)';
                  }
                }}
              >
                <Icon size={16} strokeWidth={isActive ? 2.5 : 2} />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        {/* Far Right Refresh Button (Icon Only) */}
        <div style={{ display: 'flex', alignItems: 'center', flexShrink: 0 }}>
          <button
            onClick={handleRefresh}
            disabled={isRefreshing}
            title="Refresh Store Data"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: 36,
              height: 36,
              padding: 0,
              borderRadius: 8,
              border: '1px solid var(--border)',
              cursor: isRefreshing ? 'wait' : 'pointer',
              background: 'var(--surface-2)',
              color: 'var(--text)',
              transition: 'all 0.15s ease-in-out',
              flexShrink: 0
            }}
            onMouseOver={(e) => {
              if (!isRefreshing) e.currentTarget.style.background = 'var(--surface-3, rgba(255,255,255,0.08))';
            }}
            onMouseOut={(e) => {
              if (!isRefreshing) e.currentTarget.style.background = 'var(--surface-2)';
            }}
          >
            <RefreshCw size={15} className={isRefreshing ? 'spin' : ''} />
          </button>
        </div>
      </div>

      {/* Admin "Switch View" banner: what is shown and a one-click way back */}
      {realIsAdmin && activeView.id !== 'admin' && (
        <div style={{
          display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap',
          padding: '8px 14px', borderRadius: 10, background: '#fff7ed', border: '1px solid #fed7aa', color: '#9a3412', fontSize: 13
        }}>
          <span>
            <strong>Viewing as {activeView.label}</strong> — menus, actions and data are limited exactly like that role.
            Your Admin account is not changed.
          </span>
          <button type="button" className="store-btn store-btn-secondary" style={{ padding: '5px 12px', fontWeight: 700 }}
            onClick={() => setViewAs('admin')}>
            Back to Admin view
          </button>
        </div>
      )}

      {/* Main Tab View Rendering */}
      <div>
        {activeTab === 'dashboard' && (
          <StoreDashboard
            key={`dashboard-${selectedBranch}-${dataRefreshKey}`}
            selectedBranch={selectedBranch}
            user={user}
            onNavigateTab={openTab}
            canOpen={id => tabs.some(t => t.id === id)}
            onRefresh={handleRefresh}
          />
        )}

        {activeTab === 'entry' && (
          <StockEntry
            key={`entry-${selectedBranch}-${dataRefreshKey}`}
            selectedBranch={selectedBranch}
            user={user}
          />
        )}

        {activeTab === 'history' && (
          <StockHistory
            key={`history-${selectedBranch}-${dataRefreshKey}`}
            selectedBranch={selectedBranch}
            stockState={tabOptions.state}
            user={user}
          />
        )}

        {activeTab === 'purchases' && (
          <PurchaseManagement
            key={`purchases-${selectedBranch}-${dataRefreshKey}`}
            selectedBranch={selectedBranch}
            user={user}
          />
        )}

        {activeTab === 'vendors' && (
          <VendorManagement
            key={`vendors-${dataRefreshKey}`}
            user={user}
          />
        )}

        {activeTab === 'items' && (
          <InventoryItems
            key={`items-${selectedBranch}-${dataRefreshKey}`}
            selectedBranch={selectedBranch}
            user={user}
          />
        )}

        {activeTab === 'requests' && (
          <ItemRequests
            key={`requests-${selectedBranch}-${dataRefreshKey}`}
            selectedBranch={selectedBranch}
            user={user}
          />
        )}

        {activeTab === 'reports' && (
          <ConsumptionReports
            key={`reports-${selectedBranch}-${dataRefreshKey}`}
            selectedBranch={selectedBranch}
          />
        )}

        {activeTab === 'price-comparison' && (
          <PriceComparison 
            key={`price-${dataRefreshKey}`}
          />
        )}

        {activeTab === 'settings' && (
          <StoreSettings
            key={`settings-${dataRefreshKey}`}
            user={user}
            realIsAdmin={realIsAdmin}
            onLocationsChanged={refreshLocations}
          />
        )}
      </div>

      {isStoreUserRole && (
        <nav className={`store-bottom-nav${typing ? ' is-hidden' : ''}`} aria-label="Store navigation">
          {tabs.map(tab => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                className={isActive ? 'active' : ''}
                aria-current={isActive ? 'page' : undefined}
                onClick={() => tab.id !== activeTab && requestLeave(() => openTab(tab.id))}
              >
                <Icon size={20} strokeWidth={isActive ? 2.5 : 2} />
                <span>{SHORT_LABELS[tab.id] || tab.label}</span>
              </button>
            );
          })}
          <button type="button" onClick={() => window.dispatchEvent(new Event('app:open-sidebar'))}>
            <Menu size={20} />
            <span>More</span>
          </button>
        </nav>
      )}
    </div>
  );
}
