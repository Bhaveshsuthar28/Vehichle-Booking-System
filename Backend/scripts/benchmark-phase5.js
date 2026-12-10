/**
 * Reproducible Phase 5 Comparison Benchmark:
 * Compares MongoDB vs PostgreSQL (Coordinator/PostGIS) vs Citus Distributed (3 workers, 32 shards)
 * on the same workload: inserts, spatial discovery, single-ride fetch, distributed ride history join, and assignment.
 *
 * Usage: node Backend/scripts/benchmark-phase5.js [rideCount]
 */
import dotenv from 'dotenv';
import dns from 'node:dns';
import { randomUUID, createHash } from 'node:crypto';
import mongoose from 'mongoose';
import { connectPostgres, disconnectPostgres, getPgPool } from '../src/config/database.pg.js';
import { RideModel } from '../src/Models/Ride.model.js';
import { CaptainModel } from '../src/Models/captain.model.js';
import { userModel } from '../src/Models/user.model.js';
import { findEligibleNearbyCaptainsPostGIS } from '../src/database/repositories/postgis-spatial.service.js';

process.env.NODE_ENV = 'test';
dotenv.config({ path: new URL('../.env', import.meta.url) });
dns.setServers(['8.8.8.8', '8.8.4.4']);

const TEST_DB = 'ridemesh_test';
const RIDE_COUNT = Math.max(1000, Number(process.argv[2] || 10000));

const stats = (arr) => {
  if (!arr.length) return { count: 0, medianMs: 0, p95Ms: 0, p99Ms: 0, avgMs: 0 };
  const s = [...arr].sort((a, b) => a - b);
  const sum = s.reduce((a, b) => a + b, 0);
  const pick = (p) => Number(s[Math.min(s.length - 1, Math.floor(s.length * p))].toFixed(3));
  return {
    count: s.length,
    medianMs: pick(0.5),
    p95Ms: pick(0.95),
    p99Ms: pick(0.99),
    avgMs: Number((sum / s.length).toFixed(3)),
  };
};

