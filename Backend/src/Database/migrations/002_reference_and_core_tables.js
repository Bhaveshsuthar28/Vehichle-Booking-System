export const id = '002_reference_and_core_tables';

export async function up(client) {
  // Static lookup / Citus reference candidates
  await client.query(`
    CREATE TABLE IF NOT EXISTS vehicle_types (
      code VARCHAR(16) PRIMARY KEY CHECK (code IN ('bike', 'auto', 'car')),
      display_name VARCHAR(32) NOT NULL,
      default_capacity INTEGER NOT NULL CHECK (default_capacity BETWEEN 1 AND 12),
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await client.query(`
    INSERT INTO vehicle_types (code, display_name, default_capacity)
    VALUES
      ('bike', 'Bike', 1),
      ('auto', 'Auto', 3),
      ('car', 'Cab', 4)
    ON CONFLICT (code) DO NOTHING;
  `);

  await client.query(`
    CREATE TABLE IF NOT EXISTS supported_currencies (
      code CHAR(3) PRIMARY KEY CHECK (code ~ '^[A-Z]{3}$'),
      symbol VARCHAR(8) NOT NULL,
      minor_unit_factor INTEGER NOT NULL DEFAULT 100 CHECK (minor_unit_factor > 0),
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await client.query(`
    INSERT INTO supported_currencies (code, symbol, minor_unit_factor)
    VALUES
      ('INR', '₹', 100),
      ('USD', '$', 100)
    ON CONFLICT (code) DO NOTHING;
  `);

  // Core users table (shared auth identity; password stored solely as bcrypt hash)
  await client.query(`
    CREATE TABLE IF NOT EXISTS users (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      legacy_mongo_id VARCHAR(24) UNIQUE,
      first_name VARCHAR(120) NOT NULL CHECK (char_length(trim(first_name)) >= 3),
      last_name VARCHAR(120) CHECK (last_name IS NULL OR char_length(trim(last_name)) >= 3),
      email VARCHAR(255) NOT NULL UNIQUE,
      phone VARCHAR(32) UNIQUE,
      password_hash TEXT NOT NULL,
      role VARCHAR(16) NOT NULL CHECK (role IN ('user', 'captain', 'admin')),
      account_status VARCHAR(24) NOT NULL DEFAULT 'active'
        CHECK (account_status IN ('active', 'suspended', 'deleted')),
      socket_id VARCHAR(128),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      deleted_at TIMESTAMPTZ
    );
  `);

  // Passengers profile + latest location
  await client.query(`
    CREATE TABLE IF NOT EXISTS passengers (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
      legacy_mongo_id VARCHAR(24) UNIQUE,
      last_location GEOGRAPHY(Point, 4326),
      location_updated_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  // Captains profile (status synchronized with Redis presence)
  await client.query(`
    CREATE TABLE IF NOT EXISTS captains (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
      legacy_mongo_id VARCHAR(24) UNIQUE,
      verification_status VARCHAR(24) NOT NULL DEFAULT 'verified'
        CHECK (verification_status IN ('pending', 'verified', 'rejected')),
      availability_status VARCHAR(24) NOT NULL DEFAULT 'inactive'
        CHECK (availability_status IN ('active', 'inactive')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  // Vehicles (strict 1:1 with existing Captain schema; extensible to 1:N later)
  await client.query(`
    CREATE TABLE IF NOT EXISTS vehicles (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      captain_id UUID NOT NULL UNIQUE REFERENCES captains(id) ON DELETE CASCADE,
      vehicle_type VARCHAR(16) NOT NULL REFERENCES vehicle_types(code),
      registration_number VARCHAR(32) NOT NULL UNIQUE,
      color VARCHAR(64) NOT NULL CHECK (char_length(trim(color)) >= 3),
      model VARCHAR(64),
      capacity INTEGER NOT NULL CHECK (capacity BETWEEN 1 AND 12),
      verification_status VARCHAR(24) NOT NULL DEFAULT 'verified'
        CHECK (verification_status IN ('pending', 'verified', 'rejected')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  // Durable captain GPS snapshot backed by PostGIS GiST spatial index
  await client.query(`
    CREATE TABLE IF NOT EXISTS captain_locations (
      captain_id UUID PRIMARY KEY REFERENCES captains(id) ON DELETE CASCADE,
      location GEOGRAPHY(Point, 4326) NOT NULL,
      accuracy_m NUMERIC(8, 2),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  // Revoked JWT store keyed by SHA-256 token hash (never stores raw JWT)
  await client.query(`
    CREATE TABLE IF NOT EXISTS token_blacklist (
      token_hash CHAR(64) PRIMARY KEY,
      expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '24 hours'),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  // Coordinator lock tables enforcing single active ride per passenger and per captain globally
  await client.query(`
    CREATE TABLE IF NOT EXISTS passenger_active_rides (
      passenger_id UUID PRIMARY KEY REFERENCES passengers(id) ON DELETE CASCADE,
      ride_id UUID NOT NULL UNIQUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await client.query(`
    CREATE TABLE IF NOT EXISTS captain_active_rides (
      captain_id UUID PRIMARY KEY REFERENCES captains(id) ON DELETE CASCADE,
      ride_id UUID NOT NULL UNIQUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  // Indexes
  await client.query(`CREATE INDEX IF NOT EXISTS idx_users_email_active ON users (lower(email)) WHERE deleted_at IS NULL;`);
  await client.query(`CREATE INDEX IF NOT EXISTS idx_captains_availability ON captains (availability_status, verification_status);`);
  await client.query(`CREATE INDEX IF NOT EXISTS idx_vehicles_type_verified ON vehicles (vehicle_type, verification_status);`);
  await client.query(`CREATE INDEX IF NOT EXISTS idx_captain_locations_gist ON captain_locations USING GIST (location);`);
  await client.query(`CREATE INDEX IF NOT EXISTS idx_captain_locations_updated ON captain_locations (updated_at DESC);`);
  await client.query(`CREATE INDEX IF NOT EXISTS idx_passengers_loc_gist ON passengers USING GIST (last_location);`);
  await client.query(`CREATE INDEX IF NOT EXISTS idx_token_blacklist_expires ON token_blacklist (expires_at);`);
}

export async function down(client) {
  await client.query(`DROP TABLE IF EXISTS captain_active_rides CASCADE;`);
  await client.query(`DROP TABLE IF EXISTS passenger_active_rides CASCADE;`);
  await client.query(`DROP TABLE IF EXISTS token_blacklist CASCADE;`);
  await client.query(`DROP TABLE IF EXISTS captain_locations CASCADE;`);
  await client.query(`DROP TABLE IF EXISTS vehicles CASCADE;`);
  await client.query(`DROP TABLE IF EXISTS captains CASCADE;`);
  await client.query(`DROP TABLE IF EXISTS passengers CASCADE;`);
  await client.query(`DROP TABLE IF EXISTS users CASCADE;`);
  await client.query(`DROP TABLE IF EXISTS supported_currencies CASCADE;`);
  await client.query(`DROP TABLE IF EXISTS vehicle_types CASCADE;`);
}
