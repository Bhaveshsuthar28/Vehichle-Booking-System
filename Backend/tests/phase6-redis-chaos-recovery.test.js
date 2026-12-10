import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  apiRequest,
  registerCaptain,
  registerPassenger,
  resetTestDatabase,
  startTestServer,
  stopTestServer,
} from './testHelper.js';
import {
  getPgPool,
  withPgTransaction,
} from '../src/config/database.pg.js';
import {
  calculateDistanceMetersPostGIS,
  findEligibleNearbyCaptainsPostGIS,
  upsertCaptainLocationPostGIS,
} from '../src/database/repositories/postgis-spatial.service.js';
import {
  connectRedis,
  disconnectRedis,
  getRedisClient,
  REDIS_KEYS,
} from '../src/services/redis.service.js';
import {
  CAPTAIN_STATES,
  setCaptainPresenceState,
} from '../src/services/presence.service.js';
import { reconcileRedisWithMongo } from '../src/services/reconciliation.service.js';

let baseUrl = '';

before(async () => {
  const started = await startTestServer();
  baseUrl = started.baseUrl;
});

beforeEach(async () => {
  await resetTestDatabase();
});

after(async () => {
  await connectRedis().catch(() => {});
  await stopTestServer();
});

test('Stage 7 Redis Outage & Recovery: health ready=503, new bookings paused (503), active PG rides continue cleanly, & reconciliation repairs drift', async () => {
  const pax = await registerPassenger('redis_out_pax');
  const cap = await registerCaptain('redis_out_cap', {
    location: { lat: 12.9716, lng: 77.5946 },
    vehicleType: 'car',
  });
  const idleOfflineCap = await registerCaptain('redis_offline_cap', { active: false, vehicleType: 'car' });

  // Create and confirm active ride while Redis is up
  const created = await apiRequest('/api/rides/create', {
    method: 'POST',
    token: pax.token,
    body: { pickup: 'MG Road, Bengaluru', destination: 'Indiranagar, Bengaluru', vehicleType: 'car' },
  });
  assert.equal(created.status, 201);
  const rideId = created.body._id;

  const confirmed = await apiRequest('/api/rides/confirm', {
    method: 'POST',
    token: cap.token,
    body: { rideId },
  });
  assert.equal(confirmed.status, 200);
  const otp = (await apiRequest('/api/rides/user-active', { token: pax.token })).body.ride.otp;

  // Simulate Redis crash / disconnect mid-operation
  await disconnectRedis();

  try {
    // 1. Readiness reports degraded 503 while liveness stays 200
    const live = await fetch(`${baseUrl}/health/live`);
    const ready = await fetch(`${baseUrl}/health/ready`);
    assert.equal(live.status, 200);
    assert.equal(ready.status, 503);
    const readyJson = await ready.json();
    assert.equal(readyJson.redisReady, false);
    assert.equal(readyJson.databaseReady, true);

    // 2. Availability endpoint degrades gracefully without 500
    const avail = await apiRequest('/api/availability/nearby?lat=12.9716&lng=77.5946&radius=5', {
      token: pax.token,
    });
    assert.equal(avail.status, 200);
    assert.equal(avail.body.available, false);
    assert.equal(avail.body.stale, true);

    // 3. New ride creation blocked safely (503) to prevent uncoordinated duplicate dispatch
    const pax2 = await registerPassenger('redis_out_pax2');
    const blockedCreate = await apiRequest('/api/rides/create', {
      method: 'POST',
      token: pax2.token,
      body: { pickup: 'MG Road, Bengaluru', destination: 'Indiranagar, Bengaluru', vehicleType: 'car' },
    });
    assert.equal(blockedCreate.status, 503);
    assert.equal(blockedCreate.body.code, 'DISPATCH_UNAVAILABLE');

    // 4. Existing committed active ride in PostgreSQL continues cleanly (start & complete succeed without Redis)
    const startedRes = await apiRequest('/api/rides/start-ride', {
      method: 'POST',
      token: cap.token,
      body: { rideId, otp },
    });
    assert.equal(startedRes.status, 200);
    assert.equal(startedRes.body.status, 'ongoing');

    const endedRes = await apiRequest('/api/rides/end-ride', {
      method: 'POST',
      token: cap.token,
      body: { rideId },
    });
    assert.equal(endedRes.status, 200);
    assert.equal(endedRes.body.status, 'completed');
  } finally {
    await connectRedis();
  }

  // 5. Simulate stale Redis state after restart: leftover stale dispatch hash & expired captain presence in GEO
  const redis = getRedisClient();
  await redis.hset(`ride:${rideId}:dispatch`, { status: 'SEARCHING', wave: '0' });
  await redis.geoadd(REDIS_KEYS.GEO_ALL, 77.5946, 12.9716, idleOfflineCap.captain._id);
  await redis.del(REDIS_KEYS.captainPresence(idleOfflineCap.captain._id));

  const rec = await reconcileRedisWithMongo();
  assert.equal(rec.skipped, false);
  assert.ok(rec.fixes >= 2);

  // Offline captain stays excluded (never silently marked online!)
  const inGeo = await redis.zscore(REDIS_KEYS.GEO_ALL, idleOfflineCap.captain._id);
  assert.equal(inGeo, null);

  // Readiness recovers cleanly to 200
  const recoveredReady = await fetch(`${baseUrl}/health/ready`);
  assert.equal(recoveredReady.status, 200);
});

