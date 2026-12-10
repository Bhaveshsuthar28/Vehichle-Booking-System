import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import dns from 'node:dns';
import dotenv from 'dotenv';
import mongoose from 'mongoose';
import { connectPostgres, disconnectPostgres, getPgPool, withPgTransaction } from '../../config/database.pg.js';
import { userModel } from '../../Models/user.model.js';
import { CaptainModel } from '../../Models/captain.model.js';
import { RideModel } from '../../Models/Ride.model.js';
import { blackListToken } from '../../Models/blackListToken.model.js';

dotenv.config({ path: new URL('../../../.env', import.meta.url) });
dns.setServers(['8.8.8.8', '8.8.4.4']);

/**
 * Maps a MongoDB ObjectId string deterministically to a valid RFC-compatible UUID
 * so resumed or repeated migration runs stay strictly idempotent.
 */
export const deterministicUuidFromObjectId = (namespace, objectId) => {
  const hex = createHash('sha256')
    .update(`${namespace}:${String(objectId)}`)
    .digest('hex')
    .slice(0, 32);
  const bytes = hex.split('');
  bytes[12] = '4'; // version 4 shape
  const variantNibble = (parseInt(bytes[16], 16) & 0x3) | 0x8;
  bytes[16] = variantNibble.toString(16);
  const str = bytes.join('');
  return `${str.slice(0, 8)}-${str.slice(8, 12)}-${str.slice(12, 16)}-${str.slice(16, 20)}-${str.slice(20, 32)}`;
};

export const sha256Hex = (value) => createHash('sha256').update(String(value)).digest('hex');

const isValidNonZeroCoord = (lat, lng) =>
  typeof lat === 'number' &&
  typeof lng === 'number' &&
  Number.isFinite(lat) &&
  Number.isFinite(lng) &&
  !(lat === 0 && lng === 0) &&
  lat >= -90 &&
  lat <= 90 &&
  lng >= -180 &&
  lng <= 180;

const normalizeVehicleType = (raw) => {
  const v = String(raw || '').trim().toLowerCase();
  return v === 'bike' || v === 'auto' || v === 'car' ? v : null;
};

const safeString = (val, minLen = 0, fallback = null) => {
  if (typeof val !== 'string') return fallback;
  const trimmed = val.trim();
  if (trimmed.length < minLen) return fallback;
  return trimmed;
};

