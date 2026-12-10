export const id = '005_email_otp_verifications';

export async function up(client) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS email_otp_verifications (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      email VARCHAR(255) NOT NULL UNIQUE,
      account_type VARCHAR(16) NOT NULL CHECK (account_type IN ('user', 'captain')),
      otp_hash CHAR(64) NOT NULL,
      pending_payload JSONB NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
      resend_count INTEGER NOT NULL DEFAULT 0 CHECK (resend_count >= 0),
      send_window_count INTEGER NOT NULL DEFAULT 1 CHECK (send_window_count >= 0),
      send_window_started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      last_sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      verified_at TIMESTAMPTZ,
      consumed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await client.query(
    `CREATE INDEX IF NOT EXISTS idx_email_otp_email_type ON email_otp_verifications (email, account_type);`
  );
  await client.query(
    `CREATE INDEX IF NOT EXISTS idx_email_otp_expires_at ON email_otp_verifications (expires_at);`
  );

  const appUser = process.env.POSTGRES_APP_USER || 'ridemesh_app';
  if (/^[a-z_][a-z0-9_]{1,62}$/.test(appUser)) {
    await client.query(`
      GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE email_otp_verifications TO "${appUser}";
    `);
  }
}

export async function down(client) {
  await client.query(`DROP TABLE IF EXISTS email_otp_verifications CASCADE;`);
}
