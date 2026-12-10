export const id = '003_rides_postgis_and_financial_tables';

export async function up(client) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS rides (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      legacy_mongo_id VARCHAR(24),
      passenger_id UUID NOT NULL,
      captain_id UUID,
      vehicle_type VARCHAR(16) NOT NULL REFERENCES vehicle_types(code),
      pickup_address TEXT NOT NULL,
      destination_address TEXT NOT NULL,
      pickup_location GEOGRAPHY(Point, 4326),
      destination_location GEOGRAPHY(Point, 4326),
      fare_amount NUMERIC(12, 2) NOT NULL CHECK (fare_amount >= 0),
      currency CHAR(3) NOT NULL DEFAULT 'INR' REFERENCES supported_currencies(code),
      distance_meters NUMERIC(12, 2) CHECK (distance_meters IS NULL OR distance_meters >= 0),
      duration_seconds NUMERIC(12, 2) CHECK (duration_seconds IS NULL OR duration_seconds >= 0),
      status VARCHAR(24) NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'accepted', 'ongoing', 'completed', 'cancelled', 'no_captain_found')),
      otp_code VARCHAR(10) NOT NULL,
      otp_hash CHAR(64) NOT NULL,
      otp_attempts INTEGER NOT NULL DEFAULT 0 CHECK (otp_attempts >= 0),
      otp_locked_until TIMESTAMPTZ,
      idempotency_key VARCHAR(128),
      cancelled_by VARCHAR(16) CHECK (cancelled_by IS NULL OR cancelled_by IN ('user', 'captain')),
      cancellation_reason VARCHAR(300),
      requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      accepted_at TIMESTAMPTZ,
      started_at TIMESTAMPTZ,
      completed_at TIMESTAMPTZ,
      cancelled_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await client.query(`
    CREATE TABLE IF NOT EXISTS ride_offers (
      id UUID NOT NULL DEFAULT gen_random_uuid(),
      ride_id UUID NOT NULL REFERENCES rides(id) ON DELETE CASCADE,
      captain_id UUID NOT NULL,
      offer_status VARCHAR(32) NOT NULL DEFAULT 'PENDING'
        CHECK (offer_status IN ('PENDING', 'ACCEPTED', 'REJECTED', 'EXPIRED', 'CANCELLED', 'LOST_TO_OTHER_CAPTAIN')),
      distance_to_pickup_km NUMERIC(8, 2),
      offered_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      expires_at TIMESTAMPTZ,
      responded_at TIMESTAMPTZ,
      PRIMARY KEY (ride_id, captain_id)
    );
  `);

  await client.query(`
    CREATE TABLE IF NOT EXISTS ride_events (
      id UUID NOT NULL DEFAULT gen_random_uuid(),
      ride_id UUID NOT NULL REFERENCES rides(id) ON DELETE CASCADE,
      event_type VARCHAR(48) NOT NULL,
      actor_role VARCHAR(16),
      actor_id UUID,
      previous_status VARCHAR(24),
      new_status VARCHAR(24),
      metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (ride_id, id)
    );
  `);

  await client.query(`
    CREATE TABLE IF NOT EXISTS payments (
      id UUID NOT NULL DEFAULT gen_random_uuid(),
      ride_id UUID NOT NULL REFERENCES rides(id) ON DELETE CASCADE,
      passenger_id UUID NOT NULL,
      amount NUMERIC(12, 2) NOT NULL CHECK (amount >= 0),
      currency CHAR(3) NOT NULL DEFAULT 'INR' REFERENCES supported_currencies(code),
      payment_method VARCHAR(32) NOT NULL DEFAULT 'cash',
      payment_status VARCHAR(24) NOT NULL DEFAULT 'pending'
        CHECK (payment_status IN ('pending', 'authorized', 'captured', 'failed', 'refunded', 'unavailable')),
      provider_reference VARCHAR(128),
      idempotency_key VARCHAR(128),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (ride_id, id),
      UNIQUE (ride_id)
    );
  `);

  await client.query(`
    CREATE TABLE IF NOT EXISTS payment_transactions (
      id UUID NOT NULL DEFAULT gen_random_uuid(),
      ride_id UUID NOT NULL,
      payment_id UUID NOT NULL,
      transaction_type VARCHAR(24) NOT NULL CHECK (transaction_type IN ('charge', 'capture', 'refund', 'void')),
      amount NUMERIC(12, 2) NOT NULL CHECK (amount >= 0),
      currency CHAR(3) NOT NULL DEFAULT 'INR' REFERENCES supported_currencies(code),
      status VARCHAR(24) NOT NULL CHECK (status IN ('pending', 'succeeded', 'failed')),
      provider_tx_id VARCHAR(128),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (ride_id, id),
      FOREIGN KEY (ride_id, payment_id) REFERENCES payments(ride_id, id) ON DELETE CASCADE
    );
  `);

  // Operational & Spatial Indexes
  await client.query(`CREATE INDEX IF NOT EXISTS idx_rides_passenger_created ON rides (passenger_id, created_at DESC);`);
  await client.query(`CREATE INDEX IF NOT EXISTS idx_rides_captain_created ON rides (captain_id, created_at DESC);`);
  await client.query(`CREATE INDEX IF NOT EXISTS idx_rides_status_created ON rides (status, created_at DESC);`);
  await client.query(`CREATE INDEX IF NOT EXISTS idx_rides_legacy_mongo_id ON rides (legacy_mongo_id) WHERE legacy_mongo_id IS NOT NULL;`);
  await client.query(`CREATE INDEX IF NOT EXISTS idx_rides_pickup_gist ON rides USING GIST (pickup_location);`);
  await client.query(`CREATE INDEX IF NOT EXISTS idx_rides_dest_gist ON rides USING GIST (destination_location);`);
  await client.query(`CREATE INDEX IF NOT EXISTS idx_rides_idempotency ON rides (passenger_id, idempotency_key) WHERE idempotency_key IS NOT NULL;`);
  await client.query(`CREATE INDEX IF NOT EXISTS idx_ride_offers_captain_status ON ride_offers (captain_id, offer_status, offered_at DESC);`);
  await client.query(`CREATE INDEX IF NOT EXISTS idx_ride_events_ride_time ON ride_events (ride_id, created_at ASC);`);
  await client.query(`CREATE INDEX IF NOT EXISTS idx_payments_provider_ref ON payments (ride_id, provider_reference) WHERE provider_reference IS NOT NULL;`);
}

export async function down(client) {
  await client.query(`DROP TABLE IF EXISTS payment_transactions CASCADE;`);
  await client.query(`DROP TABLE IF EXISTS payments CASCADE;`);
  await client.query(`DROP TABLE IF EXISTS ride_events CASCADE;`);
  await client.query(`DROP TABLE IF EXISTS ride_offers CASCADE;`);
  await client.query(`DROP TABLE IF EXISTS rides CASCADE;`);
}
