export const id = '004_citus_distribution_and_permissions';

const parseWorkerNodes = () => {
  const raw = process.env.CITUS_WORKERS || 'pg_worker_1:5432,pg_worker_2:5432,pg_worker_3:5432';
  return raw
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const [host, portStr] = entry.split(':');
      return { host: host.trim(), port: Number(portStr || 5432) };
    });
};

export async function up(client) {
  // Check if running on a Citus coordinator where citus_add_node is available
  const citusCheck = await client.query(`SELECT to_regproc('citus_add_node') AS fn`);
  const hasCitus = Boolean(citusCheck.rows?.[0]?.fn);

  if (hasCitus && process.env.CITUS_SKIP_DISTRIBUTION !== 'true') {
    const existingNodesRes = await client.query(`SELECT nodename, nodeport FROM pg_dist_node`);
    const existingKeys = new Set(
      existingNodesRes.rows.map((r) => `${r.nodename}:${Number(r.nodeport)}`)
    );

    const workers = parseWorkerNodes();
    for (const worker of workers) {
      if (!existingKeys.has(`${worker.host}:${worker.port}`)) {
        try {
          await client.query(`SELECT citus_add_node($1, $2)`, [worker.host, worker.port]);
        } catch (err) {
          throw new Error(
            `Failed to register Citus worker ${worker.host}:${worker.port}: ${err.message}`
          );
        }
      }
    }

    const shardCount = Math.max(4, Number(process.env.CITUS_SHARD_COUNT || 32));
    await client.query(`SET citus.shard_count = ${shardCount}`);

    // Convert static catalog tables to Citus reference tables
    await client.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_dist_partition WHERE logicalrelid = 'vehicle_types'::regclass) THEN
          PERFORM create_reference_table('vehicle_types');
        END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_dist_partition WHERE logicalrelid = 'supported_currencies'::regclass) THEN
          PERFORM create_reference_table('supported_currencies');
        END IF;
      END $$;
    `);

    // Distribute ride-centric tables colocated by ride identifier across shards
    await client.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_dist_partition WHERE logicalrelid = 'rides'::regclass) THEN
          PERFORM create_distributed_table('rides', 'id');
        END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_dist_partition WHERE logicalrelid = 'ride_offers'::regclass) THEN
          PERFORM create_distributed_table('ride_offers', 'ride_id', colocate_with => 'rides');
        END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_dist_partition WHERE logicalrelid = 'ride_events'::regclass) THEN
          PERFORM create_distributed_table('ride_events', 'ride_id', colocate_with => 'rides');
        END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_dist_partition WHERE logicalrelid = 'payments'::regclass) THEN
          PERFORM create_distributed_table('payments', 'ride_id', colocate_with => 'rides');
        END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_dist_partition WHERE logicalrelid = 'payment_transactions'::regclass) THEN
          PERFORM create_distributed_table('payment_transactions', 'ride_id', colocate_with => 'rides');
        END IF;
      END $$;
    `);
  }

  // Least-privilege runtime grants for application role & Citus inter-node authinfo
  const appUser = process.env.POSTGRES_APP_USER || 'ridemesh_app';
  const appPassword = process.env.POSTGRES_APP_PASSWORD || 'ridemesh_dev_app_pw';
  if (/^[a-z_][a-z0-9_]{1,62}$/.test(appUser)) {
    await client.query(`
      GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO "${appUser}";
      GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO "${appUser}";
    `);

    if (hasCitus && process.env.CITUS_SKIP_DISTRIBUTION !== 'true') {
      const escapedPw = appPassword.replace(/'/g, "''");
      await client.query(`
        SELECT run_command_on_workers(format(
          $cmd$
          DO $$
          BEGIN
            IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = %L) THEN
              EXECUTE format('CREATE ROLE %%I WITH LOGIN PASSWORD %%L NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT', %L, %L);
            END IF;
          END $$;
          $cmd$,
          '${appUser}', '${appUser}', '${escapedPw}'
        ));
      `);

      // Register cluster-wide (nodeid = 0) scram-sha-256 authinfo for Citus coordinator->worker pooling
      await client.query(
        `
        INSERT INTO pg_dist_authinfo (nodeid, rolename, authinfo)
        VALUES (0, $1, $2)
        ON CONFLICT (nodeid, rolename) DO UPDATE SET authinfo = EXCLUDED.authinfo
        `,
        [appUser, `password=${appPassword}`]
      );
    }
  }
}

export async function down(client) {
  const citusCheck = await client.query(`SELECT to_regproc('undistribute_table') AS fn`);
  if (citusCheck.rows?.[0]?.fn) {
    for (const tbl of [
      'payment_transactions',
      'payments',
      'ride_events',
      'ride_offers',
      'rides',
      'supported_currencies',
      'vehicle_types',
    ]) {
      await client.query(`
        DO $$
        BEGIN
          IF EXISTS (SELECT 1 FROM pg_dist_partition WHERE logicalrelid = '${tbl}'::regclass) THEN
            PERFORM undistribute_table('${tbl}'::regclass);
          END IF;
        EXCEPTION WHEN OTHERS THEN
          -- Ignore during reverse teardown if already undistributed or dependent order
          NULL;
        END $$;
      `);
    }
  }
}
