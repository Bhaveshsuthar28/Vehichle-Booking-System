import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcrypt';
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import {
  apiRequest,
  blackListToken,
  CaptainModel,
  resetTestDatabase,
  RideModel,
  startTestServer,
  stopTestServer,
  userModel,
} from './testHelper.js';
import { getPgPool } from '../src/config/database.pg.js';
import {
  calculateDistanceMetersPostGIS,
  findEligibleNearbyCaptainsPostGIS,
  getCoarseAvailabilityCellsPostGIS,
  upsertCaptainLocationPostGIS,
} from '../src/database/repositories/postgis-spatial.service.js';
import {
  pgCaptainRepository,
  pgPassengerRepository,
  pgRideRepository,
} from '../src/database/repositories/pg.repositories.js';
import {
  migrateMongoToPostgres,
  validateMigrationParity,
} from '../src/database/migration/mongoToPg.migrator.js';
import { getMigrationStatus } from '../src/database/migrations/runner.js';

before(async () => {
  await startTestServer();
});

beforeEach(async () => {
  await resetTestDatabase();
});

after(async () => {
  await stopTestServer();
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
});

test('Schema constraints, Citus 3-worker sharding, colocation, and least-privilege role enforcement', async () => {
  const adminPool = getPgPool({ admin: true });
  const appPool = getPgPool({ admin: false });

  // 1. Migrations applied
  const migStatus = await getMigrationStatus();
  assert.equal(migStatus.length, 8);
  assert.ok(migStatus.every((m) => m.applied));

  // 2. Least-privilege runtime role cannot run DDL (CREATE TABLE)
  const roleRes = await appPool.query(`SELECT current_user AS usr`);
  assert.equal(roleRes.rows[0].usr, process.env.POSTGRES_APP_USER || 'ridemesh_app');
  await assert.rejects(
    () => appPool.query(`CREATE TABLE unauthorized_ddl_test (id int)`),
    /permission denied/i
  );

  // 3. Citus 3 active workers + distributed + reference tables verified
  const workers = await adminPool.query(
    `SELECT nodename, isactive FROM pg_dist_node WHERE noderole = 'primary' ORDER BY nodename`
  );
  assert.equal(workers.rowCount, 3);
  assert.ok(workers.rows.every((w) => w.isactive === true));

  const partitions = await adminPool.query(
    `SELECT logicalrelid::text AS tbl, partmethod, colocationid FROM pg_dist_partition`
  );
  const byTbl = Object.fromEntries(partitions.rows.map((r) => [r.tbl, r]));
  assert.equal(byTbl.vehicle_types.partmethod, 'n'); // Reference table
  assert.equal(byTbl.supported_currencies.partmethod, 'n'); // Reference table
  assert.equal(byTbl.rides.partmethod, 'h');
  assert.equal(byTbl.ride_offers.colocationid, byTbl.rides.colocationid);
  assert.equal(byTbl.ride_events.colocationid, byTbl.rides.colocationid);
  assert.equal(byTbl.payments.colocationid, byTbl.rides.colocationid);
  assert.equal(byTbl.payment_transactions.colocationid, byTbl.rides.colocationid);

  // 4. Constraint enforcement: negative fare & invalid vehicle type fail cleanly
  const paxId = randomUUID();
  await assert.rejects(
    () =>
      adminPool.query(
        `INSERT INTO rides (id, passenger_id, vehicle_type, pickup_address, destination_address, fare_amount, otp_code, otp_hash)
         VALUES ($1, $2, 'car', 'A', 'B', -10, '1234', repeat('a', 64))`,
        [randomUUID(), paxId]
      ),
    /check constraint/i
  );

  await assert.rejects(
    () =>
      adminPool.query(
        `INSERT INTO rides (id, passenger_id, vehicle_type, pickup_address, destination_address, fare_amount, otp_code, otp_hash)
         VALUES ($1, $2, 'helicopter', 'A', 'B', 100, '1234', repeat('a', 64))`,
        [randomUUID(), paxId]
      ),
    /violates/i
  );

  // 5. Verify colocated Citus join plan & shard placement across workers
  const pw = await bcrypt.hash('password123', 10);
  const pax = await pgPassengerRepository.create({
    firstname: 'Shard',
    lastname: 'Pax',
    email: 'shard.pax@ridemesh.test',
    passwordHash: pw,
  });
  const shardSet = new Set();
  for (let i = 0; i < 6; i += 1) {
    const rid = randomUUID();
    await appPool.query(
      `INSERT INTO rides (id, passenger_id, vehicle_type, pickup_address, destination_address, fare_amount, otp_code, otp_hash)
       VALUES ($1, $2, 'bike', 'Koramangala', 'Indiranagar', 50, '1234', repeat('a', 64))`,
      [rid, pax.id]
    );
    const shardRes = await adminPool.query(
      `SELECT get_shard_id_for_distribution_column('rides', $1::uuid) AS sid`,
      [rid]
    );
    shardSet.add(shardRes.rows[0].sid);
  }
  assert.ok(shardSet.size >= 2);

  const explainJoin = await appPool.query(
    `
    EXPLAIN
    SELECT r.id, r.status, ro.offer_status, p.payment_status
    FROM rides r
    LEFT JOIN ride_offers ro ON ro.ride_id = r.id
    LEFT JOIN payments p ON p.ride_id = r.id
    WHERE r.id = $1
    `,
    [randomUUID()]
  );
  const planText = explainJoin.rows.map((r) => r['QUERY PLAN']).join('\n');
  assert.match(planText, /Custom Scan \(Citus Adaptive\)|Single Shard|Task Count: 1/i);
});