async function runBenchmark() {
  const mongoUri = new URL(process.env.MONGO_URI);
  mongoUri.pathname = `/${TEST_DB}`;
  await mongoose.connect(mongoUri.toString(), { serverSelectionTimeoutMS: 10_000 });
  await connectPostgres({ admin: true });

  const adminPool = getPgPool({ admin: true });
  const appPool = getPgPool({ admin: false });

  // Clean both test stores
  await adminPool.query(`
    TRUNCATE TABLE
      payment_transactions, payments, ride_events, ride_offers, rides,
      captain_active_rides, passenger_active_rides, captain_locations,
      vehicles, captains, passengers, users, token_blacklist
    RESTART IDENTITY CASCADE;
  `);
  await Promise.all([userModel.deleteMany({}), CaptainModel.deleteMany({}), RideModel.deleteMany({})]);

  const versionsRes = await adminPool.query(`
    SELECT version() AS pg,
      (SELECT extversion FROM pg_extension WHERE extname='citus') AS citus,
      PostGIS_Lib_Version() AS postgis,
      (SELECT count(*)::int FROM pg_dist_node WHERE noderole='primary' AND isactive=true) AS workers
  `);

  // Seed 200 Captains in both MongoDB & PostgreSQL+PostGIS
  const mongoUser = await userModel.create({
    fullname: { firstname: 'Bench', lastname: 'User' },
    email: 'bench.pax@ridemesh.test',
    password: 'hashedpassword123',
  });
  const mongoCaps = [];
  for (let i = 0; i < 200; i += 1) {
    mongoCaps.push({
      fullname: { firstname: 'Bench', lastname: `Cap${i}` },
      email: `bench.cap.${i}@ridemesh.test`,
      password: 'hashedpassword123',
      status: 'active',
      vehicle: { color: 'Yellow', plate: `BN${String(i).padStart(4, '0')}`, capacity: 3, vehicleType: i % 3 === 0 ? 'bike' : i % 3 === 1 ? 'auto' : 'car' },
      location: { type: 'Point', coordinates: [77.57 + (i % 20) * 0.002, 12.95 + Math.floor(i / 20) * 0.002] },
      locationUpdatedAt: new Date(),
    });
  }
  const insertedMongoCaps = await CaptainModel.insertMany(mongoCaps);

  const pgPaxId = randomUUID();
  await adminPool.query(
    `INSERT INTO users (id, first_name, last_name, email, password_hash, role) VALUES ($1, 'Bench', 'User', 'bench.pax@ridemesh.test', 'hash', 'user')`,
    [pgPaxId]
  );
  await adminPool.query(`INSERT INTO passengers (id, user_id) VALUES ($1, $1)`, [pgPaxId]);

  const pgCapIds = [];
  for (let i = 0; i < 200; i += 1) {
    const cid = randomUUID();
    pgCapIds.push(cid);
    const vtype = i % 3 === 0 ? 'bike' : i % 3 === 1 ? 'auto' : 'car';
    await adminPool.query(
      `INSERT INTO users (id, first_name, last_name, email, password_hash, role) VALUES ($1, 'Bench', $2, $3, 'hash', 'captain')`,
      [cid, `Cap${i}`, `bench.cap.${i}@ridemesh.test`]
    );
    await adminPool.query(
      `INSERT INTO captains (id, user_id, verification_status, availability_status) VALUES ($1, $1, 'verified', 'active')`,
      [cid]
    );
    await adminPool.query(
      `INSERT INTO vehicles (captain_id, vehicle_type, registration_number, color, capacity) VALUES ($1, $2, $3, 'Yellow', 3)`,
      [cid, vtype, `BN${String(i).padStart(4, '0')}`]
    );
    const lat = 12.95 + Math.floor(i / 20) * 0.002;
    const lng = 77.57 + (i % 20) * 0.002;
    await adminPool.query(
      `INSERT INTO captain_locations (captain_id, location, updated_at) VALUES ($1, ST_SetSRID(ST_MakePoint($2, $3), 4326)::geography, NOW())`,
      [cid, lng, lat]
    );
  }

  // Insert RIDE_COUNT rides into MongoDB & Citus (in batches of 1000)
  const mongoRideIds = [];
  const tMongoIns0 = performance.now();
  for (let b = 0; b < RIDE_COUNT; b += 1000) {
    const slice = Math.min(1000, RIDE_COUNT - b);
    const docs = Array.from({ length: slice }, (_, idx) => ({
      user: mongoUser._id,
      captain: insertedMongoCaps[(b + idx) % 200]._id,
      pickup: 'Koramangala',
      destination: 'Indiranagar',
      pickupCoords: { lat: 12.9716, lng: 77.5946 },
      destinationCoords: { lat: 12.9784, lng: 77.6408 },
      vehicleType: ['bike', 'auto', 'car'][(b + idx) % 3],
      fare: 100 + (idx % 100),
      distance: 5200,
      durations: 720,
      status: 'completed',
      otp: '1234',
    }));
    const ins = await RideModel.insertMany(docs, { ordered: false });
    if (mongoRideIds.length < 30) mongoRideIds.push(...ins.slice(0, 10).map((d) => d._id));
  }
  const mongoInsertMs = Number((performance.now() - tMongoIns0).toFixed(2));

  const pgRideIds = [];
  const otpHash = createHash('sha256').update('1234').digest('hex');
  const tCitusIns0 = performance.now();
  for (let b = 0; b < RIDE_COUNT; b += 1000) {
    const slice = Math.min(1000, RIDE_COUNT - b);
    const ids = Array.from({ length: slice }, () => randomUUID());
    const capArr = Array.from({ length: slice }, (_, idx) => pgCapIds[(b + idx) % 200]);
    const vtypes = Array.from({ length: slice }, (_, idx) => ['bike', 'auto', 'car'][(b + idx) % 3]);
    const fares = Array.from({ length: slice }, (_, idx) => (100 + (idx % 100)).toFixed(2));
    await appPool.query(
      `
      INSERT INTO rides (
        id, passenger_id, captain_id, vehicle_type, pickup_address, destination_address,
        pickup_location, destination_location, fare_amount, currency, distance_meters, duration_seconds,
        status, otp_code, otp_hash
      )
      SELECT
        u.id, $2::uuid, u.cap_id, u.vtype, 'Koramangala', 'Indiranagar',
        ST_SetSRID(ST_MakePoint(77.5946, 12.9716), 4326)::geography,
        ST_SetSRID(ST_MakePoint(77.6408, 12.9784), 4326)::geography,
        u.fare::numeric, 'INR', 5200, 720, 'completed', '1234', $3
      FROM unnest($1::uuid[], $4::uuid[], $5::varchar[], $6::text[]) AS u(id, cap_id, vtype, fare)
      `,
      [ids, pgPaxId, otpHash, capArr, vtypes, fares]
    );
    if (pgRideIds.length < 30) pgRideIds.push(...ids.slice(0, 10));
  }
  const citusInsertMs = Number((performance.now() - tCitusIns0).toFixed(2));

  // Benchmark queries (30 warm iterations each)
  const mongoPointLat = [];
  const mongoHistLat = [];
  for (let i = 0; i < 30; i += 1) {
    const t0 = performance.now();
    await RideModel.findById(mongoRideIds[i % mongoRideIds.length]).populate('captain', 'fullname vehicle').lean();
    mongoPointLat.push(performance.now() - t0);

    const t1 = performance.now();
    await RideModel.find({ user: mongoUser._id }).sort({ createdAt: -1 }).limit(20).lean();
    mongoHistLat.push(performance.now() - t1);
  }

  const citusPointLat = [];
  const citusHistLat = [];
  const postgisSpatialLat = [];
  for (let i = 0; i < 30; i += 1) {
    const t0 = performance.now();
    await appPool.query(
      `SELECT r.id, r.status, r.fare_amount, ro.offer_status FROM rides r LEFT JOIN ride_offers ro ON ro.ride_id = r.id WHERE r.id = $1 LIMIT 1`,
      [pgRideIds[i % pgRideIds.length]]
    );
    citusPointLat.push(performance.now() - t0);

    const t1 = performance.now();
    await appPool.query(
      `SELECT id, status, fare_amount, vehicle_type FROM rides WHERE passenger_id = $1 ORDER BY created_at DESC LIMIT 20`,
      [pgPaxId]
    );
    citusHistLat.push(performance.now() - t1);

    const t2 = performance.now();
    await findEligibleNearbyCaptainsPostGIS({ lat: 12.9716, lng: 77.5946, radiusKm: 5, vehicleType: 'auto', limit: 10 });
    postgisSpatialLat.push(performance.now() - t2);
  }

  // Cleanup test rows after measurement
  await adminPool.query(`
    TRUNCATE TABLE
      payment_transactions, payments, ride_events, ride_offers, rides,
      captain_active_rides, passenger_active_rides, captain_locations,
      vehicles, captains, passengers, users, token_blacklist
    RESTART IDENTITY CASCADE;
  `);
  await Promise.all([userModel.deleteMany({}), CaptainModel.deleteMany({}), RideModel.deleteMany({})]);

  console.log(
    JSON.stringify(
      {
        environment: versionsRes.rows[0],
        datasetSizeRides: RIDE_COUNT,
        mongodb: {
          bulkInsertTotalMs: mongoInsertMs,
          bulkInsertRidesPerSec: Math.round((RIDE_COUNT / mongoInsertMs) * 1000),
          singleRideLookup: stats(mongoPointLat),
          passengerHistory20: stats(mongoHistLat),
        },
        postgresCitusPostgis: {
          bulkInsertTotalMs: citusInsertMs,
          bulkInsertRidesPerSec: Math.round((RIDE_COUNT / citusInsertMs) * 1000),
          singleShardRideColocatedJoin: stats(citusPointLat),
          crossShardPassengerHistory20: stats(citusHistLat),
          postgisNearbyDiscoveryGist: stats(postgisSpatialLat),
        },
      },
      null,
      2
    )
  );
}

runBenchmark()
  .finally(async () => {
    await disconnectPostgres();
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
  });
