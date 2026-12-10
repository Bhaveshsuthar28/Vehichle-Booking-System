import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcrypt';
import {
  apiRequest,
  connectAuthenticatedSocket,
  registerCaptain,
  registerPassenger,
  resetTestDatabase,
  startTestServer,
  stopTestServer,
} from './testHelper.js';
import { getPgPool } from '../src/config/database.pg.js';
import { getRedisClient, REDIS_KEYS } from '../src/services/redis.service.js';
import { addCaptainToGeo, CAPTAIN_STATES, setCaptainPresenceState } from '../src/services/presence.service.js';
import { pgCaptainRepository } from '../src/database/repositories/pg.repositories.js';

before(async () => {
  await startTestServer();
});

beforeEach(async () => {
  await resetTestDatabase();
});

after(async () => {
  await stopTestServer();
});

const percentile = (sorted, p) => {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor(sorted.length * p));
  return Number(sorted[idx].toFixed(2));
};

const timedApiRequest = async (path, opts) => {
  const t0 = performance.now();
  const res = await apiRequest(path, opts);
  return { ...res, durationMs: performance.now() - t0 };
};

test('Ride lifecycle validation & invariants: same pickup/dest, bad vehicle, server fare authority, state transition guards & payment ledger', async () => {
  const pax = await registerPassenger('life_pax');
  const cap = await registerCaptain('life_cap', {
    location: { lat: 12.9716, lng: 77.5946 },
    vehicleType: 'car',
  });

  // Invalid inputs
  const sameLoc = await apiRequest('/api/rides/create', {
    method: 'POST',
    token: pax.token,
    body: { pickup: 'MG Road, Bengaluru', destination: 'mg road, bengaluru', vehicleType: 'car' },
  });
  assert.equal(sameLoc.status, 400);
  assert.equal(sameLoc.body.code, 'SAME_PICKUP_DESTINATION');

  const badVeh = await apiRequest('/api/rides/create', {
    method: 'POST',
    token: pax.token,
    body: { pickup: 'MG Road, Bengaluru', destination: 'Indiranagar, Bengaluru', vehicleType: 'helicopter' },
  });
  assert.equal(badVeh.status, 400);

  // Manipulated negative fare in request body is ignored; server computes positive fare
  const idemKey = 'idem-ride-phase6-1';
  const create1 = await apiRequest('/api/rides/create', {
    method: 'POST',
    token: pax.token,
    headers: { 'Idempotency-Key': idemKey },
    body: {
      pickup: 'MG Road, Bengaluru',
      destination: 'Indiranagar, Bengaluru',
      vehicleType: 'car',
      fare: -9999,
    },
  });
  assert.equal(create1.status, 201);
  assert.ok(create1.body.fare > 0);
  const rideId = create1.body._id;

  // Idempotency key reuse returns same ride without creating duplicate
  const createReplay = await apiRequest('/api/rides/create', {
    method: 'POST',
    token: pax.token,
    headers: { 'Idempotency-Key': idemKey },
    body: {
      pickup: 'MG Road, Bengaluru',
      destination: 'Indiranagar, Bengaluru',
      vehicleType: 'car',
    },
  });
  assert.equal(createReplay.status, 200);
  assert.equal(createReplay.body._id, rideId);

  // Confirm -> Duplicate Start -> End -> Verify invalid reverse transitions
  const confirm = await apiRequest('/api/rides/confirm', {
    method: 'POST',
    token: cap.token,
    body: { rideId },
  });
  assert.equal(confirm.status, 200);

  const active = await apiRequest('/api/rides/user-active', { token: pax.token });
  const otp = active.body.ride.otp;

  const start1 = await apiRequest('/api/rides/start-ride', {
    method: 'POST',
    token: cap.token,
    body: { rideId, otp },
  });
  assert.equal(start1.status, 200);
  assert.equal(start1.body.status, 'ongoing');

  // Duplicate ride-start rejected (409)
  const start2 = await apiRequest('/api/rides/start-ride', {
    method: 'POST',
    token: cap.token,
    body: { rideId, otp },
  });
  assert.equal(start2.status, 409);

  // Complete ride
  const end1 = await apiRequest('/api/rides/end-ride', {
    method: 'POST',
    token: cap.token,
    body: { rideId },
  });
  assert.equal(end1.status, 200);
  assert.equal(end1.body.status, 'completed');

  // Repeat completion rejected (409) & cancel after completion rejected (409)
  const end2 = await apiRequest('/api/rides/end-ride', {
    method: 'POST',
    token: cap.token,
    body: { rideId },
  });
  assert.equal(end2.status, 409);

  const cancelAfterComplete = await apiRequest('/api/rides/cancel', {
    method: 'POST',
    token: pax.token,
    body: { rideId },
  });
  assert.equal(cancelAfterComplete.status, 409);

  // Verify single authoritative payment record in Citus/PG for completed ride
  const payRes = await getPgPool({ admin: false }).query(
    `SELECT amount, currency, payment_method, payment_status FROM payments WHERE ride_id = $1`,
    [end1.body.id]
  );
  assert.equal(payRes.rowCount, 1);
  assert.equal(payRes.rows[0].payment_method, 'cash');
  assert.equal(payRes.rows[0].payment_status, 'pending');
  assert.ok(Number(payRes.rows[0].amount) > 0);
});

