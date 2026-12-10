import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  apiRequest,
  connectAuthenticatedSocket,
  connectRedis,
  disconnectRedis,
  findTestRideById,
  getRedisClient,
  registerCaptain,
  registerPassenger,
  resetTestDatabase,
  startTestServer,
  stopTestServer,
  updateTestRideStatus,
  waitForSocketEvent,
} from './testHelper.js';
import { REDIS_KEYS } from '../src/services/redis.service.js';
import { heartbeatPresence } from '../src/services/presence.service.js';
import { dispatchRideWave } from '../src/services/dispatch.service.js';
import { reconcileRedisWithMongo } from '../src/services/reconciliation.service.js';

before(async () => {
  await startTestServer();
});

beforeEach(async () => {
  await resetTestDatabase();
});

after(async () => {
  await stopTestServer();
});

test('Vehicle-type matching: Bike, Auto, and Car requests strictly match their exact vehicle category', async () => {
  const passenger = await registerPassenger('vmatch_p');
  const bikeCap = await registerCaptain('vm_bike', { vehicleType: 'bike' });
  const autoCap = await registerCaptain('vm_auto', { vehicleType: 'auto' });
  const carCap = await registerCaptain('vm_car', { vehicleType: 'car' });

  const sBike = await connectAuthenticatedSocket(bikeCap.token, 'captain');
  const sAuto = await connectAuthenticatedSocket(autoCap.token, 'captain');
  const sCar = await connectAuthenticatedSocket(carCap.token, 'captain');

  const acks = [
    waitForSocketEvent(sBike, 'location-updated'),
    waitForSocketEvent(sAuto, 'location-updated'),
    waitForSocketEvent(sCar, 'location-updated'),
  ];
  sBike.emit('update-location-captain', { location: { lat: 12.9716, lng: 77.5946 } });
  sAuto.emit('update-location-captain', { location: { lat: 12.9718, lng: 77.5948 } });
  sCar.emit('update-location-captain', { location: { lat: 12.972, lng: 77.595 } });
  await Promise.all(acks);

  let autoOffers = 0;
  let carOffers = 0;
  sAuto.on('new-ride', () => {
    autoOffers += 1;
  });
  sCar.on('new-ride', () => {
    carOffers += 1;
  });

  const bikeOfferPromise = waitForSocketEvent(sBike, 'new-ride');
  const createRes = await apiRequest('/api/rides/create', {
    method: 'POST',
    token: passenger.token,
    body: { pickup: 'Koramangala', destination: 'Indiranagar', vehicleType: 'bike' },
  });
  assert.equal(createRes.status, 201);
  assert.equal(createRes.body.dispatchedCount, 1);

  const bikeOffer = await bikeOfferPromise;
  assert.equal(bikeOffer.vehicleType, 'bike');

  await new Promise((r) => setTimeout(r, 150));
  assert.equal(autoOffers, 0);
  assert.equal(carOffers, 0);

  // Car Captain attempting to accept a Bike ride must be rejected (403)
  const wrongVehicleConfirm = await apiRequest('/api/rides/confirm', {
    method: 'POST',
    token: carCap.token,
    body: { rideId: createRes.body._id },
  });
  assert.equal(wrongVehicleConfirm.status, 403);

  sBike.close();
  sAuto.close();
  sCar.close();
});

