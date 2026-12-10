import pg from 'pg';
import { logger } from '../utils/logger.js';

const { Pool } = pg;

let appPool = null;
let adminPool = null;
let pgReady = false;

const getDatabaseName = () => {
  if (process.env.POSTGRES_DB_TEST && process.env.NODE_ENV === 'test') {
    return process.env.POSTGRES_DB_TEST;
  }
  if (process.env.NODE_ENV === 'test') {
    return 'ridemesh_test';
  }
  return process.env.POSTGRES_DB || 'ridemesh';
};

export const buildPgConnectionConfig = ({ admin = false } = {}) => {
  const host = process.env.POSTGRES_HOST || '127.0.0.1';
  const port = Number(process.env.POSTGRES_PORT || 5432);
  const database = getDatabaseName();

  if (admin && process.env.POSTGRES_ADMIN_URL) {
    return { connectionString: process.env.POSTGRES_ADMIN_URL };
  }
  if (!admin && process.env.DATABASE_URL && process.env.NODE_ENV !== 'test') {
    return { connectionString: process.env.DATABASE_URL };
  }
  if (!admin && process.env.DATABASE_URL_TEST && process.env.NODE_ENV === 'test') {
    return { connectionString: process.env.DATABASE_URL_TEST };
  }

  return {
    host,
    port,
    database,
    user: admin
      ? process.env.POSTGRES_ADMIN_USER || 'ridemesh_admin'
      : process.env.POSTGRES_APP_USER || process.env.POSTGRES_ADMIN_USER || 'ridemesh_app',
    password: admin
      ? process.env.POSTGRES_ADMIN_PASSWORD || 'ridemesh_dev_admin_pw'
      : process.env.POSTGRES_APP_PASSWORD ||
        process.env.POSTGRES_ADMIN_PASSWORD ||
        'ridemesh_dev_app_pw',
    max: admin ? 5 : Math.max(2, Number(process.env.PG_POOL_MAX || 20)),
    min: admin ? 1 : Math.max(0, Number(process.env.PG_POOL_MIN || 2)),
    idleTimeoutMillis: Number(process.env.PG_IDLE_TIMEOUT_MS || 30_000),
    connectionTimeoutMillis: Number(process.env.PG_CONNECTION_TIMEOUT_MS || 5_000),
    statement_timeout: admin ? 60_000 : Number(process.env.PG_STATEMENT_TIMEOUT_MS || 10_000),
    application_name: admin ? 'ridemesh-migrator' : 'ridemesh-backend',
  };
};

export const getPgPool = ({ admin = false } = {}) => {
  if (admin) {
    if (!adminPool) {
      adminPool = new Pool(buildPgConnectionConfig({ admin: true }));
      adminPool.on('error', (err) => {
        logger.error('PostgreSQL admin pool error', { message: err?.message });
      });
    }
    return adminPool;
  }

  if (!appPool) {
    appPool = new Pool(buildPgConnectionConfig({ admin: false }));
    appPool.on('error', (err) => {
      pgReady = false;
      logger.error('PostgreSQL application pool error', { message: err?.message });
    });
  }
  return appPool;
};

export const connectPostgres = async ({ admin = false } = {}) => {
  const pool = getPgPool({ admin });
  const client = await pool.connect();
  try {
    await client.query('SELECT 1');
    if (!admin) pgReady = true;
    logger.info('PostgreSQL connected', {
      role: admin ? 'admin' : 'app',
      database: getDatabaseName(),
    });
    return pool;
  } finally {
    client.release();
  }
};

export const pingPostgres = async () => {
  try {
    const pool = getPgPool({ admin: false });
    const res = await pool.query('SELECT 1 AS ok');
    pgReady = res.rows?.[0]?.ok === 1;
    return pgReady;
  } catch {
    pgReady = false;
    return false;
  }
};

export const isPostgresReady = () => pgReady;

const SLOW_QUERY_THRESHOLD_MS = Math.max(50, Number(process.env.SLOW_QUERY_THRESHOLD_MS || 250));

export const getPgPoolStats = () => ({
  ready: pgReady,
  app: appPool
    ? {
        totalCount: appPool.totalCount,
        idleCount: appPool.idleCount,
        waitingCount: appPool.waitingCount,
      }
    : { totalCount: 0, idleCount: 0, waitingCount: 0 },
  admin: adminPool
    ? {
        totalCount: adminPool.totalCount,
        idleCount: adminPool.idleCount,
        waitingCount: adminPool.waitingCount,
      }
    : { totalCount: 0, idleCount: 0, waitingCount: 0 },
});

export const getCitusWorkerHealth = async () => {
  try {
    const pool = getPgPool({ admin: false });
    const res = await pool.query(
      `SELECT count(*) FILTER (WHERE isactive)::int AS active_workers, count(*)::int AS total_workers FROM pg_dist_node WHERE groupid > 0`
    );
    return {
      citusAvailable: true,
      activeWorkers: Number(res.rows[0]?.active_workers || 0),
      totalWorkers: Number(res.rows[0]?.total_workers || 0),
    };
  } catch {
    return { citusAvailable: false, activeWorkers: 0, totalWorkers: 0 };
  }
};

export const pgQuery = async (text, params = [], { admin = false } = {}) => {
  const started = performance.now();
  try {
    return await getPgPool({ admin }).query(text, params);
  } finally {
    const elapsedMs = performance.now() - started;
    if (elapsedMs >= SLOW_QUERY_THRESHOLD_MS) {
      logger.warn('Slow PostgreSQL query detected', {
        durationMs: Number(elapsedMs.toFixed(2)),
        queryHead: String(text || '').trim().split(/\s+/).slice(0, 4).join(' '),
      });
    }
  }
};

/**
 * Executes a callback inside an explicit PostgreSQL transaction with automatic rollback,
 * configurable isolation level, statement timeout, and optional transient deadlock retry.
 */
export const withPgTransaction = async (
  fn,
  { isolationLevel = 'READ COMMITTED', timeoutMs = 8000, maxRetries = 5, admin = false } = {}
) => {
  const pool = getPgPool({ admin });
  let attempt = 0;

  while (true) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      if (isolationLevel && isolationLevel !== 'READ COMMITTED') {
        await client.query(`SET TRANSACTION ISOLATION LEVEL ${isolationLevel}`);
      }
      if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
        await client.query(`SET LOCAL statement_timeout = ${Math.floor(timeoutMs)}`);
      }
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Ignore rollback failure when connection already dropped
      }
      const retryable = error?.code === '40P01' || error?.code === '40001';
      if (retryable && attempt < maxRetries) {
        attempt += 1;
        const jitterMs = 20 + Math.floor(Math.random() * 40) * attempt;
        await new Promise((r) => setTimeout(r, jitterMs));
        continue;
      }
      throw error;
    } finally {
      client.release();
    }
  }
};

export const disconnectPostgres = async () => {
  pgReady = false;
  const tasks = [];
  if (appPool) {
    const p = appPool;
    appPool = null;
    tasks.push(p.end().catch(() => {}));
  }
  if (adminPool) {
    const p = adminPool;
    adminPool = null;
    tasks.push(p.end().catch(() => {}));
  }
  await Promise.all(tasks);
};