export const migrateMongoToPostgres = async ({
  batchSize = 100,
  dryRun = false,
  mongoUri = process.env.MONGO_URI,
} = {}) => {
  const startMs = performance.now();
  if (mongoose.connection.readyState === 0) {
    if (!mongoUri) {
      throw new Error('MONGO_URI is required to run migration');
    }
    await mongoose.connect(mongoUri, { serverSelectionTimeoutMS: 10_000 });
  }

  const failures = [];
  const stats = {
    dryRun,
    batchSize,
    sourceCounts: { users: 0, captains: 0, rides: 0, blackListTokens: 0 },
    migrated: { users: 0, passengers: 0, captains: 0, vehicles: 0, rides: 0, rideOffers: 0, payments: 0, blackListTokens: 0 },
    skippedOrQuarantined: 0,
  };

  // 1. Source counts
  const [userCount, captainCount, rideCount, tokenCount] = await Promise.all([
    userModel.countDocuments({}),
    CaptainModel.countDocuments({}),
    RideModel.countDocuments({}),
    blackListToken.countDocuments({}),
  ]);
  stats.sourceCounts = {
    users: userCount,
    captains: captainCount,
    rides: rideCount,
    blackListTokens: tokenCount,
  };

  // 2. Migrate Passengers (userModel -> users + passengers)
  const passengerCursor = userModel.find({}).select('+password').lean().cursor({ batchSize });
  let batch = [];
  const flushPassengerBatch = async (docs) => {
    if (!docs.length) return;
    if (dryRun) {
      stats.migrated.users += docs.length;
      stats.migrated.passengers += docs.length;
      return;
    }

    await withPgTransaction(async (client) => {
      for (const doc of docs) {
        const legacyId = doc._id.toString();
        const userId = deterministicUuidFromObjectId('user', legacyId);
        const passengerId = deterministicUuidFromObjectId('passenger', legacyId);
        const firstName = safeString(doc.fullname?.firstname, 3, 'Rider');
        const lastName = safeString(doc.fullname?.lastname, 3, null);
        const email = safeString(doc.email, 5, `${legacyId}@migrated.invalid`).toLowerCase();

        await client.query(
          `
          INSERT INTO users (
            id, legacy_mongo_id, first_name, last_name, email, password_hash,
            role, account_status, socket_id, created_at, updated_at
          )
          VALUES ($1, $2, $3, $4, $5, $6, 'user', 'active', $7, $8, $9)
          ON CONFLICT (email) DO UPDATE
            SET legacy_mongo_id = COALESCE(users.legacy_mongo_id, EXCLUDED.legacy_mongo_id),
                updated_at = GREATEST(users.updated_at, EXCLUDED.updated_at)
          `,
          [
            userId,
            legacyId,
            firstName,
            lastName,
            email,
            doc.password || 'MIGRATED_UNUSABLE',
            doc.socketId || null,
            doc.createdAt || new Date(),
            doc.updatedAt || new Date(),
          ]
        );

        const actualUser = await client.query(`SELECT id FROM users WHERE email = $1`, [email]);
        const targetUserId = actualUser.rows[0].id;
        const coords = doc.location?.coordinates;
        const hasValidLoc =
          Array.isArray(coords) && coords.length === 2 && isValidNonZeroCoord(coords[1], coords[0]);

        await client.query(
          `
          INSERT INTO passengers (
            id, user_id, legacy_mongo_id, last_location, location_updated_at, created_at, updated_at
          )
          VALUES (
            $1, $2, $3,
            CASE WHEN $4::double precision IS NOT NULL AND $5::double precision IS NOT NULL
              THEN ST_SetSRID(ST_MakePoint($5, $4), 4326)::geography
              ELSE NULL END,
            $6, $7, $8
          )
          ON CONFLICT (user_id) DO UPDATE
            SET legacy_mongo_id = COALESCE(passengers.legacy_mongo_id, EXCLUDED.legacy_mongo_id)
          `,
          [
            passengerId,
            targetUserId,
            legacyId,
            hasValidLoc ? coords[1] : null,
            hasValidLoc ? coords[0] : null,
            doc.locationUpdatedAt || null,
            doc.createdAt || new Date(),
            doc.updatedAt || new Date(),
          ]
        );

        stats.migrated.users += 1;
        stats.migrated.passengers += 1;
      }
    }, { admin: true });
  };

  for await (const doc of passengerCursor) {
    batch.push(doc);
    if (batch.length >= batchSize) {
      await flushPassengerBatch(batch);
      batch = [];
    }
  }
  await flushPassengerBatch(batch);

  // 3. Migrate Captains + Vehicles + Spatial Location (CaptainModel -> users + captains + vehicles + captain_locations)
  const captainCursor = CaptainModel.find({}).select('+password').lean().cursor({ batchSize });
  batch = [];
  const flushCaptainBatch = async (docs) => {
    if (!docs.length) return;
    if (dryRun) {
      stats.migrated.users += docs.length;
      stats.migrated.captains += docs.length;
      stats.migrated.vehicles += docs.length;
      return;
    }

    await withPgTransaction(async (client) => {
      for (const doc of docs) {
        const legacyId = doc._id.toString();
        const vehicleType = normalizeVehicleType(doc.vehicle?.vehicleType);
        const plate = safeString(doc.vehicle?.plate, 3, null);
        if (!vehicleType || !plate) {
          failures.push({ collection: 'captains', id: legacyId, reason: 'Invalid or incomplete vehicle record' });
          stats.skippedOrQuarantined += 1;
          continue;
        }

        const userId = deterministicUuidFromObjectId('user-captain', legacyId);
        const captainId = deterministicUuidFromObjectId('captain', legacyId);
        const firstName = safeString(doc.fullname?.firstname, 3, 'Captain');
        const lastName = safeString(doc.fullname?.lastname, 3, null);
        const email = safeString(doc.email, 5, `cap.${legacyId}@migrated.invalid`).toLowerCase();
        const status = doc.status === 'active' ? 'active' : 'inactive';

        await client.query(
          `
          INSERT INTO users (
            id, legacy_mongo_id, first_name, last_name, email, password_hash,
            role, account_status, socket_id, created_at, updated_at
          )
          VALUES ($1, $2, $3, $4, $5, $6, 'captain', 'active', $7, $8, $9)
          ON CONFLICT (email) DO UPDATE
            SET legacy_mongo_id = COALESCE(users.legacy_mongo_id, EXCLUDED.legacy_mongo_id)
          `,
          [
            userId,
            legacyId,
            firstName,
            lastName,
            email,
            doc.password || 'MIGRATED_UNUSABLE',
            doc.socketId || null,
            doc.createdAt || new Date(),
            doc.updatedAt || new Date(),
          ]
        );

        const actualUser = await client.query(`SELECT id FROM users WHERE email = $1`, [email]);
        const targetUserId = actualUser.rows[0].id;

        await client.query(
          `
          INSERT INTO captains (
            id, user_id, legacy_mongo_id, verification_status, availability_status, created_at, updated_at
          )
          VALUES ($1, $2, $3, 'verified', $4, $5, $6)
          ON CONFLICT (user_id) DO UPDATE
            SET availability_status = EXCLUDED.availability_status,
                legacy_mongo_id = COALESCE(captains.legacy_mongo_id, EXCLUDED.legacy_mongo_id)
          `,
          [
            captainId,
            targetUserId,
            legacyId,
            status,
            doc.createdAt || new Date(),
            doc.updatedAt || new Date(),
          ]
        );

        const capRes = await client.query(`SELECT id FROM captains WHERE user_id = $1`, [targetUserId]);
        const actualCapId = capRes.rows[0].id;

        await client.query(
          `
          INSERT INTO vehicles (
            captain_id, vehicle_type, registration_number, color, capacity, verification_status, created_at, updated_at
          )
          VALUES ($1, $2, $3, $4, $5, 'verified', $6, $7)
          ON CONFLICT (captain_id) DO UPDATE
            SET vehicle_type = EXCLUDED.vehicle_type,
                registration_number = EXCLUDED.registration_number,
                color = EXCLUDED.color,
                capacity = EXCLUDED.capacity
          `,
          [
            actualCapId,
            vehicleType,
            plate.toUpperCase(),
            safeString(doc.vehicle?.color, 3, 'White'),
            Math.max(1, Math.min(12, Number(doc.vehicle?.capacity || 1))),
            doc.createdAt || new Date(),
            doc.updatedAt || new Date(),
          ]
        );

        const coords = doc.location?.coordinates;
        if (Array.isArray(coords) && coords.length === 2 && isValidNonZeroCoord(coords[1], coords[0])) {
          await client.query(
            `
            INSERT INTO captain_locations (captain_id, location, updated_at)
            VALUES ($1, ST_SetSRID(ST_MakePoint($2, $3), 4326)::geography, $4)
            ON CONFLICT (captain_id) DO UPDATE
              SET location = EXCLUDED.location, updated_at = EXCLUDED.updated_at
            `,
            [actualCapId, coords[0], coords[1], doc.locationUpdatedAt || doc.updatedAt || new Date()]
          );
        }

        stats.migrated.users += 1;
        stats.migrated.captains += 1;
        stats.migrated.vehicles += 1;
      }
    }, { admin: true });
  };

  for await (const doc of captainCursor) {
    batch.push(doc);
    if (batch.length >= batchSize) {
      await flushCaptainBatch(batch);
      batch = [];
    }
  }
  await flushCaptainBatch(batch);

  // Build legacy_mongo_id -> UUID lookup maps for ride relational integrity
  const adminPool = getPgPool({ admin: true });
  const paxRows = dryRun ? { rows: [] } : await adminPool.query(`SELECT id, legacy_mongo_id FROM passengers WHERE legacy_mongo_id IS NOT NULL`);
  const capRows = dryRun ? { rows: [] } : await adminPool.query(`SELECT id, legacy_mongo_id FROM captains WHERE legacy_mongo_id IS NOT NULL`);
  const paxIdMap = new Map(paxRows.rows.map((r) => [r.legacy_mongo_id, r.id]));
  const capIdMap = new Map(capRows.rows.map((r) => [r.legacy_mongo_id, r.id]));

  // 4. Migrate Rides + Rejected Offers + Payments + Active Locks
  const rideCursor = RideModel.find({}).select('+otp +otpAttempts +otpLockedUntil').lean().cursor({ batchSize });
  batch = [];
  const flushRideBatch = async (docs) => {
    if (!docs.length) return;
    if (dryRun) {
      stats.migrated.rides += docs.length;
      return;
    }

    for (const doc of docs) {
      const legacyId = doc._id.toString();
      const passengerId = paxIdMap.get(doc.user?.toString());
      if (!passengerId) {
        failures.push({ collection: 'rides', id: legacyId, reason: 'Missing referenced passenger' });
        stats.skippedOrQuarantined += 1;
        continue;
      }

      const vehicleType = normalizeVehicleType(doc.vehicleType) || 'car';
      const captainId = doc.captain ? capIdMap.get(doc.captain.toString()) || null : null;
      if (doc.captain && !captainId) {
        failures.push({ collection: 'rides', id: legacyId, reason: 'Missing referenced captain' });
        stats.skippedOrQuarantined += 1;
        continue;
      }

      const rideId = deterministicUuidFromObjectId('ride', legacyId);
      const validPickup = isValidNonZeroCoord(doc.pickupCoords?.lat, doc.pickupCoords?.lng);
      const validDest = isValidNonZeroCoord(doc.destinationCoords?.lat, doc.destinationCoords?.lng);
      const otpCode = String(doc.otp || '0000').slice(0, 10);
      const fare = Number.isFinite(Number(doc.fare)) && Number(doc.fare) >= 0 ? Number(doc.fare).toFixed(2) : '0.00';

      await withPgTransaction(async (client) => {
        await client.query(
          `
          INSERT INTO rides (
            id, legacy_mongo_id, passenger_id, captain_id, vehicle_type,
            pickup_address, destination_address, pickup_location, destination_location,
            fare_amount, currency, distance_meters, duration_seconds, status,
            otp_code, otp_hash, otp_attempts, otp_locked_until, idempotency_key,
            cancelled_by, cancellation_reason,
            requested_at, accepted_at, started_at, completed_at, cancelled_at,
            created_at, updated_at
          )
          VALUES (
            $1, $2, $3, $4, $5,
            $6, $7,
            CASE WHEN $8::double precision IS NOT NULL AND $9::double precision IS NOT NULL
              THEN ST_SetSRID(ST_MakePoint($9, $8), 4326)::geography ELSE NULL END,
            CASE WHEN $10::double precision IS NOT NULL AND $11::double precision IS NOT NULL
              THEN ST_SetSRID(ST_MakePoint($11, $10), 4326)::geography ELSE NULL END,
            $12, 'INR', $13, $14, $15,
            $16, $17, $18, $19, $20,
            $21, $22,
            $23, $24, $25, $26, $27,
            $28, $29
          )
          ON CONFLICT (id) DO NOTHING
          `,
          [
            rideId,
            legacyId,
            passengerId,
            captainId,
            vehicleType,
            safeString(doc.pickup, 1, 'Unknown pickup'),
            safeString(doc.destination, 1, 'Unknown destination'),
            validPickup ? doc.pickupCoords.lat : null,
            validPickup ? doc.pickupCoords.lng : null,
            validDest ? doc.destinationCoords.lat : null,
            validDest ? doc.destinationCoords.lng : null,
            fare,
            Number.isFinite(Number(doc.distance)) ? Number(doc.distance) : null,
            Number.isFinite(Number(doc.durations)) ? Number(doc.durations) : null,
            doc.status || 'pending',
            otpCode,
            sha256Hex(otpCode),
            Number(doc.otpAttempts || 0),
            doc.otpLockedUntil || null,
            doc.idempotencyKey || null,
            doc.cancelledBy || null,
            doc.cancellationReason || null,
            doc.createdAt || new Date(),
            doc.acceptedAt || null,
            doc.startedAt || null,
            doc.completedAt || null,
            doc.cancelledAt || null,
            doc.createdAt || new Date(),
            doc.updatedAt || new Date(),
          ]
        );

        await client.query(
          `
          INSERT INTO ride_events (ride_id, event_type, actor_role, new_status, metadata, created_at)
          VALUES ($1, 'MIGRATED_FROM_MONGO', 'system', $2, $3::jsonb, $4)
          `,
          [rideId, doc.status || 'pending', JSON.stringify({ legacyMongoId: legacyId }), doc.createdAt || new Date()]
        );

        if (Array.isArray(doc.rejectedCaptains)) {
          for (const rejCapObjId of doc.rejectedCaptains) {
            const rejCapId = capIdMap.get(rejCapObjId?.toString());
            if (!rejCapId) continue;
            await client.query(
              `
              INSERT INTO ride_offers (ride_id, captain_id, offer_status, offered_at, responded_at)
              VALUES ($1, $2, 'REJECTED', $3, $3)
              ON CONFLICT (ride_id, captain_id) DO NOTHING
              `,
              [rideId, rejCapId, doc.updatedAt || new Date()]
            );
            stats.migrated.rideOffers += 1;
          }
        }

        if (doc.paymentID || doc.orderID || doc.status === 'completed') {
          await client.query(
            `
            INSERT INTO payments (ride_id, passenger_id, amount, currency, payment_method, payment_status, provider_reference)
            VALUES ($1, $2, $3, 'INR', 'cash', $4, $5)
            ON CONFLICT (ride_id) DO NOTHING
            `,
            [
              rideId,
              passengerId,
              fare,
              doc.paymentID ? 'captured' : 'pending',
              doc.paymentID || doc.orderID || null,
            ]
          );
          stats.migrated.payments += 1;
        }

        if (['pending', 'accepted', 'ongoing'].includes(doc.status)) {
          await client.query(
            `
            INSERT INTO passenger_active_rides (passenger_id, ride_id)
            VALUES ($1, $2)
            ON CONFLICT (passenger_id) DO NOTHING
            `,
            [passengerId, rideId]
          );
        }
        if (captainId && ['accepted', 'ongoing'].includes(doc.status)) {
          await client.query(
            `
            INSERT INTO captain_active_rides (captain_id, ride_id)
            VALUES ($1, $2)
            ON CONFLICT (captain_id) DO NOTHING
            `,
            [captainId, rideId]
          );
        }

        stats.migrated.rides += 1;
      }, { admin: true });
    }
  };

  for await (const doc of rideCursor) {
    batch.push(doc);
    if (batch.length >= batchSize) {
      await flushRideBatch(batch);
      batch = [];
    }
  }
  await flushRideBatch(batch);

  // 5. Migrate blacklisted tokens
  const tokenCursor = blackListToken.find({}).lean().cursor({ batchSize });
  batch = [];
  const flushTokenBatch = async (docs) => {
    if (!docs.length) return;
    if (dryRun) {
      stats.migrated.blackListTokens += docs.length;
      return;
    }
    await withPgTransaction(async (client) => {
      for (const doc of docs) {
        if (!doc.token) continue;
        const created = doc.createdAt ? new Date(doc.createdAt) : new Date();
        const expires = new Date(created.getTime() + 86_400_000);
        await client.query(
          `
          INSERT INTO token_blacklist (token_hash, expires_at, created_at)
          VALUES ($1, $2, $3)
          ON CONFLICT (token_hash) DO NOTHING
          `,
          [sha256Hex(doc.token), expires, created]
        );
        stats.migrated.blackListTokens += 1;
      }
    }, { admin: true });
  };

  for await (const doc of tokenCursor) {
    batch.push(doc);
    if (batch.length >= batchSize) {
      await flushTokenBatch(batch);
      batch = [];
    }
  }
  await flushTokenBatch(batch);

  stats.durationMs = Number((performance.now() - startMs).toFixed(2));
  stats.failures = failures;
  return stats;
};