test('First-accept-wins across 10 simultaneous Captains: 1 wins, 9 get 409 and ride-offer-closed', async () => {
  const passenger = await registerPassenger('ten_p');
  const captains = await Promise.all(
    Array.from({ length: 10 }, (_, idx) =>
      registerCaptain(`ten_c_${idx}`, { vehicleType: 'bike' })
    )
  );

  const sockets = await Promise.all(
    captains.map((c) => connectAuthenticatedSocket(c.token, 'captain'))
  );

  await Promise.all(
    sockets.map((s, idx) => {
      const ack = waitForSocketEvent(s, 'location-updated');
      s.emit('update-location-captain', {
        location: { lat: 12.9716 + idx * 0.0002, lng: 77.5946 + idx * 0.0002 },
      });
      return ack;
    })
  );

  const offerPromises = sockets.map((s) => waitForSocketEvent(s, 'new-ride'));
  const createRes = await apiRequest('/api/rides/create', {
    method: 'POST',
    token: passenger.token,
    body: { pickup: 'Koramangala', destination: 'Indiranagar', vehicleType: 'bike' },
  });
  assert.equal(createRes.status, 201);
  assert.equal(createRes.body.dispatchedCount, 10);
  await Promise.all(offerPromises);

  const closedNotices = [];
  sockets.forEach((s) => {
    s.on('ride-offer-closed', (payload) => closedNotices.push(payload));
  });

  // All 10 Captains click Accept simultaneously
  const acceptResults = await Promise.all(
    captains.map((c) =>
      apiRequest('/api/rides/confirm', {
        method: 'POST',
        token: c.token,
        body: { rideId: createRes.body._id },
      })
    )
  );

  const winners = acceptResults.filter((r) => r.status === 200);
  const losers = acceptResults.filter((r) => r.status === 409);

  assert.equal(winners.length, 1);
  assert.equal(losers.length, 9);

  await new Promise((r) => setTimeout(r, 250));
  assert.equal(closedNotices.length, 9);
  assert.ok(closedNotices.every((n) => n.status === 'LOST_TO_OTHER_CAPTAIN'));

  // Winning captain must be removed from Redis GEO and marked ON_RIDE
  const winnerId = winners[0].body.captain._id;
  const redis = getRedisClient();
  const winnerScore = await redis.zscore(REDIS_KEYS.geoByVehicle('bike'), winnerId);
  assert.equal(winnerScore, null);
  const winnerPresence = await redis.hgetall(REDIS_KEYS.captainPresence(winnerId));
  assert.equal(winnerPresence.state, 'ON_RIDE');

  sockets.forEach((s) => s.close());
});

test('Active-ride exclusion & post-completion return to GEO, plus offline during active ride preserves trip', async () => {
  const p1 = await registerPassenger('act_p1');
  const p2 = await registerPassenger('act_p2');
  const cap = await registerCaptain('act_c1', { vehicleType: 'auto' });

  const sUser1 = await connectAuthenticatedSocket(p1.token, 'user');
  const sCap = await connectAuthenticatedSocket(cap.token, 'captain');

  const ack = waitForSocketEvent(sCap, 'location-updated');
  sCap.emit('update-location-captain', { location: { lat: 12.9716, lng: 77.5946 } });
  await ack;

  const confirmedPromise = waitForSocketEvent(sUser1, 'ride-confirmed');
  const r1 = await apiRequest('/api/rides/create', {
    method: 'POST',
    token: p1.token,
    body: { pickup: 'Koramangala', destination: 'Indiranagar', vehicleType: 'auto' },
  });
  await apiRequest('/api/rides/confirm', {
    method: 'POST',
    token: cap.token,
    body: { rideId: r1.body._id },
  });
  const confirmed = await confirmedPromise;

  // Captain is ON_RIDE -> second passenger request must NOT dispatch to this busy captain
  const r2 = await apiRequest('/api/rides/create', {
    method: 'POST',
    token: p2.token,
    body: { pickup: 'Koramangala', destination: 'Indiranagar', vehicleType: 'auto' },
  });
  assert.equal(r2.body.dispatchedCount, 0);

  // Start and complete ride 1 -> Captain automatically returns to GEO discovery
  await apiRequest('/api/rides/start-ride', {
    method: 'POST',
    token: cap.token,
    body: { rideId: r1.body._id, otp: confirmed.otp },
  });
  await apiRequest('/api/rides/end-ride', {
    method: 'POST',
    token: cap.token,
    body: { rideId: r1.body._id },
  });

  const redis = getRedisClient();
  const restoredScore = await redis.zscore(REDIS_KEYS.geoByVehicle('auto'), cap.captain._id);
  assert.ok(restoredScore !== null);

  // If captain goes offline while on a ride, ride remains accepted/ongoing and GEO is cleared
  const r3 = await apiRequest('/api/rides/create', {
    method: 'POST',
    token: p1.token,
    body: { pickup: 'Koramangala', destination: 'Indiranagar', vehicleType: 'auto' },
  });
  await apiRequest('/api/rides/confirm', {
    method: 'POST',
    token: cap.token,
    body: { rideId: r3.body._id },
  });
  const offRes = await apiRequest('/api/captains/status', {
    method: 'PATCH',
    token: cap.token,
    body: { status: 'inactive' },
  });
  assert.equal(offRes.body.activeRidePreserved, true);
  const dbRide3 = await findTestRideById(r3.body._id);
  assert.equal(dbRide3.status, 'accepted');

  sUser1.close();
  sCap.close();
});