test('Completion after cancellation is blocked & Captain cancelling after accept releases Passenger cleanly', async () => {
  const pax = await registerPassenger('can_after_pax');
  const cap = await registerCaptain('can_after_cap', {
    location: { lat: 12.9716, lng: 77.5946 },
    vehicleType: 'bike',
  });

  const ride = await apiRequest('/api/rides/create', {
    method: 'POST',
    token: pax.token,
    body: { pickup: 'MG Road, Bengaluru', destination: 'Indiranagar, Bengaluru', vehicleType: 'bike' },
  });
  const rideId = ride.body._id;

  const confirm = await apiRequest('/api/rides/confirm', {
    method: 'POST',
    token: cap.token,
    body: { rideId },
  });
  assert.equal(confirm.status, 200);

  const capCancel = await apiRequest('/api/rides/captain-cancel', {
    method: 'POST',
    token: cap.token,
    body: { rideId, reason: 'Flat tire before pickup' },
  });
  assert.equal(capCancel.status, 200);
  assert.equal(capCancel.body.status, 'cancelled');

  // Completion after cancellation must fail cleanly
  const lateEnd = await apiRequest('/api/rides/end-ride', {
    method: 'POST',
    token: cap.token,
    body: { rideId },
  });
  assert.equal(lateEnd.status, 409);
});

