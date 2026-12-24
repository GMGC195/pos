import { Suspense } from 'react'
import { lazyPage } from './utils/reloadOnStaleBuild'
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom'
import { Toaster } from 'react-hot-toast'
import ToastAutoResume from './components/ToastAutoResume'
import { QueryClientProvider } from '@tanstack/react-query'
import { queryClient } from './queryClient'
import { AuthProvider } from './contexts/AuthContext'
import { POSProvider } from './contexts/POSContext'
import { StoreProvider } from './contexts/StoreContext'
import ProtectedRoute from './components/ProtectedRoute'
import Layout from './components/Layout'
import './index.css'

// ── Page chunks — each lazy import becomes its own JS bundle ──────────────────
const Login                = lazyPage(() => import('./pages/Login'))
const Dashboard            = lazyPage(() => import('./pages/Dashboard'))
const POS                  = lazyPage(() => import('./pages/POS'))
const Inventory            = lazyPage(() => import('./pages/Inventory'))
const Reports              = lazyPage(() => import('./pages/Reports'))
const HoldPayments         = lazyPage(() => import('./pages/HoldPayments'))
const HeldDeliveries       = lazyPage(() => import('./pages/HeldDeliveries'))
const Settings             = lazyPage(() => import('./pages/Settings'))
const SalesItem            = lazyPage(() => import('./pages/SalesItem'))
const CancelRequests       = lazyPage(() => import('./pages/CancelRequests'))
const StockManagement      = lazyPage(() => import('./pages/StockManagement'))
const Credit               = lazyPage(() => import('./pages/Credit'))
const ProductCostManagement = lazyPage(() => import('./pages/ProductCostManagement'))
const HelpSupport          = lazyPage(() => import('./pages/HelpSupport'))
const Employees            = lazyPage(() => import('./pages/Employees'))
const AttendanceTracker    = lazyPage(() => import('./pages/AttendanceTracker'))
const AttendanceReports    = lazyPage(() => import('./pages/AttendanceReports'))
const TodayAttendance      = lazyPage(() => import('./pages/TodayAttendance'))
const Payroll              = lazyPage(() => import('./pages/Payroll'))
const SalarySpreadsheet    = lazyPage(() => import('./pages/SalarySpreadsheet'))
const SalaryLogs           = lazyPage(() => import('./pages/SalaryLogs'))
const Logs                 = lazyPage(() => import('./pages/Logs'))
const EditAttendanceLogs   = lazyPage(() => import('./pages/EditAttendanceLogs'))
const EmployeePortal       = lazyPage(() => import('./pages/EmployeePortal'))
const InternalBranch       = lazyPage(() => import('./pages/InternalBranch'))
const StoreManagement      = lazyPage(() => import('./pages/StoreManagement/StoreManagement'))

