export const id = '001_roles_and_extensions';

const SAFE_IDENTIFIER = /^[a-z_][a-z0-9_]{1,62}$/;

export async function up(client) {
  await client.query(`CREATE EXTENSION IF NOT EXISTS citus;`);
  await client.query(`CREATE EXTENSION IF NOT EXISTS postgis;`);
  await client.query(`CREATE EXTENSION IF NOT EXISTS pgcrypto;`);
  await client.query(`CREATE EXTENSION IF NOT EXISTS pg_stat_statements;`);

  const appUser = process.env.POSTGRES_APP_USER || 'ridemesh_app';
  const appPassword = process.env.POSTGRES_APP_PASSWORD || 'ridemesh_dev_app_pw';

  if (!SAFE_IDENTIFIER.test(appUser)) {
    throw new Error(`Invalid POSTGRES_APP_USER identifier: ${appUser}`);
  }

  const escapedPw = appPassword.replace(/'/g, "''");
  await client.query(`
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${appUser}') THEN
        EXECUTE format(
          'CREATE ROLE %I WITH LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT',
          '${appUser}',
          '${escapedPw}'
        );
      END IF;
    END
    $$;
  `);

  const dbRes = await client.query('SELECT current_database() AS db_name');
  const dbName = dbRes.rows[0].db_name;
  await client.query(`GRANT CONNECT ON DATABASE "${dbName}" TO "${appUser}";`);
  await client.query(`GRANT USAGE ON SCHEMA public TO "${appUser}";`);
}

export async function down(client) {
  const appUser = process.env.POSTGRES_APP_USER || 'ridemesh_app';
  if (SAFE_IDENTIFIER.test(appUser)) {
    await client.query(`
      DO $$
      BEGIN
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${appUser}') THEN
          REVOKE USAGE ON SCHEMA public FROM "${appUser}";
        END IF;
      END
      $$;
    `);
  }
}