test('Stage 6 High-Scale Race: 50 and 100 concurrent Captains accepting the same ride allow strictly 1 winner + latency telemetry', async () => {
  const pax = await registerPassenger('race100_pax');
  const pool = getPgPool({ admin: false });
  const pwHash = await bcrypt.hash('password123', 4);
  const jwtLib = (await import('jsonwebtoken')).default;

  // Bulk provision 100 active captains directly in ridemesh_test + Redis GEO
  const captains = [];
  const redis = getRedisClient();
  const nowStr = String(Date.now());
  for (let i = 0; i < 100; i += 1) {
    const email = `race100.cap.${i}@ridemesh.test`;
    const lat = 12.9716 + (i % 10) * 0.0005;
    const lng = 77.5946 + Math.floor(i / 10) * 0.0005;
    const created = await pgCaptainRepository.create({
      firstname: 'RaceCap',
      lastname: `Num${String(i).padStart(3, '0')}`,
      email,
      passwordHash: pwHash,
      color: 'Yellow',
      plate: `KA60R${String(i + 1).padStart(3, '0')}`,
      capacity: 3,
      vehicleType: 'auto',
    });
    await pgCaptainRepository.setAvailabilityStatus(created._id, 'active');
    await addCaptainToGeo({
      captainId: created._id,
      vehicleType: 'auto',
      lat,
      lng,
    });
    await setCaptainPresenceState(created._id, {
      state: CAPTAIN_STATES.ONLINE_AVAILABLE,
      vehicleType: 'auto',
    });
    await redis.hset(REDIS_KEYS.captainLocation(created._id), {
      lat: String(lat),
      lng: String(lng),
      updatedAt: nowStr,
    });
    await redis.expire(REDIS_KEYS.captainLocation(created._id), 120);
    const token = jwtLib.sign({ _id: created._id, role: 'captain', tokenVersion: 0 }, process.env.JWT_SECRET, {
      expiresIn: '1h',
    });
    captains.push({ id: created._id, token });
  }

  // Test A: 50 simultaneous accepts on Ride 1
  const ride1 = await apiRequest('/api/rides/create', {
    method: 'POST',
    token: pax.token,
    body: { pickup: 'MG Road, Bengaluru', destination: 'Indiranagar, Bengaluru', vehicleType: 'auto' },
  });
  assert.equal(ride1.status, 201);

  // Grant offer records to all 50 for direct race stress
  const r50Key = `ride:${ride1.body._id}:offers`;
  const multi50 = redis.multi();
  for (let i = 0; i < 50; i += 1) {
    multi50.hset(
      r50Key,
      captains[i].id,
      JSON.stringify({ status: 'OFFERED', wave: 0, expiresAt: Date.now() + 30_000 })
    );
  }
  await multi50.exec();

  const res50 = await Promise.all(
    captains.slice(0, 50).map((c) =>
      timedApiRequest('/api/rides/confirm', {
        method: 'POST',
        token: c.token,
        body: { rideId: ride1.body._id },
      })
    )
  );
  const wins50 = res50.filter((r) => r.status === 200);
  const rejects50 = res50.filter((r) => r.status === 409);
  assert.equal(wins50.length, 1);
  assert.equal(rejects50.length, 49);

  // Cancel Ride 1 so Passenger can book Ride 2 for 100-Captain race
  await apiRequest('/api/rides/cancel', {
    method: 'POST',
    token: pax.token,
    body: { rideId: ride1.body._id },
  });

  // Ensure winning captain is released back to ONLINE_AVAILABLE cleanly
  const winner1Id = wins50[0].body.captain?._id || wins50[0].body.captain?.id;
  if (winner1Id) {
    await setCaptainPresenceState(winner1Id, {
      state: CAPTAIN_STATES.ONLINE_AVAILABLE,
      vehicleType: 'auto',
    });
  }

  const ride2 = await apiRequest('/api/rides/create', {
    method: 'POST',
    token: pax.token,
    body: { pickup: 'MG Road, Bengaluru', destination: 'Indiranagar, Bengaluru', vehicleType: 'auto' },
  });
  assert.equal(ride2.status, 201);

  const r100Key = `ride:${ride2.body._id}:offers`;
  const multi100 = redis.multi();
  for (let i = 0; i < 100; i += 1) {
    multi100.hset(
      r100Key,
      captains[i].id,
      JSON.stringify({ status: 'OFFERED', wave: 0, expiresAt: Date.now() + 30_000 })
    );
  }
  await multi100.exec();

  const res100 = await Promise.all(
    captains.map((c) =>
      timedApiRequest('/api/rides/confirm', {
        method: 'POST',
        token: c.token,
        body: { rideId: ride2.body._id },
      })
    )
  );
  const wins100 = res100.filter((r) => r.status === 200);
  const rejects100 = res100.filter((r) => r.status === 409);
  const sortedLat100 = res100.map((r) => r.durationMs).sort((a, b) => a - b);

  assert.equal(wins100.length, 1);
  assert.equal(rejects100.length, 99);

  // DB invariant check: 0 duplicate assignments, <= 1 row in captain_active_rides for this ride
  const activeCount = await pool.query(
    `SELECT count(*)::int AS c FROM captain_active_rides WHERE ride_id = $1`,
    [ride2.body.id]
  );
  assert.equal(activeCount.rows[0].c, 1);

  console.log(
    JSON.stringify({
      scenario: '100_concurrent_captain_accepts',
      wins: wins100.length,
      rejected409: rejects100.length,
      p50Ms: percentile(sortedLat100, 0.5),
      p95Ms: percentile(sortedLat100, 0.95),
      p99Ms: percentile(sortedLat100, 0.99),
    })
  );
});