// Minimal full-screen spinner shown while a page chunk is loading
function PageLoader() {
  return (
    <div style={{
      position: 'fixed', inset: 0,
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      background: 'var(--surface)',
      zIndex: 9999
    }}>
      <div style={{
        width: 36, height: 36,
        border: '3px solid var(--surface-2)',
        borderTopColor: 'var(--primary)',
        borderRadius: '50%',
        animation: 'spin 0.7s linear infinite'
      }} />
      <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
    </div>
  )
}

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <POSProvider>
          <StoreProvider>
            <Toaster
              position="top-right"
              toastOptions={{ style: { fontSize: '14px', borderRadius: '8px' } }}
              containerStyle={{ zIndex: 2147483647 }}
            />
            <ToastAutoResume />
            <BrowserRouter>
          <Suspense fallback={<PageLoader />}>
            <Routes>
              <Route path="/login" element={<Login />} />
              <Route
                element={
                  <ProtectedRoute>
                    <Layout />
                  </ProtectedRoute>
                }
              >
                <Route path="/" element={
                  <ProtectedRoute allowedRoles={['Developer', 'Admin', 'Management', 'Operator', 'Salary Pay Operator']}>
                    <Dashboard />
                  </ProtectedRoute>
                } />

                {/* Developer-only routes */}
                <Route path="/pos"             element={<ProtectedRoute allowedRoles={['Developer', 'Admin', 'Management', 'Order Taker', 'Cashier']}><POS /></ProtectedRoute>} />
                <Route path="/inventory"       element={<ProtectedRoute allowedRoles={['Developer', 'Admin', 'Order Taker', 'Cashier']}><Inventory /></ProtectedRoute>} />
                <Route path="/hold-payments"   element={<ProtectedRoute allowedRoles={['Developer', 'Admin', 'Management', 'Order Taker', 'Cashier']}><HoldPayments /></ProtectedRoute>} />
                <Route path="/held-deliveries" element={<ProtectedRoute allowedRoles={['Developer', 'Admin', 'Management', 'Order Taker', 'Cashier']}><HeldDeliveries /></ProtectedRoute>} />
                <Route path="/today-sales"     element={<ProtectedRoute allowedRoles={['Developer', 'Admin', 'Management', 'Cashier']}><Reports isTodaySales={true} /></ProtectedRoute>} />
                <Route path="/sales-item"      element={<ProtectedRoute allowedRoles={['Developer', 'Admin', 'Management']}><SalesItem /></ProtectedRoute>} />
                <Route path="/reports"         element={<ProtectedRoute allowedRoles={['Developer', 'Admin', 'Management']}><Reports isTodaySales={false} /></ProtectedRoute>} />
                <Route path="/cancel-requests" element={<ProtectedRoute allowedRoles={['Developer', 'Admin', 'Management', 'Cashier']}><CancelRequests /></ProtectedRoute>} />
                <Route path="/credit"          element={<ProtectedRoute allowedRoles={['Developer', 'Admin', 'Management', 'Cashier']}><Credit /></ProtectedRoute>} />
                <Route path="/internal-branch" element={<ProtectedRoute allowedRoles={['Developer', 'Admin', 'Management', 'Cashier', 'Order Taker']}><InternalBranch /></ProtectedRoute>} />
                <Route path="/store"           element={<ProtectedRoute allowedRoles={['Developer', 'Admin', 'Management', 'Management Store', 'Store Man', 'Data Entry', 'Operator', 'Store Keeper', 'Store Manager']}><StoreManagement /></ProtectedRoute>} />
                <Route path="/stock-management" element={<ProtectedRoute allowedRoles={['Developer', 'Admin']}><StockManagement /></ProtectedRoute>} />
                <Route path="/product-cost"    element={<ProtectedRoute allowedRoles={['Developer', 'Admin']}><ProductCostManagement /></ProtectedRoute>} />

                {/* Employee & Attendance routes */}
                <Route path="/employee-portal"    element={<ProtectedRoute allowedRoles={['Employee', 'Developer', 'Admin', 'Management']}><EmployeePortal /></ProtectedRoute>} />
                <Route path="/employees"          element={<ProtectedRoute allowedRoles={['Admin', 'Management', 'HR Manager']}><Employees /></ProtectedRoute>} />
                <Route path="/attendance"         element={<ProtectedRoute allowedRoles={['Admin', 'Management', 'Employee', 'HR Manager', 'Operator']}><AttendanceTracker /></ProtectedRoute>} />
                <Route path="/today-attendance"   element={<ProtectedRoute allowedRoles={['Admin', 'Management', 'HR Manager', 'Operator']}><TodayAttendance /></ProtectedRoute>} />
                <Route path="/attendance-reports" element={<ProtectedRoute allowedRoles={['Admin', 'Management', 'HR Manager']}><AttendanceReports /></ProtectedRoute>} />
                <Route path="/payroll"            element={<ProtectedRoute allowedRoles={['Admin', 'Developer', 'Management', 'HR Manager', 'Salary Pay Operator']}><Payroll /></ProtectedRoute>} />
                <Route path="/logs"               element={<ProtectedRoute allowedRoles={['Admin', 'Management', 'HR Manager']}><Logs /></ProtectedRoute>} />
                <Route path="/salary-spreadsheet" element={<ProtectedRoute allowedRoles={['Admin', 'Developer', 'Management', 'HR Manager']}><SalaryLogs /></ProtectedRoute>} />
                <Route path="/edited-logs"        element={<ProtectedRoute allowedRoles={['Admin', 'HR Manager', 'Operator']}><EditAttendanceLogs /></ProtectedRoute>} />

                {/* Settings & Support (Protected) */}
                <Route path="/settings"     element={<ProtectedRoute allowedRoles={['Developer', 'Admin', 'Management', 'Order Taker', 'Cashier', 'Salary Pay Operator', 'Salary Operator']}><Settings /></ProtectedRoute>} />
                <Route path="/help-support" element={<ProtectedRoute allowedRoles={['Developer', 'Admin', 'Management', 'Operator', 'Cashier', 'Order Taker', 'Salary Pay Operator', 'Salary Operator']}><HelpSupport /></ProtectedRoute>} />
                <Route path="*"             element={<Navigate to="/" replace />} />
              </Route>
            </Routes>
          </Suspense>
        </BrowserRouter>
          </StoreProvider>
      </POSProvider>
    </AuthProvider>
    </QueryClientProvider>
  )
}
