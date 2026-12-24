#!/usr/bin/env node

/**
 * ==============================================================================
 * SINGLE RUN HOSTINGER DATABASE MIGRATION SCRIPT (LATEST COMPLETE SUITE)
 * Usage on Hostinger SSH/Terminal:
 *   cd server && node run_hostinger_migration.js
 * Or from project root:
 *   node server/run_hostinger_migration.js
 * ==============================================================================
 */

const fs = require('fs');
const path = require('path');

// 1. Locate .env file
const envPath = fs.existsSync(path.join(__dirname, '.env')) 
  ? path.join(__dirname, '.env')
  : path.join(__dirname, '../.env');

if (fs.existsSync(envPath)) {
  require('dotenv').config({ path: envPath });
} else {
  require('dotenv').config();
}

const { Pool } = require('pg');

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error('\x1b[31m%s\x1b[0m', '❌ ERROR: DATABASE_URL is not set in .env file!');
  process.exit(1);
}

const pool = new Pool({
  connectionString: databaseUrl,
  ssl: databaseUrl.includes('neon.tech') || databaseUrl.includes('sslmode=require') 
    ? { rejectUnauthorized: false } 
    : undefined
});

async function runMigration() {
  console.log('\x1b[36m%s\x1b[0m', '==================================================');
  console.log('\x1b[36m%s\x1b[0m', '🚀 STARTING HOSTINGER DATABASE MIGRATION...');
  console.log('\x1b[36m%s\x1b[0m', '==================================================');

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // 1. Create salary_audit_logs table
    console.log('📌 [1/12] Creating salary_audit_logs table and indexes...');
    await client.query(`
      CREATE TABLE IF NOT EXISTS salary_audit_logs (
        id SERIAL PRIMARY KEY,
        employee_id INTEGER REFERENCES employees(id) ON DELETE CASCADE,
        employee_name VARCHAR(150),
        employee_code VARCHAR(50),
        month VARCHAR(7),
        action VARCHAR(100) NOT NULL,
        previous_value TEXT,
        new_value TEXT,
        amount NUMERIC(10, 2),
        description TEXT,
        performed_by VARCHAR(100),
        created_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_salary_audit_logs_emp ON salary_audit_logs(employee_id);
      CREATE INDEX IF NOT EXISTS idx_salary_audit_logs_month ON salary_audit_logs(month);
      CREATE INDEX IF NOT EXISTS idx_salary_audit_logs_created ON salary_audit_logs(created_at DESC);
    `);

    // 2. Create employee_payroll_payments table
    console.log('📌 [2/12] Creating employee_payroll_payments table and indexes...');
    await client.query(`
      CREATE TABLE IF NOT EXISTS employee_payroll_payments (
        id SERIAL PRIMARY KEY,
        employee_id INTEGER REFERENCES employees(id) ON DELETE CASCADE,
        month VARCHAR(7) NOT NULL,
        payment_method VARCHAR(50) NOT NULL,
        amount NUMERIC(10, 2) NOT NULL,
        paid_by VARCHAR(100),
        notes TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_employee_payroll_payments_emp_month ON employee_payroll_payments(employee_id, month);
    `);

    // 3. Add columns to employee_payroll_records
    console.log('📌 [3/12] Adding new columns to employee_payroll_records...');
    await client.query(`
      ALTER TABLE employee_payroll_records ADD COLUMN IF NOT EXISTS dynamic_adjustments JSONB DEFAULT '{}'::jsonb;
      ALTER TABLE employee_payroll_records ADD COLUMN IF NOT EXISTS cash_paid NUMERIC(10, 2) DEFAULT 0;
      ALTER TABLE employee_payroll_records ADD COLUMN IF NOT EXISTS bank_paid NUMERIC(10, 2) DEFAULT 0;
      ALTER TABLE employee_payroll_records ADD COLUMN IF NOT EXISTS last_month_balance NUMERIC(10, 2) DEFAULT 0;
      ALTER TABLE employee_payroll_records ADD COLUMN IF NOT EXISTS payable_salary NUMERIC(10, 2) DEFAULT 0;
      ALTER TABLE employee_payroll_records ADD COLUMN IF NOT EXISTS carried_forward_to_next NUMERIC(10, 2) DEFAULT 0;
      ALTER TABLE employee_payroll_records ADD COLUMN IF NOT EXISTS total_adjustments NUMERIC(10, 2) DEFAULT 0;
      ALTER TABLE employee_payroll_records ADD COLUMN IF NOT EXISTS advance_deduction NUMERIC(10, 2) DEFAULT 0;
      ALTER TABLE employee_payroll_records ADD COLUMN IF NOT EXISTS recurring_adjustments NUMERIC(10, 2) DEFAULT 0;
    `);

    // 4. Create and update financial & recurring adjustments tables
    console.log('📌 [4/12] Creating adjustment tables and columns...');
    await client.query(`
      CREATE TABLE IF NOT EXISTS payroll_adjustment_types (
        id SERIAL PRIMARY KEY,
        label VARCHAR(100) UNIQUE NOT NULL,
        type VARCHAR(20) DEFAULT 'One-Time',
        action VARCHAR(20) DEFAULT 'Add',
        created_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS employee_financial_adjustments (
        id SERIAL PRIMARY KEY,
        employee_id INTEGER REFERENCES employees(id) ON DELETE CASCADE,
        type VARCHAR(50) NOT NULL,
        custom_label VARCHAR(150),
        amount NUMERIC(10, 2) NOT NULL,
        action_type VARCHAR(20) NOT NULL,
        date DATE NOT NULL,
        notes TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );
      ALTER TABLE employee_financial_adjustments ADD COLUMN IF NOT EXISTS custom_label VARCHAR(150);
      ALTER TABLE employee_financial_adjustments ADD COLUMN IF NOT EXISTS notes TEXT;

      CREATE TABLE IF NOT EXISTS employee_recurring_adjustments (
        id SERIAL PRIMARY KEY,
        employee_id INTEGER REFERENCES employees(id) ON DELETE CASCADE,
        type VARCHAR(50) NOT NULL,
        custom_label VARCHAR(150),
        amount NUMERIC(10, 2) NOT NULL,
        amount_type VARCHAR(20) DEFAULT 'Fixed',
        action_type VARCHAR(20) NOT NULL,
        remaining_amount NUMERIC(10, 2),
        start_date DATE NOT NULL,
        end_date DATE,
        notes TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );
      ALTER TABLE employee_recurring_adjustments ADD COLUMN IF NOT EXISTS custom_label VARCHAR(150);
      ALTER TABLE employee_recurring_adjustments ADD COLUMN IF NOT EXISTS amount_type VARCHAR(20) DEFAULT 'Fixed';
      ALTER TABLE employee_recurring_adjustments ADD COLUMN IF NOT EXISTS notes TEXT;
      ALTER TABLE employee_recurring_adjustments ADD COLUMN IF NOT EXISTS start_date DATE DEFAULT CURRENT_DATE;
      ALTER TABLE employee_recurring_adjustments ADD COLUMN IF NOT EXISTS end_date DATE;
    `);

    // 5. Khata (Credit Module) & Discount Packages updates
    console.log('📌 [5/12] Migrating Khata (Credit module) & Discount Packages...');
    await client.query(`
      CREATE TABLE IF NOT EXISTS discount_packages (
        id SERIAL PRIMARY KEY,
        name VARCHAR(100) NOT NULL,
        discount_percentage NUMERIC(5,2) NOT NULL DEFAULT 0,
        discount_rules JSONB DEFAULT '[]'::jsonb,
        is_active BOOLEAN DEFAULT TRUE,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
      );
      ALTER TABLE discount_packages ADD COLUMN IF NOT EXISTS discount_rules JSONB DEFAULT '[]'::jsonb;

      ALTER TABLE credit_customers ADD COLUMN IF NOT EXISTS status VARCHAR(20) DEFAULT 'Active';
      ALTER TABLE credit_customers ADD COLUMN IF NOT EXISTS category VARCHAR(30) DEFAULT 'Regular Customer';
      ALTER TABLE credit_customers ADD COLUMN IF NOT EXISTS company_name VARCHAR(150);
      ALTER TABLE credit_customers ADD COLUMN IF NOT EXISTS is_extra_pay BOOLEAN DEFAULT FALSE;
      ALTER TABLE credit_customers ADD COLUMN IF NOT EXISTS discount_package_id INTEGER REFERENCES discount_packages(id) ON DELETE SET NULL;
      ALTER TABLE credit_customers ADD COLUMN IF NOT EXISTS employee_id INTEGER REFERENCES employees(id) ON DELETE SET NULL;
      ALTER TABLE credit_customers ADD COLUMN IF NOT EXISTS branch VARCHAR(100);

      CREATE INDEX IF NOT EXISTS idx_credit_customers_employee_id ON credit_customers(employee_id);
      CREATE INDEX IF NOT EXISTS idx_credit_customers_discount_package_id ON credit_customers(discount_package_id);
      CREATE INDEX IF NOT EXISTS idx_credit_customers_category ON credit_customers(category);
      CREATE INDEX IF NOT EXISTS idx_credit_customers_status ON credit_customers(status);

      ALTER TABLE credit_transactions ADD COLUMN IF NOT EXISTS billing_month VARCHAR(7);
      ALTER TABLE credit_transactions ADD COLUMN IF NOT EXISTS comments TEXT;
      ALTER TABLE credit_transactions ADD COLUMN IF NOT EXISTS classification VARCHAR(50) DEFAULT 'Regular';
      ALTER TABLE credit_transactions ADD COLUMN IF NOT EXISTS is_shift_closed BOOLEAN DEFAULT FALSE;
      ALTER TABLE credit_transactions ADD COLUMN IF NOT EXISTS is_daily_closed BOOLEAN DEFAULT FALSE;
      ALTER TABLE credit_transactions ADD COLUMN IF NOT EXISTS branch VARCHAR(100);
      ALTER TABLE credit_transactions ADD COLUMN IF NOT EXISTS cashier_name VARCHAR(100);
      ALTER TABLE credit_transactions ADD COLUMN IF NOT EXISTS payment_method VARCHAR(50);
      ALTER TABLE credit_transactions ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ;
      ALTER TABLE credit_transactions ADD COLUMN IF NOT EXISTS updated_by VARCHAR(100);

      CREATE INDEX IF NOT EXISTS idx_credit_transactions_customer_id ON credit_transactions(credit_customer_id);
      CREATE INDEX IF NOT EXISTS idx_credit_transactions_billing_month ON credit_transactions(billing_month);
      CREATE INDEX IF NOT EXISTS idx_credit_transactions_classification ON credit_transactions(classification);

      ALTER TABLE orders ADD COLUMN IF NOT EXISTS credit_customer_id INTEGER REFERENCES credit_customers(id) ON DELETE SET NULL;
      CREATE INDEX IF NOT EXISTS idx_orders_credit_customer_id ON orders(credit_customer_id);
    `);

    // 6. Khata Audit Logs
    console.log('📌 [6/12] Creating credit_audit_logs table...');
    await client.query(`
      CREATE TABLE IF NOT EXISTS credit_audit_logs (
        id SERIAL PRIMARY KEY,
        transaction_id INTEGER REFERENCES credit_transactions(id) ON DELETE SET NULL,
        credit_customer_id INTEGER REFERENCES credit_customers(id) ON DELETE CASCADE,
        action VARCHAR(50) NOT NULL,
        performed_by VARCHAR(100) NOT NULL,
        performed_by_role VARCHAR(50),
        previous_values JSONB,
        new_values JSONB,
        reason TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_credit_audit_customer ON credit_audit_logs(credit_customer_id);
      CREATE INDEX IF NOT EXISTS idx_credit_audit_created ON credit_audit_logs(created_at DESC);
    `);

    // 7. Attendance Edit Requests & Audit Log
    console.log('📌 [7/12] Creating attendance_edit_requests & edited_attendance tables...');
    await client.query(`
      CREATE TABLE IF NOT EXISTS attendance_edit_requests (
        id SERIAL PRIMARY KEY,
        attendance_id INTEGER REFERENCES employee_attendance(id) ON DELETE CASCADE,
        employee_id INTEGER REFERENCES employees(id) ON DELETE CASCADE,
        requested_by_user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        target_role VARCHAR(20) NOT NULL,
        requested_check_in TIMESTAMPTZ,
        requested_check_out TIMESTAMPTZ,
        reason TEXT,
        status VARCHAR(20) DEFAULT 'Pending',
        created_at TIMESTAMPTZ DEFAULT NOW(),
        request_type VARCHAR(20) DEFAULT 'Edit'
      );
      ALTER TABLE attendance_edit_requests ADD COLUMN IF NOT EXISTS request_type VARCHAR(20) DEFAULT 'Edit';
      CREATE INDEX IF NOT EXISTS idx_attendance_edit_requests_emp ON attendance_edit_requests(employee_id);
      CREATE INDEX IF NOT EXISTS idx_attendance_edit_requests_status ON attendance_edit_requests(status);

      CREATE TABLE IF NOT EXISTS edited_attendance (
        id SERIAL PRIMARY KEY,
        attendance_id INTEGER REFERENCES employee_attendance(id) ON DELETE CASCADE,
        employee_id INTEGER REFERENCES employees(id) ON DELETE CASCADE,
        original_check_in TIMESTAMPTZ,
        original_check_out TIMESTAMPTZ,
        new_check_in TIMESTAMPTZ,
        new_check_out TIMESTAMPTZ,
        edited_by VARCHAR(150),
        reason TEXT,
        edited_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_edited_attendance_emp ON edited_attendance(employee_id);
    `);

    // 8. Employee Attendance & Users Columns
    console.log('📌 [8/12] Updating employee_attendance & users shift/branch tracking...');
    await client.query(`
      ALTER TABLE employee_attendance ADD COLUMN IF NOT EXISTS remarks TEXT;
      ALTER TABLE employee_attendance ADD COLUMN IF NOT EXISTS shift_name VARCHAR(50);
      ALTER TABLE employee_attendance ADD COLUMN IF NOT EXISTS shift_hours NUMERIC(4, 2);
      ALTER TABLE employee_attendance ADD COLUMN IF NOT EXISTS shift_start_time VARCHAR(20);
      ALTER TABLE employee_attendance ADD COLUMN IF NOT EXISTS shift_end_time VARCHAR(20);
      ALTER TABLE employee_attendance ADD COLUMN IF NOT EXISTS created_by VARCHAR(150);
      ALTER TABLE employee_attendance ADD COLUMN IF NOT EXISTS branch VARCHAR(100);

      ALTER TABLE users ADD COLUMN IF NOT EXISTS shift VARCHAR(50);
      ALTER TABLE users ADD COLUMN IF NOT EXISTS branch VARCHAR(100);
      ALTER TABLE users ADD COLUMN IF NOT EXISTS employee_id INTEGER REFERENCES employees(id) ON DELETE SET NULL;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN DEFAULT TRUE;
      -- "Allow User to Add Items": NULL = role default (Admin / Developer yes)
      ALTER TABLE users ADD COLUMN IF NOT EXISTS can_add_items BOOLEAN;
      -- Menu item short code (used by item create/edit and Internal Branch SKU); older setups added it with migrate_short_code.js
      ALTER TABLE items ADD COLUMN IF NOT EXISTS short_code VARCHAR(50) DEFAULT '';
      -- Employee document fields (Employees form, expiry alerts); older setups added them with migrations/add_employee_extra_fields.js
      ALTER TABLE employees ADD COLUMN IF NOT EXISTS iqama_id VARCHAR(100);
      ALTER TABLE employees ADD COLUMN IF NOT EXISTS iqama_expiry DATE;
      ALTER TABLE employees ADD COLUMN IF NOT EXISTS baladiya_card_expiry DATE;
      ALTER TABLE employees ADD COLUMN IF NOT EXISTS insurance_expiry DATE;
      ALTER TABLE employees ADD COLUMN IF NOT EXISTS phones VARCHAR(150);
      ALTER TABLE employees ADD COLUMN IF NOT EXISTS address TEXT;
      ALTER TABLE employees ADD COLUMN IF NOT EXISTS company_name VARCHAR(200);
      ALTER TABLE employees ADD COLUMN IF NOT EXISTS reference_info TEXT;
      CREATE INDEX IF NOT EXISTS idx_users_employee_id ON users(employee_id);
    `);

    // 9. Central Activity Logs Table
    console.log('📌 [9/12] Creating unified activity_logs table...');
    await client.query(`
      CREATE TABLE IF NOT EXISTS activity_logs (
        id SERIAL PRIMARY KEY,
        module VARCHAR(50) NOT NULL,
        action VARCHAR(100) NOT NULL,
        entity_id VARCHAR(100),
        entity_name VARCHAR(255),
        description TEXT,
        reason TEXT,
        old_data JSONB,
        new_data JSONB,
        performed_by VARCHAR(100),
        branch VARCHAR(100),
        month VARCHAR(7),
        created_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_activity_logs_module ON activity_logs(module);
      CREATE INDEX IF NOT EXISTS idx_activity_logs_created_at ON activity_logs(created_at DESC);
    `);

    // 10. Shift Closings Columns
    console.log('📌 [10/12] Updating shift_closings columns...');
    await client.query(`
      ALTER TABLE shift_closings ADD COLUMN IF NOT EXISTS closing_card NUMERIC(10, 2) DEFAULT 0;
      ALTER TABLE shift_closings ADD COLUMN IF NOT EXISTS card_difference NUMERIC(10, 2) DEFAULT 0;
      ALTER TABLE shift_closings ADD COLUMN IF NOT EXISTS cash_difference NUMERIC(10, 2) DEFAULT 0;
      ALTER TABLE shift_closings ADD COLUMN IF NOT EXISTS credit_sales DECIMAL(10,2) DEFAULT 0;
    `);

    // 11. Employee Documents Table
    console.log('📌 [11/12] Creating employee_documents table...');
    await client.query(`
      CREATE TABLE IF NOT EXISTS employee_documents (
        id SERIAL PRIMARY KEY,
        employee_id INTEGER REFERENCES employees(id) ON DELETE CASCADE,
        document_name VARCHAR(255) NOT NULL,
        document_type VARCHAR(50),
        document_number VARCHAR(100),
        note TEXT,
        file_url TEXT,
        file_path TEXT,
        expiry_date DATE,
        uploaded_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
      );
      ALTER TABLE employee_documents ADD COLUMN IF NOT EXISTS document_type VARCHAR(50);
      ALTER TABLE employee_documents ADD COLUMN IF NOT EXISTS document_number VARCHAR(100);
      ALTER TABLE employee_documents ADD COLUMN IF NOT EXISTS note TEXT;
      ALTER TABLE employee_documents ADD COLUMN IF NOT EXISTS file_path TEXT;
      ALTER TABLE employee_documents ADD COLUMN IF NOT EXISTS expiry_date DATE;
      CREATE INDEX IF NOT EXISTS idx_employee_documents_employee_id ON employee_documents(employee_id);
    `);

    // 12. Historical Payments & Attendance Sync
    console.log('📌 [12/12] Synchronizing historical payments and attendance branches...');
    const syncCashRes = await client.query(`
      INSERT INTO employee_payroll_payments (employee_id, month, payment_method, amount, paid_by, notes, created_at)
      SELECT r.employee_id, r.month, 'Cash', r.cash_paid, 'Admin', 'Salary settlement', COALESCE(r.paid_date, NOW())
      FROM employee_payroll_records r
      WHERE r.cash_paid > 0
        AND NOT EXISTS (
          SELECT 1 FROM employee_payroll_payments p 
          WHERE p.employee_id = r.employee_id AND p.month = r.month AND LOWER(p.payment_method) = 'cash'
        )
      RETURNING id;
    `);

    const syncBankRes = await client.query(`
      INSERT INTO employee_payroll_payments (employee_id, month, payment_method, amount, paid_by, notes, created_at)
      SELECT r.employee_id, r.month, 'Bank', r.bank_paid, 'Admin', 'Bank transfer', COALESCE(r.paid_date, NOW())
      FROM employee_payroll_records r
      WHERE r.bank_paid > 0
        AND NOT EXISTS (
          SELECT 1 FROM employee_payroll_payments p 
          WHERE p.employee_id = r.employee_id AND p.month = r.month AND LOWER(p.payment_method) = 'bank'
        )
      RETURNING id;
    `);

    try {
      await client.query(`
        UPDATE employee_attendance ea
        SET branch = COALESCE(e.branch, 'Branch 1')
        FROM employees e
        WHERE ea.employee_id = e.id AND (ea.branch IS NULL OR ea.branch = '')
      `);
    } catch (e) {}

    console.log(`   ✓ Synced ${syncCashRes.rowCount} cash payments & ${syncBankRes.rowCount} bank payments.`);

    // 13. Internal Branch Transfer Tables & Shift Closing Audit Logs
    console.log('📌 [13/13] Creating internal_branch_transfers, transfer items and shift_closing_audit_logs...');
    await client.query(`
      CREATE TABLE IF NOT EXISTS internal_branch_transfers (
        id SERIAL PRIMARY KEY,
        transfer_id VARCHAR(50) UNIQUE NOT NULL,
        from_branch VARCHAR(100) NOT NULL,
        to_branch VARCHAR(100) NOT NULL,
        requested_by_user_id INTEGER,
        requested_by_name VARCHAR(150),
        request_date TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
        needed_by_time VARCHAR(50),
        status VARCHAR(30) DEFAULT 'Pending',
        dispatched_at TIMESTAMPTZ,
        dispatched_by_user_id INTEGER,
        dispatched_by_name VARCHAR(150),
        received_at TIMESTAMPTZ,
        received_by_user_id INTEGER,
        received_by_name VARCHAR(150),
        notes TEXT,
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_ibt_from_branch ON internal_branch_transfers(from_branch);
      CREATE INDEX IF NOT EXISTS idx_ibt_to_branch ON internal_branch_transfers(to_branch);
      CREATE INDEX IF NOT EXISTS idx_ibt_status ON internal_branch_transfers(status);
      CREATE INDEX IF NOT EXISTS idx_ibt_request_date ON internal_branch_transfers(request_date);

      CREATE TABLE IF NOT EXISTS internal_branch_transfer_items (
        id SERIAL PRIMARY KEY,
        transfer_id INTEGER REFERENCES internal_branch_transfers(id) ON DELETE CASCADE,
        item_id INTEGER REFERENCES items(id) ON DELETE SET NULL,
        dish_name VARCHAR(255) NOT NULL,
        uom VARCHAR(50) NOT NULL,
        requested_qty NUMERIC(12,3) NOT NULL,
        sent_qty NUMERIC(12,3),
        received_qty NUMERIC(12,3),
        variance_qty NUMERIC(12,3),
        remarks TEXT,
        image_url TEXT,
        price NUMERIC(10,2),
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_ibti_transfer_id ON internal_branch_transfer_items(transfer_id);

      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS is_external BOOLEAN DEFAULT FALSE;
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS expected_delivery_at TIMESTAMPTZ;
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS delivery_minutes INTEGER DEFAULT 30;
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS processing_started_at TIMESTAMPTZ;
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS processing_started_by_user_id INTEGER;
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS processing_started_by_name VARCHAR(150);
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS ready_for_dispatch_at TIMESTAMPTZ;
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS ready_by_name VARCHAR(150);
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS handover_by_name VARCHAR(150);
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS handover_to_name VARCHAR(150);
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS original_delivery_at TIMESTAMPTZ;
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS time_extended_at TIMESTAMPTZ;
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS time_extended_by_name VARCHAR(150);
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS time_extend_reason TEXT;
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS discrepancy_reason TEXT;
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS extension_status VARCHAR(30) DEFAULT 'None';
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS pending_extension_minutes INTEGER;
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS pending_extension_reason TEXT;
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS pending_extension_requested_by INTEGER;
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS pending_extension_requested_by_name VARCHAR(150);
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS pending_extension_requested_at TIMESTAMPTZ;
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS total_extended_minutes INTEGER DEFAULT 0;
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS original_delivery_minutes INTEGER DEFAULT 30;
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS original_needed_by_time VARCHAR(50);
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS extension_reviewed_by_name VARCHAR(150);
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS extension_reviewed_at TIMESTAMPTZ;
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS extension_rejection_reason TEXT;
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS request_type VARCHAR(50) DEFAULT 'Transfer Request';
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS priority VARCHAR(20) DEFAULT 'Normal';
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS delivery_day VARCHAR(50) DEFAULT 'Today';
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS cancellation_reason TEXT;
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS cancelled_by VARCHAR(150);
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ;
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS accepted_by_name VARCHAR(150);
      ALTER TABLE internal_branch_transfers ADD COLUMN IF NOT EXISTS accepted_at TIMESTAMPTZ;
      ALTER TABLE settings ADD COLUMN IF NOT EXISTS report_emails JSONB DEFAULT '[]'::jsonb;

      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS confirmed_qty NUMERIC(12,3);
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS quantity_change_reason TEXT;
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS image_url TEXT;
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS price NUMERIC(10,2);
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS sku VARCHAR(100);
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS barcode VARCHAR(100);
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS quantity_history JSONB DEFAULT '[]'::jsonb;
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS item_status VARCHAR(50) DEFAULT 'Pending';
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS accepted_qty NUMERIC(12,2) DEFAULT NULL;
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS rejected_qty NUMERIC(12,2) DEFAULT 0;
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS rejection_reason TEXT DEFAULT NULL;
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS modification_reason TEXT DEFAULT NULL;
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS accepted_by_name VARCHAR(150) DEFAULT NULL;
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS accepted_at TIMESTAMPTZ DEFAULT NULL;
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS needed_by_time VARCHAR(50) DEFAULT NULL;
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS needed_by_date VARCHAR(50) DEFAULT NULL;
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS priority VARCHAR(50) DEFAULT 'Normal';
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS dispatched_qty NUMERIC(12,2) DEFAULT NULL;
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS sent_qty NUMERIC(12,2) DEFAULT 0;
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS received_qty NUMERIC(12,2) DEFAULT NULL;
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS rejected_by_name VARCHAR(150) DEFAULT NULL;
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS rejected_at TIMESTAMPTZ DEFAULT NULL;
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS pending_receive_qty NUMERIC(12,2) DEFAULT 0;
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS pending_dispatch_qty NUMERIC(12,2) DEFAULT 0;
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS rejected_receive_qty NUMERIC(12,2) DEFAULT 0;
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS receive_rejection_reason TEXT DEFAULT NULL;
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS receive_rejected_by_name VARCHAR(150) DEFAULT NULL;
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS receive_rejected_at TIMESTAMPTZ DEFAULT NULL;
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS is_additional BOOLEAN DEFAULT FALSE;
      ALTER TABLE internal_branch_transfer_items ADD COLUMN IF NOT EXISTS remarks TEXT;

      CREATE TABLE IF NOT EXISTS internal_branch_activity_logs (
        id SERIAL PRIMARY KEY,
        transfer_id INTEGER REFERENCES internal_branch_transfers(id) ON DELETE CASCADE,
        action VARCHAR(50) NOT NULL,
        from_branch VARCHAR(100),
        to_branch VARCHAR(100),
        performed_by_id INTEGER,
        performed_by_name VARCHAR(150),
        details TEXT,
        metadata JSONB,
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_ibal_transfer_id ON internal_branch_activity_logs(transfer_id);

      ALTER TABLE internal_branch_activity_logs ADD COLUMN IF NOT EXISTS user_role VARCHAR(50);
      ALTER TABLE internal_branch_activity_logs ADD COLUMN IF NOT EXISTS previous_value TEXT;
      ALTER TABLE internal_branch_activity_logs ADD COLUMN IF NOT EXISTS new_value TEXT;
      ALTER TABLE internal_branch_activity_logs ADD COLUMN IF NOT EXISTS reason TEXT;

      CREATE TABLE IF NOT EXISTS shift_closing_audit_logs (
        id SERIAL PRIMARY KEY,
        shift_closing_id INTEGER REFERENCES shift_closings(id) ON DELETE CASCADE,
        shift_id INTEGER,
        branch VARCHAR(100),
        edited_by_user_id INTEGER,
        edited_by_name VARCHAR(150),
        user_role VARCHAR(50),
        previous_cash NUMERIC(12,2),
        updated_cash NUMERIC(12,2),
        previous_card NUMERIC(12,2),
        updated_card NUMERIC(12,2),
        previous_difference NUMERIC(12,2),
        updated_difference NUMERIC(12,2),
        reason TEXT NOT NULL,
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_scal_shift_closing_id ON shift_closing_audit_logs(shift_closing_id);
    `);

    // 14. Salary Payable Permissions Table & Multi-Month Columns
    console.log('📌 [14/14] Migrating salary_payable_permissions and independent view/pay months...');
    await client.query(`
      CREATE TABLE IF NOT EXISTS salary_payable_permissions (
        id SERIAL PRIMARY KEY,
        user_id INTEGER REFERENCES users(id) ON DELETE CASCADE UNIQUE,
        permission_type VARCHAR(20) DEFAULT 'pay_now',
        allowed_months JSONB DEFAULT '[]'::jsonb,
        allowed_view_months JSONB DEFAULT '[]'::jsonb,
        allowed_pay_months JSONB DEFAULT '[]'::jsonb,
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
        updated_by VARCHAR(100)
      );
      CREATE INDEX IF NOT EXISTS idx_spp_user_id ON salary_payable_permissions(user_id);

      ALTER TABLE salary_payable_permissions ADD COLUMN IF NOT EXISTS allowed_view_months JSONB DEFAULT '[]'::jsonb;
      ALTER TABLE salary_payable_permissions ADD COLUMN IF NOT EXISTS allowed_pay_months JSONB DEFAULT '[]'::jsonb;

      UPDATE salary_payable_permissions 
      SET allowed_view_months = allowed_months 
      WHERE (allowed_view_months IS NULL OR allowed_view_months = '[]'::jsonb) 
        AND allowed_months IS NOT NULL AND allowed_months != '[]'::jsonb;

      UPDATE salary_payable_permissions 
      SET allowed_pay_months = allowed_months 
      WHERE (allowed_pay_months IS NULL OR allowed_pay_months = '[]'::jsonb) 
        AND permission_type = 'pay_now' 
        AND allowed_months IS NOT NULL AND allowed_months != '[]'::jsonb;
    `);

    const usersRes = await client.query("SELECT id, username FROM users WHERE LOWER(role) = 'salary pay operator'");
    for (const u of usersRes.rows) {
      await client.query(`
        INSERT INTO salary_payable_permissions (user_id, permission_type, allowed_months, allowed_view_months, allowed_pay_months, updated_by)
        VALUES ($1, 'pay_now', '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, 'migration_default')
        ON CONFLICT (user_id) DO NOTHING;
      `, [u.id]);
    }

    await client.query('COMMIT');

    // 15. Store Management: tables, standard categories, units and conversions (only what is missing)
    console.log('📌 [15/15] Store Management tables, categories, units and conversions...');
    try {
      const { migrateStore, describeMasterLists } = require('./routes/store/schema');
      console.log(describeMasterLists(await migrateStore()).map(l => `   ${l}`).join('\n'));
    } catch (err) {
      err.message = `Store Management step: ${err.message} (steps 1-14 are saved; fix this and run the script again)`;
      throw err;
    }

    console.log('\x1b[32m%s\x1b[0m', '==================================================');
    console.log('\x1b[32m%s\x1b[0m', '✅ SUCCESS: ALL DATABASE MIGRATIONS COMPLETED!');
    console.log('\x1b[32m%s\x1b[0m', '==================================================');
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('\x1b[31m%s\x1b[0m', '❌ MIGRATION FAILED:', err.message);
    process.exit(1);
  } finally {
    client.release();
    await pool.end();
    await require('./db').end();
  }
}

runMigration();
