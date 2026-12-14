// Schema for the December 2026 updates (safe to run more than once, adds only, deletes nothing):
//   1. Payroll Total Expense rules: per-employee rule columns on employee_payroll_settings.
//      (The All Users rule is a row in payroll_settings and needs no schema change.)
//   2. Report Email recipients: settings.smtp_config, written by every settings save.
//      Databases set up without the old migration.js lacked it, and every recipient
//      add/remove failed with 'column "smtp_config" of relation "settings" does not exist'.
//   3. Khata: one employee can be linked to only one Khata account (unique partial index).
//      Skipped, with the duplicates listed, if existing data already breaks the rule:
//      fix those links in Khata first, then run this again.
//   4. Automatic post-payment Khata transfer: credit_transactions.transfer_source_id links
//      each 'Khata Transfer Out' / 'Khata Transfer In' row to the Khata entry it moves, and
//      a unique index allows only one transfer per entry.
// The Khata deduction fix in Payroll needs no schema change.
//
// The server also creates all of this on demand; this script lets you apply it up front.
// Hostinger (SSH / terminal):
//   cd server && npm run migrate:2026-12
//   (or: node migrations/20261214_expense_rules_smtp_khata_link.js)
const pool = require('../db');

async function run() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    await client.query(`
      ALTER TABLE employee_payroll_settings
        ADD COLUMN IF NOT EXISTS expense_rules JSONB,
        ADD COLUMN IF NOT EXISTS expense_rules_scope VARCHAR(20),
        ADD COLUMN IF NOT EXISTS expense_rules_updated_at TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS expense_rules_updated_by VARCHAR(150)
    `);
    console.log('✓ employee_payroll_settings: expense rule columns present');

    await client.query("ALTER TABLE settings ADD COLUMN IF NOT EXISTS smtp_config JSONB DEFAULT '{}'::jsonb");
    console.log('✓ settings.smtp_config present');

    await client.query(`
      ALTER TABLE credit_transactions
        ADD COLUMN IF NOT EXISTS transfer_source_id INTEGER REFERENCES credit_transactions(id) ON DELETE CASCADE
    `);
    await client.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS uq_credit_transactions_transfer_source
        ON credit_transactions (transfer_source_id, classification) WHERE transfer_source_id IS NOT NULL
    `);
    console.log('✓ credit_transactions.transfer_source_id (automatic Khata transfer) present');

    const dup = await client.query(`
      SELECT employee_id, ARRAY_AGG(id ORDER BY id) AS khata_ids, ARRAY_AGG(name ORDER BY id) AS names
      FROM credit_customers WHERE employee_id IS NOT NULL
      GROUP BY employee_id HAVING COUNT(*) > 1
    `);
    if (dup.rows.length > 0) {
      console.warn('! One-Khata-per-employee index NOT created: these employees are linked to more than one Khata:');
      dup.rows.forEach(r => console.warn(`    employee ${r.employee_id}: Khata ids ${r.khata_ids.join(', ')} (${r.names.join(', ')})`));
      console.warn('  The app still blocks new duplicate links. Fix these, then run this migration again.');
    } else {
      await client.query(
        'CREATE UNIQUE INDEX IF NOT EXISTS uq_credit_customers_employee_id ON credit_customers (employee_id) WHERE employee_id IS NOT NULL'
      );
      console.log('✓ credit_customers: one Khata per employee (uq_credit_customers_employee_id) present');
    }

    await client.query('COMMIT');
    console.log('Migration completed successfully.');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Migration failed (nothing was changed):', err.message);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

run();