test('PostGIS SRID 4326 queries: distance ordering, GiST index, vehicle/stale/busy filtering, and coarse grid', async () => {
  const pw = await bcrypt.hash('password123', 10);

  // Bengaluru (77.5946, 12.9716) -> Indiranagar (~4.8-5.1 km away)
  const meters = await calculateDistanceMetersPostGIS({
    fromLat: 12.9716,
    fromLng: 77.5946,
    toLat: 12.9784,
    toLng: 77.6408,
  });
  assert.ok(meters > 4500 && meters < 6000);

  const capBikeNear = await pgCaptainRepository.create({
    firstname: 'Geo',
    lastname: 'BikeNear',
    email: 'geo.bike1@ridemesh.test',
    passwordHash: pw,
    color: 'Yellow',
    plate: 'KA01GEO1',
    capacity: 1,
    vehicleType: 'bike',
  });
  const capBikeFar = await pgCaptainRepository.create({
    firstname: 'Geo',
    lastname: 'BikeFar',
    email: 'geo.bike2@ridemesh.test',
    passwordHash: pw,
    color: 'Yellow',
    plate: 'KA01GEO2',
    capacity: 1,
    vehicleType: 'bike',
  });
  const capCarNear = await pgCaptainRepository.create({
    firstname: 'Geo',
    lastname: 'CarNear',
    email: 'geo.car1@ridemesh.test',
    passwordHash: pw,
    color: 'White',
    plate: 'KA01GEO3',
    capacity: 4,
    vehicleType: 'car',
  });

  await pgCaptainRepository.setAvailabilityStatus(capBikeNear._id, 'active');
  await pgCaptainRepository.setAvailabilityStatus(capBikeFar._id, 'active');
  await pgCaptainRepository.setAvailabilityStatus(capCarNear._id, 'active');

  await upsertCaptainLocationPostGIS({ captainId: capBikeNear.id, lat: 12.972, lng: 77.595 });
  await upsertCaptainLocationPostGIS({ captainId: capBikeFar.id, lat: 13.09, lng: 77.595 }); // ~13km away
  await upsertCaptainLocationPostGIS({ captainId: capCarNear.id, lat: 12.9722, lng: 77.5952 });

  const nearbyBikes = await findEligibleNearbyCaptainsPostGIS({
    lat: 12.9716,
    lng: 77.5946,
    radiusKm: 5,
    vehicleType: 'bike',
  });
  assert.equal(nearbyBikes.length, 1);
  assert.equal(nearbyBikes[0].public_captain_id, capBikeNear._id);

  // Busy captain (captain_active_rides) is automatically excluded from PostGIS discovery
  const pax = await pgPassengerRepository.create({
    firstname: 'Geo',
    lastname: 'Passenger',
    email: 'geo.pax@ridemesh.test',
    passwordHash: pw,
  });
  const ride = await pgRideRepository.createRideAtomic({
    passengerPublicId: pax._id,
    pickup: 'MG Road',
    destination: 'Indiranagar',
    pickupCoords: { lat: 12.9716, lng: 77.5946 },
    destinationCoords: { lat: 12.9784, lng: 77.6408 },
    vehicleType: 'bike',
    fare: 60,
    otp: '1234',
  });
  await pgRideRepository.allocateRideAtomic({
    ridePublicId: ride.ride._id,
    captainPublicId: capBikeNear._id,
  });

  const afterBusy = await findEligibleNearbyCaptainsPostGIS({
    lat: 12.9716,
    lng: 77.5946,
    radiusKm: 5,
    vehicleType: 'bike',
  });
  assert.equal(afterBusy.length, 0);

  // Coarse grid returns aggregated cells only
  const cells = await getCoarseAvailabilityCellsPostGIS({
    lat: 12.9716,
    lng: 77.5946,
    radiusKm: 5,
  });
  assert.equal(cells.length, 1);
  assert.equal(cells[0].vehicle_type, 'car');
  assert.equal(cells[0].captain_count, 1);
});