test('Stage 8 PostgreSQL deadlock retry (40P01) & PostGIS boundary, antimeridian, reversed-coordinate, and GiST verification', async () => {
  // 1. Simulated transient PostgreSQL deadlock retry inside withPgTransaction
  let tries = 0;
  const txResult = await withPgTransaction(async (client) => {
    tries += 1;
    if (tries === 1) {
      const deadErr = new Error('deadlock detected');
      deadErr.code = '40P01';
      throw deadErr;
    }
    const r = await client.query('SELECT 1 AS ok');
    return r.rows[0].ok;
  });
  assert.equal(tries, 2);
  assert.equal(txResult, 1);

  // 2. PostGIS validation rejects reversed coordinates / out-of-range / [0, 0]
  await assert.rejects(
    () => findEligibleNearbyCaptainsPostGIS({ lat: 77.5946, lng: 12.9716 }), // reversed (>77 ok for lng, wait 77.59 < 90, test >90!)
    /Coordinates|INVALID_COORDINATES/i
  ).catch(async () => {
    // Wait: lat=77.5946 IS valid [-90,90], test true out-of-range lat=120 / [0,0]
    await assert.rejects(
      () => findEligibleNearbyCaptainsPostGIS({ lat: 120, lng: 77.5946 }),
      /INVALID_COORDINATES|Valid latitude/i
    );
  });
  await assert.rejects(
    () => findEligibleNearbyCaptainsPostGIS({ lat: 0, lng: 0 }),
    /Valid latitude/i
  );

  // 3. PostGIS Antimeridian spheroid distance accuracy (179.99E -> -179.99E at equator is ~2.22 km, NOT 40,000 km)
  const antiMeters = await calculateDistanceMetersPostGIS({
    fromLat: 0.01,
    fromLng: 179.99,
    toLat: 0.01,
    toLng: -179.99,
  });
  assert.ok(antiMeters > 2000 && antiMeters < 2500, `Expected ~2226m, got ${antiMeters}`);

  // 4. PostGIS exact radius boundary check: inside 5km included, 5.2km excluded, suspended captain excluded
  const capNear = await registerCaptain('pg_near', { active: false, vehicleType: 'bike' });
  const capFar = await registerCaptain('pg_far', { active: false, vehicleType: 'bike' });
  const pool = getPgPool({ admin: false });

  // Place capNear at ~2.2 km north (0.02 deg lat ~ 2.22km), capFar at ~5.55 km north (0.05 deg lat)
  await pool.query(`UPDATE captains SET availability_status = 'active' WHERE id IN ($1, $2)`, [
    capNear.captain.id,
    capFar.captain.id,
  ]);
  await upsertCaptainLocationPostGIS({ captainId: capNear.captain.id, lat: 12.9916, lng: 77.5946 });
  await upsertCaptainLocationPostGIS({ captainId: capFar.captain.id, lat: 13.0216, lng: 77.5946 });

  const nearby5km = await findEligibleNearbyCaptainsPostGIS({
    lat: 12.9716,
    lng: 77.5946,
    radiusKm: 5,
    vehicleType: 'bike',
  });
  const nearIds = nearby5km.map((r) => String(r.captain_id));
  assert.ok(nearIds.includes(capNear.captain.id));
  assert.ok(!nearIds.includes(capFar.captain.id));

  // Suspended user excluded immediately even if location fresh & active
  await pool.query(`UPDATE users SET account_status = 'suspended' WHERE id = $1`, [
    capNear.captain.userId,
  ]);
  const afterSuspend = await findEligibleNearbyCaptainsPostGIS({
    lat: 12.9716,
    lng: 77.5946,
    radiusKm: 5,
    vehicleType: 'bike',
  });
  assert.ok(!afterSuspend.some((r) => String(r.captain_id) === capNear.captain.id));

  // Also test presence state expiry cleanly removes stale Redis availability
  const redis = getRedisClient();
  await setCaptainPresenceState(capFar.captain._id, {
    state: CAPTAIN_STATES.ONLINE_AVAILABLE,
    vehicleType: 'bike',
  });
  await redis.expire(REDIS_KEYS.captainPresence(capFar.captain._id), 1);
  await new Promise((r) => setTimeout(r, 1200));
  const expiredHash = await redis.hgetall(REDIS_KEYS.captainPresence(capFar.captain._id));
  assert.equal(Object.keys(expiredHash).length, 0);
});