test('Offer expiry blocks late acceptance and radius expansion finds distant Captain on stage 2', async () => {
  const passenger = await registerPassenger('exp_p');
  const nearCap = await registerCaptain('exp_near', { vehicleType: 'car' });
  // Place distant captain ~7.5 km away (outside 5 km stage 0, inside 10 km stage 1)
  const farCap = await registerCaptain('exp_far', {
    vehicleType: 'car',
    location: { lat: 13.038, lng: 77.5946 },
  });

  const sNear = await connectAuthenticatedSocket(nearCap.token, 'captain');
  const ackNear = waitForSocketEvent(sNear, 'location-updated');
  sNear.emit('update-location-captain', { location: { lat: 12.9716, lng: 77.5946 } });
  await ackNear;

  const sFar = await connectAuthenticatedSocket(farCap.token, 'captain');
  const ackFar = waitForSocketEvent(sFar, 'location-updated');
  sFar.emit('update-location-captain', { location: { lat: 13.038, lng: 77.5946 } });
  await ackFar;

  const createRes = await apiRequest('/api/rides/create', {
    method: 'POST',
    token: passenger.token,
    body: { pickup: 'Koramangala', destination: 'Indiranagar', vehicleType: 'car' },
  });
  const redis = getRedisClient();
  assert.equal(createRes.body.dispatchedCount, 1);

  // Force expire nearCap's offer in Redis -> late confirm returns 409 OFFER_EXPIRED
  await redis.hset(REDIS_KEYS.rideOffer(createRes.body._id, nearCap.captain._id), {
    status: 'EXPIRED',
  });
  const lateAccept = await apiRequest('/api/rides/confirm', {
    method: 'POST',
    token: nearCap.token,
    body: { rideId: createRes.body._id },
  });
  assert.equal(lateAccept.status, 409);
  assert.equal(lateAccept.body.code, 'OFFER_EXPIRED');

  // Stage 1 radius expansion (10 km) discovers farCap without re-notifying nearCap
  const farOfferPromise = waitForSocketEvent(sFar, 'new-ride');
  const rideDoc = await findTestRideById(createRes.body._id);
  const stage1 = await dispatchRideWave(rideDoc, 1);
  assert.equal(stage1.radiusKm, 10);
  assert.equal(stage1.dispatchedCount, 1);
  const farOffer = await farOfferPromise;
  assert.equal(farOffer._id, createRes.body._id);

  sNear.close();
  sFar.close();
});

