import { pathToFileURL } from 'node:url';
import dotenv from 'dotenv';
import { connectPostgres, disconnectPostgres, getPgPool } from '../../config/database.pg.js';
import * as m001 from './001_roles_and_extensions.js';
import * as m002 from './002_reference_and_core_tables.js';
import * as m003 from './003_rides_postgis_and_financial_tables.js';
import * as m004 from './004_citus_distribution_and_permissions.js';
import * as m005 from './005_email_otp_verifications.js';
import * as m006 from './006_security_and_password_reset.js';
import * as m007 from './007_india_vehicle_fare_tracking.js';
import * as m008 from './008_fare_quotes_check_constraints.js';

dotenv.config({ path: new URL('../../../.env', import.meta.url) });

export const MIGRATIONS = [m001, m002, m003, m004, m005, m006, m007, m008];

const ensureMigrationTable = async (client) => {
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id VARCHAR(128) PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
};

export const runMigrationsUp = async () => {
  const pool = getPgPool({ admin: true });
  const client = await pool.connect();
  const appliedNow = [];
  try {
    await ensureMigrationTable(client);
    const res = await client.query(`SELECT id FROM schema_migrations ORDER BY id ASC`);
    const existing = new Set(res.rows.map((r) => r.id));

    for (const mig of MIGRATIONS) {
      if (existing.has(mig.id)) continue;
      await client.query('BEGIN');
      try {
        await mig.up(client);
        await client.query(`INSERT INTO schema_migrations (id) VALUES ($1)`, [mig.id]);
        await client.query('COMMIT');
        appliedNow.push(mig.id);
      } catch (err) {
        await client.query('ROLLBACK');
        throw new Error(`Migration ${mig.id} failed: ${err.message}`);
      }
    }
    return appliedNow;
  } finally {
    client.release();
  }
};

export const rollbackLastMigration = async ({ steps = 1 } = {}) => {
  const pool = getPgPool({ admin: true });
  const client = await pool.connect();
  const rolledBack = [];
  try {
    await ensureMigrationTable(client);
    const res = await client.query(
      `SELECT id FROM schema_migrations ORDER BY applied_at DESC, id DESC LIMIT $1`,
      [steps]
    );

    for (const row of res.rows) {
      const mig = MIGRATIONS.find((m) => m.id === row.id);
      if (!mig) continue;
      await client.query('BEGIN');
      try {
        await mig.down(client);
        await client.query(`DELETE FROM schema_migrations WHERE id = $1`, [mig.id]);
        await client.query('COMMIT');
        rolledBack.push(mig.id);
      } catch (err) {
        await client.query('ROLLBACK');
        throw new Error(`Rollback of ${mig.id} failed: ${err.message}`);
      }
    }
    return rolledBack;
  } finally {
    client.release();
  }
};

export const getMigrationStatus = async () => {
  const pool = getPgPool({ admin: true });
  const client = await pool.connect();
  try {
    await ensureMigrationTable(client);
    const res = await client.query(`SELECT id, applied_at FROM schema_migrations ORDER BY id ASC`);
    const appliedMap = new Map(res.rows.map((r) => [r.id, r.applied_at]));
    return MIGRATIONS.map((m) => ({
      id: m.id,
      applied: appliedMap.has(m.id),
      appliedAt: appliedMap.get(m.id) || null,
    }));
  } finally {
    client.release();
  }
};

const isDirectCli =
  typeof process !== 'undefined' &&
  Boolean(process.argv[1]) &&
  pathToFileURL(process.argv[1]).href === import.meta.url;

if (isDirectCli) {
  const cmd = process.argv[2] || 'status';
  try {
    await connectPostgres({ admin: true });
    if (cmd === 'up') {
      const applied = await runMigrationsUp();
      console.log(JSON.stringify({ action: 'migrate', applied }, null, 2));
    } else if (cmd === 'down') {
      const steps = Math.max(1, Number(process.argv[3] || 1));
      const rolledBack = await rollbackLastMigration({ steps });
      console.log(JSON.stringify({ action: 'rollback', rolledBack }, null, 2));
    } else if (cmd === 'status') {
      const status = await getMigrationStatus();
      console.log(JSON.stringify({ action: 'status', migrations: status }, null, 2));
    } else {
      console.error(`Unknown migration command: ${cmd}`);
      process.exitCode = 1;
    }
  } finally {
    await disconnectPostgres();
  }
}