test('Location privacy, invalid socket payloads, cross-ride room spying blocked & active ride count exclusion', async () => {
  const paxA = await registerPassenger('priv_pax_a');
  const paxB = await registerPassenger('priv_pax_b');
  const cap = await registerCaptain('priv_cap', {
    location: { lat: 12.9716, lng: 77.5946 },
    vehicleType: 'bike',
  });

  // Availability endpoint exposes coarse quantized cells (~0.005 deg) & zero private captain IDs/emails
  const availRes = await apiRequest('/api/availability/nearby?lat=12.9716&lng=77.5946&radius=5', {
    token: paxA.token,
  });
  assert.equal(availRes.status, 200);
  assert.equal(availRes.body.counts.bike, 1);
  assert.ok(availRes.body.cells.length >= 1);
  const serialized = JSON.stringify(availRes.body);
  assert.ok(!serialized.includes(cap.captain._id));
  assert.ok(!serialized.includes(cap.captain.email));

  // Create ride for Pax A and verify Pax B cannot spy on Pax A's ride room via socket
  const ride = await apiRequest('/api/rides/create', {
    method: 'POST',
    token: paxA.token,
    body: { pickup: 'MG Road, Bengaluru', destination: 'Indiranagar, Bengaluru', vehicleType: 'bike' },
  });
  const sB = await connectAuthenticatedSocket(paxB.token, 'user');

  const errPromise = new Promise((resolve) => sB.once('error', resolve));
  sB.emit('join-ride', { rideId: ride.body._id });
  const sockErr = await errPromise;
  assert.equal(sockErr.code, 'FORBIDDEN_RIDE_ROOM');

  // Invalid coordinates (NaN / >90 lat) rejected cleanly via error event
  const sCap = await connectAuthenticatedSocket(cap.token, 'captain');
  const locErrPromise = new Promise((resolve) => sCap.once('error', resolve));
  sCap.emit('update-location-captain', { location: { lat: 999, lng: 77.5 } });
  const locErr = await locErrPromise;
  assert.equal(locErr.code, 'INVALID_LOCATION');

  // Cancel Ride 1 and verify 1 Captain accepting TWO different pending rides concurrently wins strictly 1
  await apiRequest('/api/rides/cancel', {
    method: 'POST',
    token: paxA.token,
    body: { rideId: ride.body._id },
  });

  const [rideX, rideY] = await Promise.all([
    apiRequest('/api/rides/create', {
      method: 'POST',
      token: paxA.token,
      body: { pickup: 'MG Road, Bengaluru', destination: 'Indiranagar, Bengaluru', vehicleType: 'bike' },
    }),
    apiRequest('/api/rides/create', {
      method: 'POST',
      token: paxB.token,
      body: { pickup: 'MG Road, Bengaluru', destination: 'Indiranagar, Bengaluru', vehicleType: 'bike' },
    }),
  ]);
  assert.equal(rideX.status, 201);
  assert.equal(rideY.status, 201);

  const doubleAccept = await Promise.all([
    apiRequest('/api/rides/confirm', { method: 'POST', token: cap.token, body: { rideId: rideX.body._id } }),
    apiRequest('/api/rides/confirm', { method: 'POST', token: cap.token, body: { rideId: rideY.body._id } }),
  ]);
  const capWins = doubleAccept.filter((r) => r.status === 200);
  const capBlocked = doubleAccept.filter((r) => r.status === 409);
  assert.equal(capWins.length, 1);
  assert.equal(capBlocked.length, 1);

  sB.close();
  sCap.close();
});