test('Availability map API returns vehicle counts and coarse cells without leaking private Captain coords', async () => {
  const passenger = await registerPassenger('avail_p');
  const bikeCap = await registerCaptain('av_bike', {
    vehicleType: 'bike',
    location: { lat: 12.9716123, lng: 77.5946123 },
  });
  const carCap = await registerCaptain('av_car', {
    vehicleType: 'car',
    location: { lat: 12.9721123, lng: 77.5951123 },
  });

  // Also add an expired/stale captain in GEO directly to confirm availability filters stale members
  const redis = getRedisClient();
  await redis.geoadd(REDIS_KEYS.geoByVehicle('auto'), 77.5946, 12.9716, 'stale-auto-id');

  const avail = await apiRequest(
    '/api/availability/nearby?lat=12.9716&lng=77.5946&radius=5',
    { token: passenger.token }
  );
  assert.equal(avail.status, 200);
  assert.equal(avail.body.available, true);
  assert.deepEqual(avail.body.counts, { bike: 1, auto: 0, car: 1 });
  assert.ok(Array.isArray(avail.body.cells));

  // Verify no captainId, email, plate, or unquantized exact coordinates are leaked
  const serialized = JSON.stringify(avail.body);
  assert.ok(!serialized.includes(bikeCap.captain._id));
  assert.ok(!serialized.includes(carCap.captain._id));
  assert.ok(!serialized.includes('12.9716123'));

  // Heartbeat keeps presence alive
  const hb = await heartbeatPresence({ captainId: bikeCap.captain._id });
  assert.equal(hb.ok, true);
  assert.equal(hb.state, 'ONLINE_AVAILABLE');
});

test('Reconciliation repairs stale Redis GEO/dispatch state and Redis unavailability blocks unsafe ride creation (503)', async () => {
  const passenger = await registerPassenger('rec_p');
  const cap = await registerCaptain('rec_c', {
    vehicleType: 'car',
    location: { lat: 12.9716, lng: 77.5946 },
  });

  // Create inconsistent Redis state: mark captain inactive in Mongo while still in Redis GEO,
  // plus a SEARCHING dispatch hash for a completed ride
  const rideRes = await apiRequest('/api/rides/create', {
    method: 'POST',
    token: passenger.token,
    body: { pickup: 'Koramangala', destination: 'Indiranagar', vehicleType: 'car' },
  });
  await updateTestRideStatus(rideRes.body._id, 'completed');
  const redis = getRedisClient();
  await redis.geoadd(REDIS_KEYS.GEO_ALL, 77.5946, 12.9716, 'ghost-captain-id');

  const rec = await reconcileRedisWithMongo();
  assert.ok(rec.fixes >= 2);
  assert.equal(await redis.zscore(REDIS_KEYS.GEO_ALL, 'ghost-captain-id'), null);
  const dispatchState = await redis.hgetall(REDIS_KEYS.rideDispatch(rideRes.body._id));
  assert.notEqual(dispatchState.status, 'SEARCHING');

  // Verify graceful 503 when Redis is unavailable
  await disconnectRedis();
  try {
    const p2 = await registerPassenger('rec_p2');
    const downRes = await apiRequest('/api/rides/create', {
      method: 'POST',
      token: p2.token,
      body: { pickup: 'Koramangala', destination: 'Indiranagar', vehicleType: 'car' },
    });
    assert.equal(downRes.status, 503);
    assert.equal(downRes.body.code, 'DISPATCH_UNAVAILABLE');

    const availDown = await apiRequest(
      '/api/availability/nearby?lat=12.9716&lng=77.5946&radius=5',
      { token: p2.token }
    );
    assert.equal(availDown.status, 200);
    assert.equal(availDown.body.available, false);
    assert.equal(availDown.body.stale, true);
  } finally {
    await connectRedis();
  }

  // [0,0] null-island coordinates must never register in Redis GEO
  const capZero = await registerCaptain('zero_coord', {
    vehicleType: 'bike',
    location: { lat: 0, lng: 0 },
  });
  const sZero = await connectAuthenticatedSocket(capZero.token, 'captain');
  const zeroErr = waitForSocketEvent(sZero, 'error');
  sZero.emit('update-location-captain', { location: { lat: 0, lng: 0 } });
  const errPayload = await zeroErr;
  assert.equal(errPayload.code, 'INVALID_LOCATION');
  assert.equal(await getRedisClient().zscore(REDIS_KEYS.geoByVehicle('bike'), capZero.captain._id), null);
  sZero.close();
});
