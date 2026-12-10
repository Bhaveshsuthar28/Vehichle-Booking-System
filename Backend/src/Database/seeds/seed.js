import dotenv from 'dotenv';
import bcrypt from 'bcrypt';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { connectPostgres, disconnectPostgres, withPgTransaction } from '../../config/database.pg.js';

dotenv.config({ path: new URL('../../../.env', import.meta.url) });

const sha256 = (val) => createHash('sha256').update(String(val)).digest('hex');

export const seedDevelopmentDatabase = async () => {
  await withPgTransaction(async (client) => {
    await client.query(`
      INSERT INTO vehicle_types (code, display_name, default_capacity)
      VALUES
        ('bike', 'Bike', 1),
        ('auto', 'Auto', 3),
        ('car', 'Cab', 4)
      ON CONFLICT (code) DO NOTHING;
    `);

    await client.query(`
      INSERT INTO supported_currencies (code, symbol, minor_unit_factor)
      VALUES
        ('INR', '₹', 100),
        ('USD', '$', 100)
      ON CONFLICT (code) DO NOTHING;
    `);

    const seedPwHash = await bcrypt.hash('password123', 10);

    // Idempotent development passenger seed
    const passengerUser = await client.query(
      `
      INSERT INTO users (first_name, last_name, email, password_hash, role)
      VALUES ($1, $2, $3, $4, 'user')
      ON CONFLICT (email) DO UPDATE SET updated_at = NOW()
      RETURNING id
      `,
      ['Aarav', 'Sharma', 'seed.passenger@ridemesh.dev', seedPwHash]
    );
    const paxUserId = passengerUser.rows[0].id;
    const paxRes = await client.query(
      `
      INSERT INTO passengers (user_id, last_location, location_updated_at)
      VALUES ($1, ST_SetSRID(ST_MakePoint(77.5946, 12.9716), 4326)::geography, NOW())
      ON CONFLICT (user_id) DO UPDATE SET updated_at = NOW()
      RETURNING id
      `,
      [paxUserId]
    );

    // Idempotent development captain + vehicle + PostGIS location seed
    const captainUser = await client.query(
      `
      INSERT INTO users (first_name, last_name, email, password_hash, role)
      VALUES ($1, $2, $3, $4, 'captain')
      ON CONFLICT (email) DO UPDATE SET updated_at = NOW()
      RETURNING id
      `,
      ['Vikram', 'Patel', 'seed.captain@ridemesh.dev', seedPwHash]
    );
    const capUserId = captainUser.rows[0].id;
    const capRes = await client.query(
      `
      INSERT INTO captains (user_id, verification_status, availability_status)
      VALUES ($1, 'verified', 'inactive')
      ON CONFLICT (user_id) DO UPDATE SET updated_at = NOW()
      RETURNING id
      `,
      [capUserId]
    );
    const captainId = capRes.rows[0].id;

    await client.query(
      `
      INSERT INTO vehicles (captain_id, vehicle_type, registration_number, color, model, capacity, verification_status)
      VALUES ($1, 'car', 'KA01SEED01', 'Yellow', 'Swift Dzire', 4, 'verified')
      ON CONFLICT (captain_id) DO UPDATE SET updated_at = NOW()
      `,
      [captainId]
    );

    await client.query(
      `
      INSERT INTO captain_locations (captain_id, location, updated_at)
      VALUES ($1, ST_SetSRID(ST_MakePoint(77.5946, 12.9716), 4326)::geography, NOW())
      ON CONFLICT (captain_id) DO UPDATE
      SET location = EXCLUDED.location, updated_at = EXCLUDED.updated_at
      `,
      [captainId]
    );

    // Sample historical completed ride across Citus shards
    await client.query(
      `
      INSERT INTO rides (
        id, passenger_id, captain_id, vehicle_type,
        pickup_address, destination_address,
        pickup_location, destination_location,
        fare_amount, currency, distance_meters, duration_seconds,
        status, otp_code, otp_hash, idempotency_key,
        accepted_at, started_at, completed_at
      )
      VALUES (
        '11111111-1111-4111-8111-111111111111',
        $1, $2, 'car',
        'Koramangala, Bengaluru', 'Indiranagar, Bengaluru',
        ST_SetSRID(ST_MakePoint(77.5946, 12.9716), 4326)::geography,
        ST_SetSRID(ST_MakePoint(77.6408, 12.9784), 4326)::geography,
        185.00, 'INR', 5200, 720,
        'completed', '4321', $3, 'dev-seed-ride-1',
        NOW() - INTERVAL '1 hour', NOW() - INTERVAL '50 minutes', NOW() - INTERVAL '38 minutes'
      )
      ON CONFLICT (id) DO NOTHING
      `,
      [paxRes.rows[0].id, captainId, sha256('4321')]
    );
  }, { admin: true });

  return { seeded: true };
};

if (
  typeof process !== 'undefined' &&
  Boolean(process.argv[1]) &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  try {
    await connectPostgres({ admin: true });
    const res = await seedDevelopmentDatabase();
    console.log(JSON.stringify(res, null, 2));
  } finally {
    await disconnectPostgres();
  }
}
