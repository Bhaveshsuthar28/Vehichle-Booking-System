export const id = '006_security_and_password_reset';

export async function up(client) {
  await client.query(`
    ALTER TABLE users
      ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 0 CHECK (token_version >= 0);
  `);

  await client.query(`
    CREATE TABLE IF NOT EXISTS password_reset_otps (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      email VARCHAR(255) NOT NULL,
      account_type VARCHAR(16) NOT NULL CHECK (account_type IN ('user', 'captain')),
      otp_hash CHAR(64) NOT NULL,
      reset_token_hash CHAR(64),
      expires_at TIMESTAMPTZ NOT NULL,
      reset_expires_at TIMESTAMPTZ,
      attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
      send_window_count INTEGER NOT NULL DEFAULT 1 CHECK (send_window_count >= 0),
      send_window_started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      last_sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      verified_at TIMESTAMPTZ,
      consumed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (email, account_type)
    );
  `);

  await client.query(
    `CREATE INDEX IF NOT EXISTS idx_password_reset_expires ON password_reset_otps (expires_at);`
  );

  const appUser = process.env.POSTGRES_APP_USER || 'ridemesh_app';
  if (/^[a-z_][a-z0-9_]{1,62}$/.test(appUser)) {
    await client.query(`
      GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE password_reset_otps TO "${appUser}";
    `);
  }
}

export async function down(client) {
  await client.query(`DROP TABLE IF EXISTS password_reset_otps CASCADE;`);
  await client.query(`ALTER TABLE users DROP COLUMN IF EXISTS token_version;`);
}
