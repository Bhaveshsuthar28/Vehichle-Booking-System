import { pathToFileURL } from 'node:url';
import dotenv from 'dotenv';
import { connectPostgres, disconnectPostgres, getPgPool } from '../../config/database.pg.js';

dotenv.config({ path: new URL('../../../.env', import.meta.url) });

export const verifyDistributedCluster = async () => {
  const pool = getPgPool({ admin: true });

  const [versions, nodes, partitions, shards, counts] = await Promise.all([
    pool.query(`
      SELECT
        version() AS pg_version,
        (SELECT extversion FROM pg_extension WHERE extname = 'citus') AS citus_version,
        PostGIS_Full_Version() AS postgis_version
    `),
    pool.query(`
      SELECT nodeid, nodename, nodeport, noderole, isactive
      FROM pg_dist_node
      ORDER BY nodeid ASC
    `),
    pool.query(`
      SELECT
        logicalrelid::text AS table_name,
        partmethod,
        colocationid,
        repmodel
      FROM pg_dist_partition
      ORDER BY table_name ASC
    `),
    pool.query(`
      SELECT
        s.table_name::text AS table_name,
        count(DISTINCT s.shardid)::int AS shard_count,
        s.nodename,
        count(*)::int AS placements
      FROM citus_shards s
      GROUP BY s.table_name::text, s.nodename
      ORDER BY table_name ASC, s.nodename ASC
    `),
    pool.query(`
      SELECT
        (SELECT count(*)::int FROM users) AS users,
        (SELECT count(*)::int FROM passengers) AS passengers,
        (SELECT count(*)::int FROM captains) AS captains,
        (SELECT count(*)::int FROM vehicles) AS vehicles,
        (SELECT count(*)::int FROM rides) AS rides,
        (SELECT count(*)::int FROM ride_offers) AS ride_offers,
        (SELECT count(*)::int FROM ride_events) AS ride_events
    `),
  ]);

  return {
    versions: versions.rows[0],
    nodes: nodes.rows,
    partitions: partitions.rows,
    shardDistribution: shards.rows,
    tableCounts: counts.rows[0],
  };
};

if (
  typeof process !== 'undefined' &&
  Boolean(process.argv[1]) &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  try {
    await connectPostgres({ admin: true });
    const report = await verifyDistributedCluster();
    console.log(JSON.stringify(report, null, 2));
  } finally {
    await disconnectPostgres();
  }
}
