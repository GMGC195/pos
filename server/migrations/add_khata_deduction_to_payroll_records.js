// Adds employee_payroll_records.khata_deduction (the Khata deducted from a month's salary).
// Payroll reports, record saves and the Khata settlement on Pay read and write this
// column, but no earlier migration created it, so databases without it fail with
// "column khata_deduction does not exist" when a Khata-linked salary is paid.
// The server also adds it on startup (server.js); this script is for running it by hand:
//   node migrations/add_khata_deduction_to_payroll_records.js
// Safe to run more than once. Existing rows get 0, the same as "no Khata deducted".
const pool = require('../db');

async function runMigration() {
  try {
    await pool.query(
      'ALTER TABLE employee_payroll_records ADD COLUMN IF NOT EXISTS khata_deduction NUMERIC(10, 2) DEFAULT 0'
    );
    const check = await pool.query(
      `SELECT data_type, column_default FROM information_schema.columns
       WHERE table_name = 'employee_payroll_records' AND column_name = 'khata_deduction'`
    );
    if (check.rows.length === 0) throw new Error('column still missing after ALTER TABLE');
    console.log('employee_payroll_records.khata_deduction is present:', check.rows[0]);
    console.log('Migration completed successfully.');
  } catch (err) {
    console.error('Migration failed:', err.message);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

runMigration();
