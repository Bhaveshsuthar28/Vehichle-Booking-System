export const id = '007_india_vehicle_fare_tracking';

export async function up(client) {
  // 1. Enhance vehicles with normalized registration & validation metadata
  await client.query(`
    ALTER TABLE vehicles
      ADD COLUMN IF NOT EXISTS normalized_plate VARCHAR(32),
      ADD COLUMN IF NOT EXISTS registration_format VARCHAR(16) NOT NULL DEFAULT 'STANDARD',
      ADD COLUMN IF NOT EXISTS state_code VARCHAR(8),
      ADD COLUMN IF NOT EXISTS rto_code VARCHAR(8),
      ADD COLUMN IF NOT EXISTS validation_level VARCHAR(32) NOT NULL DEFAULT 'STRUCTURAL_VALIDATED',
      ADD COLUMN IF NOT EXISTS official_verification_status VARCHAR(48) NOT NULL DEFAULT 'OFFICIAL_VERIFICATION_PENDING',
      ADD COLUMN IF NOT EXISTS external_verification_ref VARCHAR(128),
      ADD COLUMN IF NOT EXISTS verified_at TIMESTAMPTZ;
  `);

  await client.query(`
    UPDATE vehicles
    SET normalized_plate = UPPER(REGEXP_REPLACE(registration_number, '[\\s-]+', '', 'g'))
    WHERE normalized_plate IS NULL;
  `);

  await client.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_vehicles_normalized_plate_unique
    ON vehicles (normalized_plate);
  `);

  // 2. Vehicle verification & correction audit history
  await client.query(`
    CREATE TABLE IF NOT EXISTS vehicle_verification_audit (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      vehicle_id UUID NOT NULL REFERENCES vehicles(id) ON DELETE CASCADE,
      captain_id UUID NOT NULL REFERENCES captains(id) ON DELETE CASCADE,
      previous_plate VARCHAR(32),
      new_plate VARCHAR(32) NOT NULL,
      registration_format VARCHAR(16) NOT NULL,
      validation_level VARCHAR(32) NOT NULL,
      official_verification_status VARCHAR(48) NOT NULL,
      provider VARCHAR(64),
      external_ref VARCHAR(128),
      actor_role VARCHAR(16) NOT NULL,
      notes TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await client.query(
    `CREATE INDEX IF NOT EXISTS idx_vehicle_audit_captain ON vehicle_verification_audit (captain_id, created_at DESC);`
  );

  // 3. Configurable Indian City Pricing Profiles
  await client.query(`
    CREATE TABLE IF NOT EXISTS city_pricing_profiles (
      city_code VARCHAR(32) PRIMARY KEY,
      city_name VARCHAR(64) NOT NULL,
      state_name VARCHAR(64) NOT NULL,
      center_lat DOUBLE PRECISION,
      center_lng DOUBLE PRECISION,
      service_radius_km NUMERIC(6, 2) NOT NULL DEFAULT 35,
      config_version INTEGER NOT NULL DEFAULT 1,
      config JSONB NOT NULL,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      effective_from TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  // 4. Server-side immutable Fare Quotes
  await client.query(`
    CREATE TABLE IF NOT EXISTS fare_quotes (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      passenger_id UUID NOT NULL,
      city_code VARCHAR(32) NOT NULL,
      config_version INTEGER NOT NULL,
      vehicle_type VARCHAR(16) NOT NULL REFERENCES vehicle_types(code),
      passenger_count INTEGER NOT NULL DEFAULT 1 CHECK (passenger_count BETWEEN 1 AND 4),
      pickup_address TEXT NOT NULL,
      destination_address TEXT NOT NULL,
      pickup_lat DOUBLE PRECISION,
      pickup_lng DOUBLE PRECISION,
      dest_lat DOUBLE PRECISION,
      dest_lng DOUBLE PRECISION,
      distance_km NUMERIC(10, 2) NOT NULL CHECK (distance_km >= 0),
      duration_min NUMERIC(10, 2) NOT NULL CHECK (duration_min >= 0),
      currency CHAR(3) NOT NULL DEFAULT 'INR' REFERENCES supported_currencies(code),
      breakdown JSONB NOT NULL,
      final_fare_paise INTEGER NOT NULL CHECK (final_fare_paise >= 0),
      expires_at TIMESTAMPTZ NOT NULL,
      consumed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await client.query(
    `CREATE INDEX IF NOT EXISTS idx_fare_quotes_passenger ON fare_quotes (passenger_id, created_at DESC);`
  );

  // 5. Enhance distributed rides table with capacity, fare quote lineage, arrival & tracking sequence
  await client.query(`
    ALTER TABLE rides
      ADD COLUMN IF NOT EXISTS passenger_count INTEGER NOT NULL DEFAULT 1,
      ADD COLUMN IF NOT EXISTS fare_quote_id UUID,
      ADD COLUMN IF NOT EXISTS pricing_version INTEGER,
      ADD COLUMN IF NOT EXISTS city_code VARCHAR(32),
      ADD COLUMN IF NOT EXISTS fare_breakdown JSONB,
      ADD COLUMN IF NOT EXISTS waiting_charge_paise INTEGER NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS cancellation_fee_paise INTEGER NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS arrived_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS last_location_seq INTEGER NOT NULL DEFAULT 0;
  `);

  const appUser = process.env.POSTGRES_APP_USER || 'ridemesh_app';
  if (/^[a-z_][a-z0-9_]{1,62}$/.test(appUser)) {
    await client.query(`
      GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE vehicle_verification_audit TO "${appUser}";
      GRANT SELECT, INSERT, UPDATE ON TABLE city_pricing_profiles TO "${appUser}";
      GRANT SELECT, INSERT, UPDATE ON TABLE fare_quotes TO "${appUser}";
    `);
  }
}

export async function down(client) {
  await client.query(`
    ALTER TABLE rides
      DROP COLUMN IF EXISTS last_location_seq,
      DROP COLUMN IF EXISTS arrived_at,
      DROP COLUMN IF EXISTS cancellation_fee_paise,
      DROP COLUMN IF EXISTS waiting_charge_paise,
      DROP COLUMN IF EXISTS fare_breakdown,
      DROP COLUMN IF EXISTS city_code,
      DROP COLUMN IF EXISTS pricing_version,
      DROP COLUMN IF EXISTS fare_quote_id,
      DROP COLUMN IF EXISTS passenger_count;
  `);
  await client.query(`DROP TABLE IF EXISTS fare_quotes CASCADE;`);
  await client.query(`DROP TABLE IF EXISTS city_pricing_profiles CASCADE;`);
  await client.query(`DROP TABLE IF EXISTS vehicle_verification_audit CASCADE;`);
  await client.query(`DROP INDEX IF EXISTS idx_vehicles_normalized_plate_unique;`);
  await client.query(`
    ALTER TABLE vehicles
      DROP COLUMN IF EXISTS verified_at,
      DROP COLUMN IF EXISTS external_verification_ref,
      DROP COLUMN IF EXISTS official_verification_status,
      DROP COLUMN IF EXISTS validation_level,
      DROP COLUMN IF EXISTS rto_code,
      DROP COLUMN IF EXISTS state_code,
      DROP COLUMN IF EXISTS registration_format,
      DROP COLUMN IF EXISTS normalized_plate;
  `);
}
