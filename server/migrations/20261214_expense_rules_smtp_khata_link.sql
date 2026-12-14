-- Same changes as 20261214_expense_rules_smtp_khata_link.js, for running in a SQL console
-- (e.g. psql or the hosting panel). Safe to run more than once; adds only, deletes nothing.

BEGIN;

-- 1. Payroll Total Expense rules (per employee)
ALTER TABLE employee_payroll_settings
  ADD COLUMN IF NOT EXISTS expense_rules JSONB,
  ADD COLUMN IF NOT EXISTS expense_rules_scope VARCHAR(20),
  ADD COLUMN IF NOT EXISTS expense_rules_updated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS expense_rules_updated_by VARCHAR(150);

-- 2. Report Email recipients: column written by every settings save
ALTER TABLE settings ADD COLUMN IF NOT EXISTS smtp_config JSONB DEFAULT '{}'::jsonb;

-- 4. Automatic post-payment Khata transfer: one transfer pair per Khata entry
ALTER TABLE credit_transactions
  ADD COLUMN IF NOT EXISTS transfer_source_id INTEGER REFERENCES credit_transactions(id) ON DELETE CASCADE;
CREATE UNIQUE INDEX IF NOT EXISTS uq_credit_transactions_transfer_source
  ON credit_transactions (transfer_source_id, classification) WHERE transfer_source_id IS NOT NULL;

COMMIT;

-- 3. One Khata account per employee.
--    First check for existing duplicates; this must return no rows:
SELECT employee_id, ARRAY_AGG(id ORDER BY id) AS khata_ids
FROM credit_customers WHERE employee_id IS NOT NULL
GROUP BY employee_id HAVING COUNT(*) > 1;
--    Then (only if the query above returned nothing):
CREATE UNIQUE INDEX IF NOT EXISTS uq_credit_customers_employee_id
  ON credit_customers (employee_id) WHERE employee_id IS NOT NULL;