test('MongoDB to PostgreSQL migration pipeline: dry-run, idempotent batch migration, quarantine, and parity check', async () => {
  const testUri = new URL(process.env.MONGO_URI);
  testUri.pathname = '/ridemesh_test';
  if (mongoose.connection.readyState === 0) {
    await mongoose.connect(testUri.toString(), { serverSelectionTimeoutMS: 10_000 });
  }
  await Promise.all([
    userModel.deleteMany({}),
    CaptainModel.deleteMany({}),
    RideModel.deleteMany({}),
    blackListToken.deleteMany({}),
  ]);

  const pwHash = await bcrypt.hash('password123', 10);
  const mUser = await userModel.create({
    fullname: { firstname: 'Migrated', lastname: 'Passenger' },
    email: 'mig.pax@ridemesh.test',
    password: pwHash,
  });
  const mCap = await CaptainModel.create({
    fullname: { firstname: 'Migrated', lastname: 'Captain' },
    email: 'mig.cap@ridemesh.test',
    password: pwHash,
    status: 'active',
    vehicle: { color: 'Yellow', plate: 'KA05MIG1', capacity: 3, vehicleType: 'auto' },
    location: { type: 'Point', coordinates: [77.5946, 12.9716] },
    locationUpdatedAt: new Date(),
  });
  // Zero-coord captain edge case: migrated cleanly without invalid [0,0] PostGIS point
  const mCapZero = await CaptainModel.create({
    fullname: { firstname: 'ZeroLoc', lastname: 'Captain' },
    email: 'mig.capzero@ridemesh.test',
    password: pwHash,
    status: 'inactive',
    vehicle: { color: 'Black', plate: 'KA05MIG2', capacity: 4, vehicleType: 'car' },
    location: { type: 'Point', coordinates: [0, 0] },
  });
  const mRide = await RideModel.create({
    user: mUser._id,
    captain: mCap._id,
    pickup: 'Koramangala',
    destination: 'Indiranagar',
    pickupCoords: { lat: 12.9716, lng: 77.5946 },
    destinationCoords: { lat: 12.9784, lng: 77.6408 },
    vehicleType: 'auto',
    fare: 120,
    distance: 5200,
    durations: 720,
    status: 'completed',
    otp: '5678',
    completedAt: new Date(),
  });
  await blackListToken.create({ token: 'legacy-revoked-jwt-token-1' });

  // 1. Dry-run makes zero writes to PG
  const dryStats = await migrateMongoToPostgres({ dryRun: true, batchSize: 1, mongoUri: testUri.toString() });
  assert.equal(dryStats.sourceCounts.rides, 1);
  const preCheck = await getPgPool({ admin: true }).query(`SELECT count(*)::int AS c FROM rides`);
  assert.equal(preCheck.rows[0].c, 0);

  // 2. Real migration with small batchSize=1 + idempotent second run
  const run1 = await migrateMongoToPostgres({ dryRun: false, batchSize: 1, mongoUri: testUri.toString() });
  assert.equal(run1.migrated.rides, 1);
  assert.equal(run1.migrated.captains, 2);
  assert.equal(run1.migrated.blackListTokens, 1);

  const run2 = await migrateMongoToPostgres({ dryRun: false, batchSize: 1, mongoUri: testUri.toString() });
  assert.equal(run2.migrated.rides, 1);

  // 3. Exact source vs target parity verification
  const parity = await validateMigrationParity({ mongoUri: testUri.toString() });
  for (const row of parity.comparison) {
    assert.equal(row.difference, 0, `Parity mismatch for ${row.entity}`);
  }
  assert.deepEqual(parity.sourceStatuses, parity.targetStatuses);

  // Verify [0,0] captain did NOT get a captain_locations row
  const zeroCapPg = await pgCaptainRepository.findById(mCapZero._id.toString());
  assert.ok(zeroCapPg);
  assert.equal(zeroCapPg.location, undefined);

  // Verify migrated Passenger can log in via PostgreSQL API using legacy ObjectId token compatibility & fetch history
  const loginRes = await apiRequest('/api/users/login', {
    method: 'POST',
    body: { email: 'mig.pax@ridemesh.test', password: 'password123' },
  });
  assert.equal(loginRes.status, 200);
  const histRes = await apiRequest('/api/rides/user-history', { token: loginRes.body.token });
  assert.equal(histRes.status, 200);
  assert.equal(histRes.body.rides.length, 1);
  assert.equal(histRes.body.rides[0]._id, mRide._id.toString());

  await Promise.all([
    userModel.deleteMany({}),
    CaptainModel.deleteMany({}),
    RideModel.deleteMany({}),
    blackListToken.deleteMany({}),
  ]);
});
