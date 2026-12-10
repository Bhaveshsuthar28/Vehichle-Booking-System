import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  apiRequest,
  connectAuthenticatedSocket,
  getRedisClient,
  registerCaptain,
  registerPassenger,
  resetTestDatabase,
  startTestServer,
  stopTestServer,
  waitForSocketEvent,
} from './testHelper.js';
import { REDIS_KEYS } from '../src/services/redis.service.js';
import {
  assertValidIndianPlateOrThrow,
  validateIndianVehicleRegistration,
} from '../src/services/vehicleValidation.service.js';
import {
  calculateCancellationFeeForRide,
  computeSingleVehicleFarePaise,
  ensureCityPricingProfilesSeeded,
  generateServerFareEstimates,
  resetFareConfigCacheForTests,
} from '../src/services/fareEngine.service.js';
import { geoapifyClient } from '../src/services/maps.service.js';
import { getPgPool } from '../src/config/database.pg.js';
import { getStorageClient } from '../src/database/health/db-health.service.js';

before(async () => {
  await startTestServer();
});

beforeEach(async () => {
  resetFareConfigCacheForTests();
  await resetTestDatabase();
  // Ensure geometry is returned by stubbed /routing alongside distance & time
  const baseAdapter = geoapifyClient.defaults.adapter;
  geoapifyClient.defaults.adapter = async (config) => {
    const url = config.url || '';
    if (url.includes('/geocode/search')) {
      const text = (config.params?.text || '').toLowerCase();
      if (text.includes('vadodara')) {
        const isDest = text.includes('gotri') || text.includes('drop');
        return {
          data: {
            features: [
              {
                geometry: { coordinates: isDest ? [73.139, 22.312] : [73.1812, 22.3072] },
                properties: { formatted: config.params?.text },
              },
            ],
          },
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
        };
      }
      if (text.includes('mumbai')) {
        const isDest = text.includes('andheri') || text.includes('drop');
        return {
          data: {
            features: [
              {
                geometry: { coordinates: isDest ? [72.8697, 19.1136] : [72.8777, 19.076] },
                properties: { formatted: config.params?.text },
              },
            ],
          },
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
        };
      }
      if (text.includes('remote_timbuktu')) {
        return {
          data: {
            features: [
              {
                geometry: { coordinates: [-3.0026, 16.7666] },
                properties: { formatted: 'Remote Outpost' },
              },
            ],
          },
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
        };
      }
    }
    if (url.includes('/routing')) {
      return {
        data: {
          features: [
            {
              properties: { distance: 6400, time: 900 },
              geometry: {
                type: 'MultiLineString',
                coordinates: [
                  [
                    [73.1812, 22.3072],
                    [73.16, 22.309],
                    [73.139, 22.312],
                  ],
                ],
              },
            },
          ],
        },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }
    return baseAdapter(config);
  };
});

after(async () => {
  await stopTestServer();
});

test('1. Indian Vehicle Registration: Standard & BH-Series validation, 3 levels, uniqueness, concurrency & audit', async () => {
  // Valid standard + normalization + BH-Series + vintage formats
  for (const plate of ['GJ01AB1234', 'RJ14CD5678', 'MH12EF1234', 'DL8CAF1234', 'KA019999']) {
    const res = validateIndianVehicleRegistration(plate);
    assert.equal(res.valid, true, `${plate} should be valid`);
    assert.equal(res.registrationFormat, 'STANDARD');
    assert.equal(res.validationLevel, 'STRUCTURAL_VALIDATED');
    assert.equal(res.officialVerificationStatus, 'OFFICIAL_VERIFICATION_PENDING');
    assert.ok(!res.statusMessage.toLowerCase().includes('government verified'));
  }

  const normalized = validateIndianVehicleRegistration(' gj 01 - ab 1234 ');
  assert.equal(normalized.valid, true);
  assert.equal(normalized.normalizedPlate, 'GJ01AB1234');
  assert.equal(normalized.stateCode, 'GJ');
  assert.equal(normalized.stateName, 'Gujarat');

  for (const bhPlate of ['22BH1234AA', '23 BH 4567 AB', '24bh0001zz']) {
    const res = validateIndianVehicleRegistration(bhPlate);
    assert.equal(res.valid, true, `${bhPlate} should be valid BH series`);
    assert.equal(res.registrationFormat, 'BH_SERIES');
    assert.equal(res.stateCode, 'BH');
  }

  // Invalid Indian registrations
  for (const badPlate of [
    'ZZ01AB1234', // Unknown state code
    'GJ00AB1234', // Invalid RTO 00
    'GJ01@1234', // Invalid characters
    '22BH1234IO', // Ban I and O in BH series
    '22BH1234O1',
    '19BH1234AA', // Pre-2021 BH year
    '22BH123AA', // 3 digits instead of 4
    'GJ01AB0000', // Number 0000 invalid
  ]) {
    const res = validateIndianVehicleRegistration(badPlate);
    assert.equal(res.valid, false, `${badPlate} should be invalid`);
  }

  assert.throws(() => assertValidIndianPlateOrThrow('ZZ01AB1234'), /State\/UT/i);

  // Public validation endpoint reports Level 2 & truthful pending Level 3 notice
  const valApi = await apiRequest('/api/vehicles/validate-registration', {
    method: 'POST',
    body: { registrationNumber: 'gj-05 cd 4321' },
  });
  assert.equal(valApi.status, 200);
  assert.equal(valApi.body.valid, true);
  assert.equal(valApi.body.normalizedPlate, 'GJ05CD4321');
  assert.equal(valApi.body.officialVerificationStatus, 'OFFICIAL_VERIFICATION_PENDING');
  assert.equal(valApi.body.duplicateRegistered, false);

  // Register Captain 1 and verify plate uniqueness + audit + correction
  const cap1 = await registerCaptain('ind_cap1', { active: true, vehicleType: 'auto' });
  const initialPlate = cap1.captain.vehicle.normalizedPlate;

  const dupVal = await apiRequest('/api/vehicles/validate-registration', {
    method: 'POST',
    body: { registrationNumber: initialPlate },
  });
  assert.equal(dupVal.status, 200);
  assert.equal(dupVal.body.duplicateRegistered, true);

  // Register Captain 2 attempting to reuse Captain 1's normalized plate (with lowercase + hyphens)
  const cap2Signup = await apiRequest('/api/auth/register/captain', {
    method: 'POST',
    body: {
      fullname: { firstname: 'Rohan', lastname: 'Desai' },
      email: 'cap2.dupplate@ridemesh.test',
      password: 'password123',
      confirmPassword: 'password123',
      vehicle: {
        color: 'White',
        plate: initialPlate.toLowerCase().replace(/^(.{4})(.{2})(.{4})$/, '$1-$2-$3'),
        capacity: 3,
        vehicleType: 'auto',
      },
    },
  });
  assert.equal(cap2Signup.status, 409);

  // Concurrent vehicle correction race between Captain 1 and Captain 2 claiming MH12EF1234
  const cap2 = await registerCaptain('ind_cap2', { active: false, vehicleType: 'car' });
  const targetPlate = 'MH12EF1234';
  const [r1, r2] = await Promise.all([
    apiRequest('/api/vehicles', {
      method: 'POST',
      token: cap1.token,
      body: { registrationNumber: 'mh 12 ef 1234', reason: 'Fix typo' },
    }),
    apiRequest('/api/vehicles', {
      method: 'POST',
      token: cap2.token,
      body: { registrationNumber: 'MH-12-EF-1234', reason: 'Claim same' },
    }),
  ]);
  const statuses = [r1.status, r2.status].sort((a, b) => a - b);
  assert.deepEqual(statuses, [200, 409]);

  // Winning captain has audit history recorded cleanly
  const winnerToken = r1.status === 200 ? cap1.token : cap2.token;
  const verStatus = await apiRequest('/api/vehicles/verification-status', {
    method: 'GET',
    token: winnerToken,
  });
  assert.equal(verStatus.status, 200);
  assert.equal(verStatus.body.vehicle.normalizedPlate, targetPlate);
  assert.ok(Array.isArray(verStatus.body.auditHistory) && verStatus.body.auditHistory.length >= 1);
});

test('2. Vehicle Type & Strict Passenger Capacity Enforcement + Dispatch Matching', async () => {
  const cfg = await apiRequest('/api/fare/configuration');
  assert.equal(cfg.status, 200);
  assert.equal(cfg.body.vehicleCapacities.bike.capacity, 1);
  assert.equal(cfg.body.vehicleCapacities.auto.capacity, 3);
  assert.equal(cfg.body.vehicleCapacities.car.capacity, 4);

  // Manipulated capacity during Bike registration gets locked server-side to 1
  const bikeCap = await registerCaptain('cap_bike_manip', { active: true, vehicleType: 'bike' });
  assert.equal(bikeCap.captain.vehicle.capacity, 1);

  const autoCap = await registerCaptain('cap_auto_ok', {
    active: true,
    vehicleType: 'auto',
    location: { lat: 22.3072, lng: 73.1812 },
  });
  assert.equal(autoCap.captain.vehicle.capacity, 3);

  const carCap = await registerCaptain('cap_car_ok', {
    active: true,
    vehicleType: 'car',
    location: { lat: 22.3072, lng: 73.1812 },
  });
  assert.equal(carCap.captain.vehicle.capacity, 4);

  const pax = await registerPassenger('cap_pax1');

  // Bike rejects 2 passengers
  const bikeOver = await apiRequest('/api/rides/create', {
    method: 'POST',
    token: pax.token,
    body: {
      pickup: 'Alkapuri, Vadodara',
      destination: 'Gotri, Vadodara',
      vehicleType: 'bike',
      passengerCount: 2,
    },
  });
  assert.equal(bikeOver.status, 400);

  // Auto rejects 4 passengers
  const autoOver = await apiRequest('/api/rides/create', {
    method: 'POST',
    token: pax.token,
    body: {
      pickup: 'Alkapuri, Vadodara',
      destination: 'Gotri, Vadodara',
      vehicleType: 'auto',
      passengerCount: 4,
    },
  });
  assert.equal(autoOver.status, 400);

  // Car rejects 5 passengers
  const carOver = await apiRequest('/api/rides/create', {
    method: 'POST',
    token: pax.token,
    body: {
      pickup: 'Alkapuri, Vadodara',
      destination: 'Gotri, Vadodara',
      vehicleType: 'car',
      passengerCount: 5,
    },
  });
  assert.equal(carOver.status, 400);

  // Connect sockets for Bike, Auto, Car captains to prove Auto (3 pax) dispatches strictly to Auto
  const [bikeSock, autoSock, carSock] = await Promise.all([
    connectAuthenticatedSocket(bikeCap.token, 'captain'),
    connectAuthenticatedSocket(autoCap.token, 'captain'),
    connectAuthenticatedSocket(carCap.token, 'captain'),
  ]);
  await Promise.all([
    apiRequest('/api/captains/status', {
      method: 'PATCH',
      token: bikeCap.token,
      body: { status: 'active', location: { lat: 22.3072, lng: 73.1812 } },
    }),
    apiRequest('/api/captains/status', {
      method: 'PATCH',
      token: autoCap.token,
      body: { status: 'active', location: { lat: 22.3072, lng: 73.1812 } },
    }),
    apiRequest('/api/captains/status', {
      method: 'PATCH',
      token: carCap.token,
      body: { status: 'active', location: { lat: 22.3072, lng: 73.1812 } },
    }),
  ]);

  let bikeReceived = false;
  let carReceived = false;
  bikeSock.on('new-ride', () => {
    bikeReceived = true;
  });
  carSock.on('new-ride', () => {
    carReceived = true;
  });

  const autoOfferPromise = waitForSocketEvent(autoSock, 'new-ride', 4000);
  const autoValid = await apiRequest('/api/rides/create', {
    method: 'POST',
    token: pax.token,
    body: {
      pickup: 'Alkapuri, Vadodara',
      destination: 'Gotri, Vadodara',
      vehicleType: 'auto',
      passengerCount: 3,
    },
  });
  assert.equal(autoValid.status, 201);
  assert.equal(autoValid.body.passengerCount, 3);
  const offer = await autoOfferPromise;
  assert.equal(offer.passengerCount, 3);
  await new Promise((r) => setTimeout(r, 250));
  assert.equal(bikeReceived, false);
  assert.equal(carReceived, false);

  bikeSock.close();
  autoSock.close();
  carSock.close();
});

test('3. Configurable Indian Fare Engine: cities, min fare, paise precision, cancellation, unavailable fallback & quote tamper checks', async () => {
  await ensureCityPricingProfilesSeeded();

  const cfgRes = await apiRequest('/api/fare/configuration');
  assert.equal(cfgRes.status, 200);
  const cityCodes = cfgRes.body.cities.map((c) => c.cityCode);
  for (const expected of [
    'VADODARA',
    'AHMEDABAD',
    'MUMBAI',
    'DELHI',
    'BENGALURU',
    'JAIPUR',
    'HYDERABAD',
    'PUNE',
    'DEFAULT',
  ]) {
    assert.ok(cityCodes.includes(expected), `Missing city profile ${expected}`);
  }

  // Unit tests for exact integer paise math, minimum fare & waiting/cancellation rules
  const mumbaiProfile = cfgRes.body.cities.find((c) => c.cityCode === 'MUMBAI');
  const shortTrip = computeSingleVehicleFarePaise({
    profile: mumbaiProfile,
    vehicleType: 'auto',
    distanceKm: 0.2,
    durationMin: 1,
    demandMultiplierBps: 10000,
  });
  assert.equal(shortTrip.minimumApplied, true);
  assert.equal(shortTrip.finalFareInr, Math.round(shortTrip.finalFarePaise / 100));

  const longTrip = computeSingleVehicleFarePaise({
    profile: mumbaiProfile,
    vehicleType: 'car',
    distanceKm: 12.5,
    durationMin: 28,
    waitingMinutes: 5,
    tollPaise: 4500,
    demandMultiplierBps: 25000, // Should clamp to maxDemandMultiplierBps (15000 = 1.5x)
  });
  assert.equal(longTrip.minimumApplied, false);
  assert.equal(longTrip.demandMultiplier, 1.5);
  assert.ok(longTrip.waitingChargePaise > 0);
  assert.equal(longTrip.tollPaise, 4500);
  assert.equal(longTrip.taxPaise > 0, true);

  assert.equal(
    await calculateCancellationFeeForRide({
      ride: { status: 'pending', cityCode: 'MUMBAI', vehicleType: 'auto', arrivedAt: null },
      actorRole: 'user',
    }),
    0
  );
  const feeWithinGrace = await calculateCancellationFeeForRide({
    ride: {
      status: 'accepted',
      cityCode: 'MUMBAI',
      vehicleType: 'auto',
      acceptedAt: new Date().toISOString(),
      arrivedAt: null,
    },
    actorRole: 'user',
  });
  assert.equal(feeWithinGrace, 0);

  const feeAfterAccept = await calculateCancellationFeeForRide({
    ride: {
      status: 'accepted',
      cityCode: 'MUMBAI',
      vehicleType: 'auto',
      acceptedAt: new Date(Date.now() - 200_000).toISOString(),
      arrivedAt: null,
    },
    actorRole: 'user',
  });
  const feeAfterArrival = await calculateCancellationFeeForRide({
    ride: {
      status: 'accepted',
      cityCode: 'MUMBAI',
      vehicleType: 'auto',
      acceptedAt: new Date(Date.now() - 200_000).toISOString(),
      arrivedAt: new Date().toISOString(),
    },
    actorRole: 'user',
  });
  assert.ok(feeAfterAccept > 0);
  assert.ok(feeAfterArrival > feeAfterAccept);

  const pax = await registerPassenger('fare_pax');

  // Compare Vadodara vs Mumbai server quotes
  const vadEst = await apiRequest('/api/fare/estimate', {
    method: 'POST',
    token: pax.token,
    body: { pickup: 'Alkapuri, Vadodara', destination: 'Gotri, Vadodara', passengerCount: 2 },
  });
  assert.equal(vadEst.status, 200);
  assert.equal(vadEst.body.city.cityCode, 'VADODARA');
  assert.equal(vadEst.body.quotes.bike.eligibleForPassengers, false);
  assert.equal(vadEst.body.quotes.auto.eligibleForPassengers, true);
  assert.ok(vadEst.body.quotes.auto.quoteId);

  const mumEst = await apiRequest('/api/fare/estimate', {
    method: 'POST',
    token: pax.token,
    body: { pickup: 'Bandra, Mumbai', destination: 'Andheri, Mumbai', passengerCount: 2 },
  });
  assert.equal(mumEst.status, 200);
  assert.equal(mumEst.body.city.cityCode, 'MUMBAI');
  assert.notEqual(vadEst.body.fares.car, mumEst.body.fares.car);

  // Tampering quote: trying to pass Auto quoteId for Car booking must reject (400/409)
  const tamperedQuote = await apiRequest('/api/rides/create', {
    method: 'POST',
    token: pax.token,
    body: {
      pickup: 'Alkapuri, Vadodara',
      destination: 'Gotri, Vadodara',
      vehicleType: 'car',
      passengerCount: 2,
      fareQuoteId: vadEst.body.quotes.auto.quoteId,
    },
  });
  assert.equal(tamperedQuote.status, 400);

  // Using valid quote binds exact server breakdown
  const booked = await apiRequest('/api/rides/create', {
    method: 'POST',
    token: pax.token,
    body: {
      pickup: 'Alkapuri, Vadodara',
      destination: 'Gotri, Vadodara',
      vehicleType: 'auto',
      passengerCount: 2,
      fareQuoteId: vadEst.body.quotes.auto.quoteId,
    },
  });
  assert.equal(booked.status, 201);
  assert.equal(booked.body.cityCode, 'VADODARA');
  assert.equal(booked.body.fareQuoteId, vadEst.body.quotes.auto.quoteId);
  assert.equal(booked.body.fare, vadEst.body.quotes.auto.finalFareInr);

  // Reusing already-consumed quote fails
  await apiRequest('/api/rides/cancel', {
    method: 'POST',
    token: pax.token,
    body: { rideId: booked.body._id },
  });
  const reusedQuote = await apiRequest('/api/rides/create', {
    method: 'POST',
    token: pax.token,
    body: {
      pickup: 'Alkapuri, Vadodara',
      destination: 'Gotri, Vadodara',
      vehicleType: 'auto',
      passengerCount: 2,
      fareQuoteId: vadEst.body.quotes.auto.quoteId,
    },
  });
  assert.equal(reusedQuote.status, 409);

  // Deactivating DEFAULT for unmapped remote city fails cleanly with PRICING_UNAVAILABLE
  if (getStorageClient() === 'postgres') {
    const adminPool = getPgPool({ admin: true });
    await adminPool.query(`UPDATE city_pricing_profiles SET is_active = FALSE WHERE city_code = 'DEFAULT'`);
    resetFareConfigCacheForTests();
    try {
      await assert.rejects(
        () =>
          generateServerFareEstimates({
            passengerId: pax.user._id,
            pickup: 'Remote_Timbuktu North',
            destination: 'Remote_Timbuktu South',
            passengerCount: 1,
            persistQuotes: false,
          }),
        (err) => err.code === 'PRICING_UNAVAILABLE'
      );
    } finally {
      await adminPool.query(`UPDATE city_pricing_profiles SET is_active = TRUE WHERE city_code = 'DEFAULT'`);
      resetFareConfigCacheForTests();
    }
  }

  // Upstream Geoapify outage surfaces 503 rather than returning hardcoded rates
  const prevAdapter = geoapifyClient.defaults.adapter;
  geoapifyClient.defaults.adapter = async () => {
    throw new Error('Geoapify upstream unreachable');
  };
  try {
    const failed = await apiRequest('/api/fare/estimate', {
      method: 'POST',
      token: pax.token,
      body: { pickup: 'Alkapuri, Vadodara', destination: 'Gotri, Vadodara', passengerCount: 1 },
    });
    assert.equal(failed.status, 502);
  } finally {
    geoapifyClient.defaults.adapter = prevAdapter;
  }
});

test('4. Dual-Phase Live Route, Captain Arrival, Monotonic Location Sequence & BOLA Authorization', async () => {
  const pax = await registerPassenger('route_pax');
  const bystander = await registerPassenger('route_bystander');
  const cap = await registerCaptain('route_cap', {
    active: true,
    vehicleType: 'car',
    location: { lat: 22.301, lng: 73.172 },
  });

  const [paxSock, capSock] = await Promise.all([
    connectAuthenticatedSocket(pax.token, 'user'),
    connectAuthenticatedSocket(cap.token, 'captain'),
  ]);

  const rideRes = await apiRequest('/api/rides/create', {
    method: 'POST',
    token: pax.token,
    body: {
      pickup: 'Alkapuri, Vadodara',
      destination: 'Gotri, Vadodara',
      vehicleType: 'car',
      passengerCount: 2,
    },
  });
  assert.equal(rideRes.status, 201);
  const rideId = rideRes.body._id;

  const confirmRes = await apiRequest('/api/rides/confirm', {
    method: 'POST',
    token: cap.token,
    body: { rideId },
  });
  assert.equal(confirmRes.status, 200);
  const passengerOtp = confirmRes.body.otp || (await apiRequest(`/api/rides/${rideId}`, { token: pax.token })).body.otp;
  assert.ok(passengerOtp);

  // BOLA check: bystander cannot inspect ride or route
  const bolaRide = await apiRequest(`/api/rides/${rideId}`, { token: bystander.token });
  assert.equal(bolaRide.status, 403);
  const bolaRoute = await apiRequest(`/api/rides/${rideId}/route`, { token: bystander.token });
  assert.equal(bolaRoute.status, 403);

  // Accepted phase without explicit originLat/originLng must NOT fall back to (0,0)
  const noOriginRoute = await apiRequest(`/api/rides/${rideId}/route`, { token: cap.token });
  assert.equal(noOriginRoute.status, 200);
  assert.equal(noOriginRoute.body.phase, 'TO_PICKUP');
  assert.ok(Math.abs(noOriginRoute.body.origin.lat) > 10 && Math.abs(noOriginRoute.body.origin.lng) > 10);

  // Accepted phase -> Route is TO_PICKUP
  const pickupRoute = await apiRequest(
    `/api/rides/${rideId}/route?originLat=22.301&originLng=73.172`,
    { token: pax.token }
  );
  assert.equal(pickupRoute.status, 200);
  assert.equal(pickupRoute.body.phase, 'TO_PICKUP');
  assert.ok(pickupRoute.body.geometry?.coordinates?.length > 0);
  assert.ok(Number(pickupRoute.body.distanceKm) > 0);

  // Captain arrival event
  const arrivedEventPromise = waitForSocketEvent(paxSock, 'ride:captain:arrived', 4000);
  const arrivedRes = await apiRequest('/api/rides/arrived', {
    method: 'POST',
    token: cap.token,
    body: { rideId },
  });
  assert.equal(arrivedRes.status, 200);
  assert.ok(arrivedRes.body.arrivedAt);
  const arrivedPayload = await arrivedEventPromise;
  assert.equal(arrivedPayload.rideId, rideId);

  // Monotonic GPS sequencing: seq=10 accepted, seq=5 stale dropped, seq=11 accepted
  const locEvents = [];
  paxSock.on('ride:captain:location', (p) => locEvents.push(p));

  capSock.emit('captain:location:update', {
    rideId,
    location: { lat: 22.305, lng: 73.175 },
    seq: 10,
    ts: Date.now() + 1000,
  });
  await new Promise((r) => setTimeout(r, 150));

  // Stale lower sequence/timestamp should be dropped by monotonic tracker
  capSock.emit('captain:location:update', {
    rideId,
    location: { lat: 22.299, lng: 73.165 },
    seq: 5,
    ts: Date.now() - 5000,
  });
  await new Promise((r) => setTimeout(r, 150));

  capSock.emit('captain:location:update', {
    rideId,
    location: { lat: 22.307, lng: 73.180 },
    seq: 11,
    ts: Date.now() + 2000,
  });
  await new Promise((r) => setTimeout(r, 250));

  assert.equal(locEvents.length, 2);
  assert.equal(locEvents[0].seq, 10);
  assert.equal(locEvents[1].seq, 11);

  // Wrong OTP rejected, valid OTP transitions route phase to TO_DESTINATION
  const badStart = await apiRequest('/api/rides/start-ride', {
    method: 'POST',
    token: cap.token,
    body: { rideId, otp: '0000' },
  });
  assert.equal(badStart.status, 401);

  const startedPromise = waitForSocketEvent(paxSock, 'ride:started', 4000);
  const startRes = await apiRequest('/api/rides/start-ride', {
    method: 'POST',
    token: cap.token,
    body: { rideId, otp: passengerOtp },
  });
  assert.equal(startRes.status, 200);
  assert.equal(startRes.body.status, 'ongoing');
  await startedPromise;

  const destRoute = await apiRequest(`/api/rides/${rideId}/route`, { token: cap.token });
  assert.equal(destRoute.status, 200);
  assert.equal(destRoute.body.phase, 'TO_DESTINATION');
  assert.ok(destRoute.body.geometry?.coordinates?.length > 0);

  // Complete ride -> ends tracking
  const endedPromise = waitForSocketEvent(paxSock, 'ride:completed', 4000);
  const endRes = await apiRequest('/api/rides/end-ride', {
    method: 'POST',
    token: cap.token,
    body: { rideId },
  });
  assert.equal(endRes.status, 200);
  assert.equal(endRes.body.status, 'completed');
  await endedPromise;

  paxSock.close();
  capSock.close();
});

test('5. Multi-Driver Stationary Heartbeat Discovery & Re-dispatch on Captain Release', async () => {
  const pax = await registerPassenger('redispatch_pax');
  const cap1 = await registerCaptain('redispatch_c1', {
    active: true,
    vehicleType: 'bike',
    location: { lat: 22.3072, lng: 73.1812 },
  });
  const cap2 = await registerCaptain('redispatch_c2', {
    active: true,
    vehicleType: 'bike',
    location: { lat: 22.3073, lng: 73.1813 },
  });

  // Simulate stationary Cap 2 whose location updatedAt aged past 60s before sending a heartbeat
  const redis = getRedisClient();
  await redis.hset(REDIS_KEYS.captainLocation(cap2.captain._id), 'updatedAt', String(Date.now() - 120_000));

  const [paxSock, capSock1, capSock2] = await Promise.all([
    connectAuthenticatedSocket(pax.token, 'user'),
    connectAuthenticatedSocket(cap1.token, 'captain'),
    connectAuthenticatedSocket(cap2.token, 'captain'),
  ]);

  // Stationary heartbeat refreshes Cap 2's location freshness & GEO presence
  const hbAck = waitForSocketEvent(capSock2, 'heartbeat-ack', 4000);
  capSock2.emit('captain-heartbeat');
  const hbRes = await hbAck;
  assert.equal(hbRes.ok, true);
  assert.equal(hbRes.state, 'ONLINE_AVAILABLE');

  // Both online Bike drivers receive the ride offer simultaneously
  const c1OfferP = waitForSocketEvent(capSock1, 'new-ride', 4000);
  const c2OfferP = waitForSocketEvent(capSock2, 'new-ride', 4000);
  const created = await apiRequest('/api/rides/create', {
    method: 'POST',
    token: pax.token,
    body: {
      pickup: 'Alkapuri, Vadodara',
      destination: 'Gotri, Vadodara',
      vehicleType: 'bike',
      passengerCount: 1,
    },
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.dispatchedCount, 2);
  await Promise.all([c1OfferP, c2OfferP]);
  const rideId = created.body._id;

  // Cap 1 accepts -> Cap 2 gets ride-offer-closed
  const c2ClosedP = waitForSocketEvent(capSock2, 'ride-offer-closed', 4000);
  const c1Accept = await apiRequest('/api/rides/confirm', {
    method: 'POST',
    token: cap1.token,
    body: { rideId },
  });
  assert.equal(c1Accept.status, 200);
  await c2ClosedP;

  // Cap 1 cancels/releases before OTP -> Passenger returns to pending search AND Cap 2 gets new-ride automatically
  const paxReleasedP = waitForSocketEvent(paxSock, 'ride:captain:released', 4000);
  const c2ReOfferP = waitForSocketEvent(capSock2, 'new-ride', 4000);
  const releaseRes = await apiRequest('/api/rides/captain-release', {
    method: 'POST',
    token: cap1.token,
    body: { rideId, reason: 'Unable to reach pickup' },
  });
  assert.equal(releaseRes.status, 200);
  assert.equal(releaseRes.body.status, 'pending');
  assert.equal(releaseRes.body.dispatchedCount, 1);

  const [paxNotice, c2NewOffer] = await Promise.all([paxReleasedP, c2ReOfferP]);
  assert.equal(paxNotice.status, 'pending');
  assert.equal(c2NewOffer._id, rideId);

  // Releasing Captain 1 cannot re-accept; Captain 2 accepts & completes cleanly
  const c1ReAccept = await apiRequest('/api/rides/confirm', {
    method: 'POST',
    token: cap1.token,
    body: { rideId },
  });
  assert.equal(c1ReAccept.status, 409);

  const c2Accept = await apiRequest('/api/rides/confirm', {
    method: 'POST',
    token: cap2.token,
    body: { rideId },
  });
  assert.equal(c2Accept.status, 200);

  paxSock.close();
  capSock1.close();
  capSock2.close();
});
