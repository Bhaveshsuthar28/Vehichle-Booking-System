import mongoose from 'mongoose';
import { getPgPool } from '../../config/database.pg.js';
import { isRedisReady, pingRedis } from '../../services/redis.service.js';

export const getStorageClient = () => {
  const raw = (process.env.DB_CLIENT || 'postgres').trim().toLowerCase();
  return raw === 'mongo' || raw === 'mongodb' ? 'mongo' : 'postgres';
};

export const getDatabaseHealthReport = async () => {
  const activeClient = getStorageClient();
  const report = {
    activeClient,
    mongo: {
      connected: mongoose.connection.readyState === 1,
      readyState: mongoose.connection.readyState,
    },
    redis: {
      connected: isRedisReady() ? await pingRedis() : false,
    },
    postgres: {
      connected: false,
      citusVersion: null,
      postgisVersion: null,
      activeWorkerCount: 0,
    },
  };

  try {
    const pool = getPgPool({ admin: false });
    const pingRes = await pool.query('SELECT 1 AS ok');
    report.postgres.connected = pingRes.rows?.[0]?.ok === 1;

    if (report.postgres.connected) {
      const metaRes = await pool.query(`
        SELECT
          (SELECT extversion FROM pg_extension WHERE extname = 'citus') AS citus_version,
          (SELECT extversion FROM pg_extension WHERE extname = 'postgis') AS postgis_version,
          (SELECT count(*)::int FROM pg_dist_node WHERE noderole = 'primary' AND isactive = true) AS worker_count
      `);
      const row = metaRes.rows?.[0];
      if (row) {
        report.postgres.citusVersion = row.citus_version || null;
        report.postgres.postgisVersion = row.postgis_version || null;
        report.postgres.activeWorkerCount = Number(row.worker_count || 0);
      }
    }
  } catch {
    report.postgres.connected = false;
  }

  return report;
};