export const validateMigrationParity = async ({ mongoUri = process.env.MONGO_URI } = {}) => {
  if (mongoose.connection.readyState === 0) {
    await mongoose.connect(mongoUri, { serverSelectionTimeoutMS: 10_000 });
  }
  const pool = getPgPool({ admin: true });

  const [
    srcUsers,
    srcCaptains,
    srcRides,
    srcTokens,
    srcStatusAgg,
    pgPassengers,
    pgCaptains,
    pgVehicles,
    pgRides,
    pgTokens,
    pgStatusAgg,
  ] = await Promise.all([
    userModel.countDocuments({}),
    CaptainModel.countDocuments({}),
    RideModel.countDocuments({}),
    blackListToken.countDocuments({}),
    RideModel.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
    pool.query(`SELECT count(*)::int AS c FROM passengers WHERE legacy_mongo_id IS NOT NULL`),
    pool.query(`SELECT count(*)::int AS c FROM captains WHERE legacy_mongo_id IS NOT NULL`),
    pool.query(`SELECT count(*)::int AS c FROM vehicles v JOIN captains c ON c.id = v.captain_id WHERE c.legacy_mongo_id IS NOT NULL`),
    pool.query(`SELECT count(*)::int AS c FROM rides WHERE legacy_mongo_id IS NOT NULL`),
    pool.query(`SELECT count(*)::int AS c FROM token_blacklist`),
    pool.query(`SELECT status, count(*)::int AS count FROM rides WHERE legacy_mongo_id IS NOT NULL GROUP BY status`),
  ]);

  const sourceStatuses = Object.fromEntries(srcStatusAgg.map((r) => [r._id, r.count]));
  const targetStatuses = Object.fromEntries(pgStatusAgg.rows.map((r) => [r.status, r.count]));

  return {
    comparison: [
      { entity: 'Passengers (users -> passengers)', source: srcUsers, target: pgPassengers.rows[0].c, difference: pgPassengers.rows[0].c - srcUsers },
      { entity: 'Captains', source: srcCaptains, target: pgCaptains.rows[0].c, difference: pgCaptains.rows[0].c - srcCaptains },
      { entity: 'Vehicles', source: srcCaptains, target: pgVehicles.rows[0].c, difference: pgVehicles.rows[0].c - srcCaptains },
      { entity: 'Rides', source: srcRides, target: pgRides.rows[0].c, difference: pgRides.rows[0].c - srcRides },
      { entity: 'Token Blacklist', source: srcTokens, target: pgTokens.rows[0].c, difference: pgTokens.rows[0].c - srcTokens },
    ],
    sourceStatuses,
    targetStatuses,
  };
};

if (
  typeof process !== 'undefined' &&
  Boolean(process.argv[1]) &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const args = new Set(process.argv.slice(2));
  const dryRun = args.has('--dry-run');
  const validateOnly = args.has('--validate');
  try {
    await connectPostgres({ admin: true });
    if (validateOnly) {
      const parity = await validateMigrationParity();
      console.log(JSON.stringify(parity, null, 2));
    } else {
      const res = await migrateMongoToPostgres({ dryRun });
      const parity = dryRun ? null : await validateMigrationParity();
      console.log(JSON.stringify({ migration: res, parity }, null, 2));
    }
  } finally {
    await disconnectPostgres();
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
  }
}
