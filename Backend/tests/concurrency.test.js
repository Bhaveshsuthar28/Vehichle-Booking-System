import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  apiRequest,
  countTestRidesForPassenger,
  findTestRideById,
  registerCaptain,
  registerPassenger,
  resetTestDatabase,
  startTestServer,
  stopTestServer,
} from './testHelper.js';

before(async () => {
  await startTestServer();
});

beforeEach(async () => {
  await resetTestDatabase();
});

after(async () => {
  await stopTestServer();
});

test('Concurrent Captain acceptance: 2 and 5 simultaneous confirm requests allow exactly 1 winner', async () => {
  const passengerTwo = await registerPassenger('conc_p2');
  const pairCaptains = await Promise.all([
    registerCaptain('conc_pair_0', { active: true }),
    registerCaptain('conc_pair_1', { active: true }),
  ]);
  const pairRide = await apiRequest('/api/rides/create', {
    method: 'POST',
    token: passengerTwo.token,
    body: {
      pickup: 'Koramangala, Bengaluru',
      destination: 'Indiranagar, Bengaluru',
      vehicleType: 'car',
    },
  });
  assert.equal(pairRide.status, 201);
  const pairResults = await Promise.all(
    pairCaptains.map((cap) =>
      apiRequest('/api/rides/confirm', {
        method: 'POST',
        token: cap.token,
        body: { rideId: pairRide.body._id },
      })
    )
  );
  assert.equal(pairResults.filter((r) => r.status === 200).length, 1);
  assert.equal(pairResults.filter((r) => r.status === 409).length, 1);

  await resetTestDatabase();

  const passenger = await registerPassenger('conc_p');
  const captains = await Promise.all(
    Array.from({ length: 5 }, (_, idx) => registerCaptain(`conc_c_${idx}`, { active: true }))
  );

  const createRes = await apiRequest('/api/rides/create', {
    method: 'POST',
    token: passenger.token,
    body: {
      pickup: 'Koramangala, Bengaluru',
      destination: 'Indiranagar, Bengaluru',
      vehicleType: 'car',
    },
  });
  assert.equal(createRes.status, 201);

  const results = await Promise.all(
    captains.map((cap) =>
      apiRequest('/api/rides/confirm', {
        method: 'POST',
        token: cap.token,
        body: { rideId: createRes.body._id },
      })
    )
  );

  const successes = results.filter((r) => r.status === 200);
  const conflicts = results.filter((r) => r.status === 409);

  assert.equal(successes.length, 1);
  assert.equal(conflicts.length, 4);

  const dbRide = await findTestRideById(createRes.body._id);
  assert.equal(dbRide.status, 'accepted');
  assert.ok(dbRide.captain);
});

test('Captain already on an active ride cannot accept a second ride (409)', async () => {
  const p1 = await registerPassenger('busy_p1');
  const p2 = await registerPassenger('busy_p2');
  const cap = await registerCaptain('busy_cap', { active: true });

  const r1 = await apiRequest('/api/rides/create', {
    method: 'POST',
    token: p1.token,
    body: { pickup: 'Koramangala', destination: 'Indiranagar', vehicleType: 'car' },
  });
  const r2 = await apiRequest('/api/rides/create', {
    method: 'POST',
    token: p2.token,
    body: { pickup: 'Koramangala', destination: 'Indiranagar', vehicleType: 'auto' },
  });

  const accept1 = await apiRequest('/api/rides/confirm', {
    method: 'POST',
    token: cap.token,
    body: { rideId: r1.body._id },
  });
  assert.equal(accept1.status, 200);

  const accept2 = await apiRequest('/api/rides/confirm', {
    method: 'POST',
    token: cap.token,
    body: { rideId: r2.body._id },
  });
  assert.equal(accept2.status, 409);
  assert.equal(accept2.body.code, 'CAPTAIN_ALREADY_ON_RIDE');
});

test('Duplicate concurrent Passenger booking requests create at most 1 active ride', async () => {
  const passenger = await registerPassenger('dup_p');

  // Same Idempotency-Key fired concurrently
  const idempResults = await Promise.all(
    Array.from({ length: 3 }, () =>
      apiRequest('/api/rides/create', {
        method: 'POST',
        token: passenger.token,
        headers: { 'Idempotency-Key': 'same-key-abc' },
        body: { pickup: 'Koramangala', destination: 'Indiranagar', vehicleType: 'car' },
      })
    )
  );

  const activeCount = await countTestRidesForPassenger(passenger.user._id);
  assert.equal(activeCount, 1);
  assert.ok(idempResults.every((r) => r.status === 200 || r.status === 201));

  // Second booking without Idempotency-Key while ride is active fails with 409
  const secondActive = await apiRequest('/api/rides/create', {
    method: 'POST',
    token: passenger.token,
    body: { pickup: 'Koramangala', destination: 'Indiranagar', vehicleType: 'bike' },
  });
  assert.equal(secondActive.status, 409);
  assert.equal(secondActive.body.code, 'ACTIVE_RIDE_EXISTS');
});

test('Rate limiter middleware enforces 429 threshold when enabled', async () => {
  const { createRateLimiter } = await import('../src/middlewares/rateLimit.middleware.js');
  const prev = process.env.DISABLE_RATE_LIMIT;
  process.env.DISABLE_RATE_LIMIT = 'false';

  try {
    const limiter = createRateLimiter({ windowMs: 10_000, max: 3, keyPrefix: 'unit-test' });
    let lastStatus = 200;
    for (let i = 0; i < 4; i += 1) {
      const req = { ip: '127.0.0.1', requestId: 'req-1' };
      const res = {
        headers: {},
        setHeader(k, v) {
          this.headers[k] = v;
        },
        status(code) {
          lastStatus = code;
          return this;
        },
        json() {
          return this;
        },
      };
      let nextCalled = false;
      await limiter(req, res, () => {
        nextCalled = true;
      });
      if (i < 3) assert.equal(nextCalled, true);
      else assert.equal(lastStatus, 429);
    }
  } finally {
    process.env.DISABLE_RATE_LIMIT = prev;
  }
});
