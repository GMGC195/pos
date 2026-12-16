import React, { useState, useEffect, useCallback, useRef } from 'react';
import axios from '../../api';
import toast from 'react-hot-toast';
import {
  Package,
  DollarSign,
  AlertTriangle,
  TrendingDown,
  ShoppingCart,
  Clock,
  ClipboardList,
  ArrowUpRight,
  ArrowDownRight,
  RefreshCw,
  Truck
} from 'lucide-react';
import { BRAND_CURRENCY } from '../../branding';
import { formatBranchLabel } from './storeUtils';
import PriceChanges from './PriceChanges';
import StockItems from './StockItems';
import { dateText } from './stockPeriodText';
import useStockSync from './useStockSync';
import { fmtMoney, fmtQty, num } from './stockMath';

const STOCK_ITEMS_SHOWN = 10;
const NO_METRICS = {
  total_items: 0,
  total_stock_value: 0,
  low_stock_count: 0,
  today_purchases_count: 0,
  today_purchases_value: 0,
  today_shifts_submitted: 0,
  today_consumption_value: 0,
  pending_requests_count: 0
};

/**
 * Store overview of one branch or all branches.
 * onNavigateTab(id, options) opens another tab; canOpen(id) = the user has that tab.
 */
export default function StoreDashboard({ onNavigateTab, canOpen, onRefresh, selectedBranch, user }) {
  const userRole = (user?.role || '').trim().toLowerCase();
  const canOperateShiftOrPurchase = userRole === 'admin' || userRole === 'developer';
  const [data, setData] = useState(null);
  const [prices, setPrices] = useState(null);
  const [stock, setStock] = useState(null);
  const [allItems, setAllItems] = useState(false); // Stock Items: all rows, or the first ten
  const [loading, setLoading] = useState(false);
  const isAll = !selectedBranch || selectedBranch === 'All';

  const fetchDashboardData = useCallback(async () => {
    setLoading(true);
    const config = { params: selectedBranch && selectedBranch !== 'All' ? { branch: selectedBranch } : {} };
    try {
      const [metricsRes, pricesRes] = await Promise.all([
        axios.get('/api/store/dashboard/metrics', config), axios.get('/api/store/dashboard/price-changes', config)
      ]);
      setData(metricsRes.data);
      setPrices(pricesRes.data);
    } catch (err) {
      console.error('Failed to load store dashboard data:', err);
      toast.error('Failed to load the dashboard', { id: 'store-dashboard' });
    } finally {
      setLoading(false);
    }
  }, [selectedBranch]);

  const stockLoadRef = useRef(0);
  const fetchStock = useCallback(async () => {
    const loadId = ++stockLoadRef.current;
    const params = { ...(selectedBranch && selectedBranch !== 'All' ? { branch: selectedBranch } : {}), ...(allItems ? {} : { limit: STOCK_ITEMS_SHOWN }) };
    try {
      const { data: next } = await axios.get('/api/store/dashboard/stock-items', { params });
      if (loadId === stockLoadRef.current) setStock(next);
    } catch (err) {
      console.error('Failed to load the stock items:', err);
      toast.error('Failed to load the stock items', { id: 'store-stock-items' });
    }
  }, [selectedBranch, allItems]);

  useEffect(() => { fetchDashboardData(); }, [fetchDashboardData]);
  useEffect(() => { fetchStock(); }, [fetchStock]);
  useStockSync(() => { fetchDashboardData(); fetchStock(); });

  const handleRefreshClick = () => {
    fetchDashboardData();
    fetchStock();
    if (typeof onRefresh === 'function') onRefresh();
  };

  const m = data?.metrics || NO_METRICS;
  const recentMovements = data?.recent_movements || [];
  const recentPurchases = data?.recent_purchases || [];
  const lowCount = stock?.low_count ?? m.low_stock_count;
  const openLowStock = () => onNavigateTab('history', { state: 'reorder' });
  const emptyText = (text) => <div className="sd-empty">{data ? text : 'Loading…'}</div>;

  return (
    <div className="store-dashboard" style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      {/* Top Welcome & Quick Actions Banner - Clean Single Row */}
      <div className="card" style={{ 
        background: 'linear-gradient(135deg, var(--secondary) 0%, var(--secondary-light) 100%)', 
        color: '#ffffff', 
        padding: '12px 20px',
        borderRadius: 12,
        boxShadow: '0 4px 16px rgba(16, 60, 67, 0.15)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        flexWrap: 'wrap',
        gap: 12
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <span style={{ 
            background: 'rgba(255,255,255,0.18)', 
            padding: '4px 10px', 
            borderRadius: 6, 
            fontSize: 12, 
            fontWeight: 700,
            letterSpacing: '0.03em'
          }}>
            {selectedBranch === 'All' ? 'All Branches' : formatBranchLabel(selectedBranch)}
          </span>
          <h2 style={{ fontSize: 20, fontWeight: 800, margin: 0, letterSpacing: -0.3 }}>
            Store Management Overview
          </h2>
        </div>

        {/* Quick Action Buttons */}
        <div className="sd-actions">
          {canOperateShiftOrPurchase && (
            <>
              <button 
                className="btn" 
                onClick={() => onNavigateTab('entry')}
                style={{ 
                  background: 'var(--primary)', 
                  color: '#000000', 
                  fontWeight: 700, 
                  padding: '8px 14px', 
                  borderRadius: 8,
                  border: 'none',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  cursor: 'pointer',
                  fontSize: 13
                }}
              >
                <Clock size={15} /> Count Shift Stock
              </button>
              <button 
                className="btn" 
                onClick={() => onNavigateTab('purchases')}
                style={{ 
                  background: '#ffffff', 
                  color: 'var(--secondary)', 
                  fontWeight: 700, 
                  padding: '8px 14px', 
                  borderRadius: 8,
                  border: 'none',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  cursor: 'pointer',
                  fontSize: 13
                }}
              >
                <ShoppingCart size={15} /> Add Purchase
              </button>
            </>
          )}
          <button 
            className="btn" 
            onClick={handleRefreshClick}
            title="Refresh Metrics"
            style={{ 
              background: 'rgba(255,255,255,0.15)', 
              color: '#ffffff', 
              padding: '8px', 
              borderRadius: 8,
              border: '1px solid rgba(255,255,255,0.25)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer'
            }}
          >
            <RefreshCw size={15} className={loading ? 'spin' : ''} />
          </button>
        </div>
      </div>

      {/* KPI Cards Grid - All 6 Cards in 1 Row on Desktop, Clean Icons Without Background Boxes */}
      <div className="store-kpi-grid">
        {/* Card 1: Active Store Items */}
        <div className="card" style={{ padding: '12px 14px', borderRadius: 10, border: '1px solid var(--surface-2)', background: 'var(--white)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
            <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-secondary)' }}>Store Items</span>
            <Package size={18} color="var(--primary-dark)" />
          </div>
          <div style={{ fontSize: 'clamp(15px, 4.4vw, 20px)', overflowWrap: 'anywhere', fontWeight: 800, color: 'var(--text-primary)' }}>
            {m.total_items}
          </div>
          <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 3, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            In store catalog
          </div>
        </div>

        {/* Card 2: Inventory Valuation */}
        <div className="card" style={{ padding: '12px 14px', borderRadius: 10, border: '1px solid var(--surface-2)', background: 'var(--white)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
            <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-secondary)' }}>Total Stock Value</span>
            <DollarSign size={18} color="var(--secondary)" />
          </div>
          <div style={{ fontSize: 'clamp(15px, 4.4vw, 20px)', overflowWrap: 'anywhere', fontWeight: 800, color: 'var(--text-primary)' }}>
            {BRAND_CURRENCY}{m.total_stock_value?.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          </div>
          <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 3, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            Valued at last cost
          </div>
        </div>

        {/* Card 3: Low Stock Warnings */}
        <div className="card" 
          onClick={openLowStock}
          style={{ 
            padding: '12px 14px', 
            borderRadius: 10, 
            border: lowCount > 0 ? '1.5px solid #ef4444' : '1px solid var(--surface-2)', 
            background: lowCount > 0 ? '#fff8f8' : 'var(--white)',
            cursor: 'pointer'
          }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
            <span style={{ fontSize: 12, fontWeight: 700, color: lowCount > 0 ? '#b91c1c' : 'var(--text-secondary)' }}>
              Low Stock Alerts
            </span>
            <AlertTriangle size={18} color="#ef4444" />
          </div>
          <div style={{ fontSize: 'clamp(15px, 4.4vw, 20px)', overflowWrap: 'anywhere', fontWeight: 800, color: lowCount > 0 ? '#dc2626' : 'var(--text-primary)' }}>
            {lowCount}
          </div>
          <div style={{ fontSize: 11, color: lowCount > 0 ? '#dc2626' : 'var(--text-muted)', marginTop: 3, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {lowCount > 0 ? '⚠️ Reorder required' : 'All items optimal'}
          </div>
        </div>

        {/* Card 4: Today Purchases */}
        <div className="card" style={{ padding: '12px 14px', borderRadius: 10, border: '1px solid var(--surface-2)', background: 'var(--white)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
            <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-secondary)' }}>Today's Purchases</span>
            <Truck size={18} color="#10b981" />
          </div>
          <div style={{ fontSize: 'clamp(15px, 4.4vw, 20px)', overflowWrap: 'anywhere', fontWeight: 800, color: 'var(--text-primary)' }}>
            {BRAND_CURRENCY}{m.today_purchases_value?.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          </div>
          <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 3, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {m.today_purchases_count} vendor invoices
          </div>
        </div>

        {/* Card 5: Today's Shift Consumption */}
        <div className="card" style={{ padding: '12px 14px', borderRadius: 10, border: '1px solid var(--surface-2)', background: 'var(--white)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
            <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-secondary)' }}>Today's Consumption</span>
            <TrendingDown size={18} color="#ef4444" />
          </div>
          <div style={{ fontSize: 'clamp(15px, 4.4vw, 20px)', overflowWrap: 'anywhere', fontWeight: 800, color: 'var(--text-primary)' }}>
            {BRAND_CURRENCY}{m.today_consumption_value?.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          </div>
          <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 3, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {m.today_shifts_submitted} shift submissions
          </div>
        </div>

        {/* Card 6: Pending Requisitions */}
        <div className="card" 
          onClick={canOpen('requests') ? () => onNavigateTab('requests') : undefined}
          style={{ padding: '12px 14px', borderRadius: 10, border: '1px solid var(--surface-2)', background: 'var(--white)', cursor: canOpen('requests') ? 'pointer' : undefined }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
            <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-secondary)' }}>Pending Requests</span>
            <ClipboardList size={18} color="var(--secondary)" />
          </div>
          <div style={{ fontSize: 'clamp(15px, 4.4vw, 20px)', overflowWrap: 'anywhere', fontWeight: 800, color: 'var(--text-primary)' }}>
            {m.pending_requests_count}
          </div>
          <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 3, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            Awaiting review
          </div>
        </div>
      </div>

      <StockItems data={stock} shown={STOCK_ITEMS_SHOWN} expanded={allItems} onToggle={() => setAllItems(v => !v)} />

      {/* Two columns, one on a phone */}
      <div className="sd-columns">
        <PriceChanges data={prices} showBranch={isAll} />

        <section className="card sd-panel" aria-label="Recent Purchases / Invoices">
          <div className="sd-head">
            <h3>Recent Purchases / Invoices</h3>
            {canOpen('purchases') && <button type="button" className="btn btn-outline sd-more" onClick={() => onNavigateTab('purchases')}>All Purchases</button>}
          </div>
          {recentPurchases.length === 0 ? emptyText('No purchases recorded yet.') : (
            <ul className="sd-list">
              {recentPurchases.map(p => (
                <li key={p.id}>
                  <div className="sd-main">
                    <strong>{p.vendor_name}</strong>
                    <small>Inv: {p.invoice_number || p.purchase_number} • {dateText(p.invoice_day)}{isAll ? ` • ${formatBranchLabel(p.branch)}` : ''}</small>
                  </div>
                  <div className="sd-side">
                    <strong>{BRAND_CURRENCY}{fmtMoney(p.total_amount)}</strong>
                    <span className={`sd-paid${p.payment_status === 'Paid' ? ' is-paid' : ''}`}>{p.payment_status}</span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <section className="card sd-panel" aria-label="Recent Stock Movements">
        <div className="sd-head">
          <h3>Recent Stock Movements</h3>
          <button type="button" className="btn btn-outline sd-more" onClick={() => onNavigateTab('history')}>View Inventory</button>
        </div>
        {recentMovements.length === 0 ? emptyText('No stock movements recorded yet.') : (
          <ul className="sd-list sd-moves">
            {recentMovements.map(item => {
              const isPositive = num(item.quantity_change) > 0;
              return (
                <li key={item.id}>
                  <span className={`sd-icon${isPositive ? ' is-up' : ''}`} aria-hidden="true">{isPositive ? <ArrowUpRight size={18} /> : <ArrowDownRight size={18} />}</span>
                  <div className="sd-main">
                    <strong>{item.item_name}</strong>
                    <small>{item.movement_type.replace(/_/g, ' ')} • {formatBranchLabel(item.branch)}</small>
                  </div>
                  <div className="sd-side">
                    <strong className={isPositive ? 'is-in' : 'is-out'}>{isPositive ? '+' : ''}{fmtQty(item.quantity_change)} {item.unit}</strong>
                    <small>Balance {fmtQty(item.stock_after)}</small>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
