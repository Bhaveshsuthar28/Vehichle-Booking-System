import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  apiRequest,
  connectAuthenticatedSocket,
  findTestRideById,
  registerCaptain,
  registerPassenger,
  resetTestDatabase,
  startTestServer,
  stopTestServer,
  waitForSocketEvent,
} from './testHelper.js';
import { expirePendingRideIfUnclaimed } from '../src/services/ride.service.js';

before(async () => {
  await startTestServer();
});

beforeEach(async () => {
  await resetTestDatabase();
});

after(async () => {
  await stopTestServer();
});

test('Complete ride lifecycle: fare quote, create (no OTP leak), confirm (OTP to user only), OTP lock/verify, start, complete, history', async () => {
  const passenger = await registerPassenger('life1');
  const captain = await registerCaptain('lifecap1', { active: true });
  const otherCaptain = await registerCaptain('lifecap2', { active: true });

  const sUser = await connectAuthenticatedSocket(passenger.token, 'user');
  const sCap = await connectAuthenticatedSocket(captain.token, 'captain');

  // Update captain GPS and await server persistence ack so $near discovery finds this captain
  const locAck = waitForSocketEvent(sCap, 'location-updated');
  sCap.emit('update-location-captain', { location: { lat: 12.9716, lng: 77.5946 } });
  await locAck;

  // Identical pickup & destination rejected
  const sameRes = await apiRequest(
    '/api/rides/get-fare?pickup=Koramangala&destination=Koramangala',
    { token: passenger.token }
  );
  assert.equal(sameRes.status, 400);

  // Fare quote returns numeric fares
  const fareRes = await apiRequest(
    '/api/rides/get-fare?pickup=Koramangala&destination=Indiranagar',
    { token: passenger.token }
  );
  assert.equal(fareRes.status, 200);
  assert.equal(typeof fareRes.body.car, 'number');

  // Create ride -> OTP must NOT be leaked in response; Captain receives new-ride without OTP
  const newRidePromise = waitForSocketEvent(sCap, 'new-ride');
  const createRes = await apiRequest('/api/rides/create', {
    method: 'POST',
    token: passenger.token,
    headers: { 'Idempotency-Key': 'key-life-1' },
    body: {
      pickup: 'Koramangala, Bengaluru',
      destination: 'Indiranagar, Bengaluru',
      vehicleType: 'car',
    },
  });
  assert.equal(createRes.status, 201);
  assert.equal(createRes.body.otp, undefined);
  assert.equal(typeof createRes.body.fare, 'number');
  assert.equal(createRes.body.dispatchedCount, 1);

  const offeredRide = await newRidePromise;
  assert.equal(offeredRide._id, createRes.body._id);
  assert.equal(offeredRide.otp, undefined);

  // Confirm ride -> Passenger receives ride-confirmed WITH OTP; Captain response does NOT contain OTP
  const confirmedPromise = waitForSocketEvent(sUser, 'ride-confirmed');
  const confirmRes = await apiRequest('/api/rides/confirm', {
    method: 'POST',
    token: captain.token,
    body: { rideId: createRes.body._id },
  });
  assert.equal(confirmRes.status, 200);
  assert.equal(confirmRes.body.status, 'accepted');
  assert.equal(confirmRes.body.otp, undefined);

  const passengerConfirmed = await confirmedPromise;
  assert.ok(/^\d{4}$/.test(passengerConfirmed.otp));

  // Wrong captain cannot start ride (403)
  const wrongCapStart = await apiRequest('/api/rides/start-ride', {
    method: 'POST',
    token: otherCaptain.token,
    body: { rideId: createRes.body._id, otp: passengerConfirmed.otp },
  });
  assert.equal(wrongCapStart.status, 403);

  // Invalid OTP rejected (401), then valid OTP accepted (200) & emits ride-started ONCE
  const badOtp = passengerConfirmed.otp === '0000' ? '9999' : '0000';
  const badStart = await apiRequest('/api/rides/start-ride', {
    method: 'POST',
    token: captain.token,
    body: { rideId: createRes.body._id, otp: badOtp },
  });
  assert.equal(badStart.status, 401);

  let startedEvents = 0;
  sUser.on('ride-started', () => {
    startedEvents += 1;
  });

  const startRes = await apiRequest('/api/rides/start-ride', {
    method: 'POST',
    token: captain.token,
    body: { rideId: createRes.body._id, otp: passengerConfirmed.otp },
  });
  assert.equal(startRes.status, 200);
  assert.equal(startRes.body.status, 'ongoing');

  // Duplicate start fails (409)
  const dupStart = await apiRequest('/api/rides/start-ride', {
    method: 'POST',
    token: captain.token,
    body: { rideId: createRes.body._id, otp: passengerConfirmed.otp },
  });
  assert.equal(dupStart.status, 409);

  // Live location forwarding works from captain -> passenger
  const locPromise = waitForSocketEvent(sUser, 'captain-location');
  sCap.emit('update-location-captain', { location: { lat: 12.975, lng: 77.61 } });
  const forwardedLoc = await locPromise;
  assert.equal(forwardedLoc.rideId, createRes.body._id);

  // End ride emits ride-ended ONCE
  let endedEvents = 0;
  sUser.on('ride-ended', () => {
    endedEvents += 1;
  });

  const endRes = await apiRequest('/api/rides/end-ride', {
    method: 'POST',
    token: captain.token,
    body: { rideId: createRes.body._id },
  });
  assert.equal(endRes.status, 200);
  assert.equal(endRes.body.status, 'completed');

  // Duplicate end fails (409)
  const dupEnd = await apiRequest('/api/rides/end-ride', {
    method: 'POST',
    token: captain.token,
    body: { rideId: createRes.body._id },
  });
  assert.equal(dupEnd.status, 409);

  await new Promise((r) => setTimeout(r, 150));
  assert.equal(startedEvents, 1);
  assert.equal(endedEvents, 1);

  // Paginated history endpoints isolate rides and exclude OTP
  const userHist = await apiRequest('/api/rides/user-history?page=1&limit=10', {
    token: passenger.token,
  });
  assert.equal(userHist.status, 200);
  assert.equal(userHist.body.rides.length, 1);
  assert.equal(userHist.body.rides[0].otp, undefined);

  const capHist = await apiRequest('/api/rides/captain-history?page=1&limit=10', {
    token: captain.token,
  });
  assert.equal(capHist.status, 200);
  assert.equal(capHist.body.rides.length, 1);

  const otherCapHist = await apiRequest('/api/rides/captain-history?page=1&limit=10', {
    token: otherCaptain.token,
  });
  assert.equal(otherCapHist.body.rides.length, 0);

  sUser.close();
  sCap.close();
});

test('OTP attempt lockout triggers 429 after 5 failed attempts', async () => {
  const passenger = await registerPassenger('otplock');
  const captain = await registerCaptain('otplockcap', { active: true, vehicleType: 'auto' });

  const createRes = await apiRequest('/api/rides/create', {
    method: 'POST',
    token: passenger.token,
    body: {
      pickup: 'Koramangala, Bengaluru',
      destination: 'Indiranagar, Bengaluru',
      vehicleType: 'auto',
    },
  });
  await apiRequest('/api/rides/confirm', {
    method: 'POST',
    token: captain.token,
    body: { rideId: createRes.body._id },
  });

  const rideDoc = await findTestRideById(createRes.body._id, { includeOtp: true });
  const wrongOtp = rideDoc.otp === '1111' ? '2222' : '1111';

  for (let i = 0; i < 4; i += 1) {
    const attempt = await apiRequest('/api/rides/start-ride', {
      method: 'POST',
      token: captain.token,
      body: { rideId: createRes.body._id, otp: wrongOtp },
    });
    assert.equal(attempt.status, 401);
  }

  const fifthAttempt = await apiRequest('/api/rides/start-ride', {
    method: 'POST',
    token: captain.token,
    body: { rideId: createRes.body._id, otp: wrongOtp },
  });
  assert.equal(fifthAttempt.status, 429);

  // Even correct OTP is locked now
  const lockedCorrect = await apiRequest('/api/rides/start-ride', {
    method: 'POST',
    token: captain.token,
    body: { rideId: createRes.body._id, otp: rideDoc.otp },
  });
  assert.equal(lockedCorrect.status, 429);
});

test('Captain rejection, passenger cancellation, no-captain timeout, and captain disconnect event', async () => {
  const passenger = await registerPassenger('cancel1');
  const cap1 = await registerCaptain('rejectcap1', { active: true, vehicleType: 'bike' });
  const cap2 = await registerCaptain('rejectcap2', { active: true, vehicleType: 'bike' });

  const sUser = await connectAuthenticatedSocket(passenger.token, 'user');
  const sCap1 = await connectAuthenticatedSocket(cap1.token, 'captain');
  const sCap2 = await connectAuthenticatedSocket(cap2.token, 'captain');

  const ack1 = waitForSocketEvent(sCap1, 'location-updated');
  const ack2 = waitForSocketEvent(sCap2, 'location-updated');
  sCap1.emit('update-location-captain', { location: { lat: 12.9716, lng: 77.5946 } });
  sCap2.emit('update-location-captain', { location: { lat: 12.972, lng: 77.595 } });
  await Promise.all([ack1, ack2]);

  const rideRes = await apiRequest('/api/rides/create', {
    method: 'POST',
    token: passenger.token,
    body: {
      pickup: 'Koramangala, Bengaluru',
      destination: 'Indiranagar, Bengaluru',
      vehicleType: 'bike',
    },
  });
  assert.equal(rideRes.status, 201);

  // cap1 rejects -> cannot later confirm same ride
  const rejectRes = await apiRequest('/api/rides/reject', {
    method: 'POST',
    token: cap1.token,
    body: { rideId: rideRes.body._id },
  });
  assert.equal(rejectRes.status, 200);

  const confirmAfterReject = await apiRequest('/api/rides/confirm', {
    method: 'POST',
    token: cap1.token,
    body: { rideId: rideRes.body._id },
  });
  assert.equal(confirmAfterReject.status, 409);

  // cap2 accepts, then disconnects -> passenger receives captain-disconnected
  await apiRequest('/api/rides/confirm', {
    method: 'POST',
    token: cap2.token,
    body: { rideId: rideRes.body._id },
  });
  const disconnectPromise = waitForSocketEvent(sUser, 'captain-disconnected');
  sCap2.close();
  const disconnectNotice = await disconnectPromise;
  assert.equal(disconnectNotice.rideId, rideRes.body._id);

  // Passenger cancels accepted ride -> status becomes cancelled; repeat cancel fails (409)
  const cancelRes = await apiRequest('/api/rides/cancel', {
    method: 'POST',
    token: passenger.token,
    body: { rideId: rideRes.body._id, reason: 'Changed plans' },
  });
  assert.equal(cancelRes.status, 200);
  assert.equal(cancelRes.body.status, 'cancelled');

  const repeatCancel = await apiRequest('/api/rides/cancel', {
    method: 'POST',
    token: passenger.token,
    body: { rideId: rideRes.body._id },
  });
  assert.equal(repeatCancel.status, 409);

  // New ride with no captain timeout -> transitions to no_captain_found & notifies user
  const ride2 = await apiRequest('/api/rides/create', {
    method: 'POST',
    token: passenger.token,
    body: {
      pickup: 'Koramangala, Bengaluru',
      destination: 'Indiranagar, Bengaluru',
      vehicleType: 'car',
    },
  });
  const noCapPromise = waitForSocketEvent(sUser, 'ride-no-captain');
  const expired = await expirePendingRideIfUnclaimed(ride2.body._id);
  assert.equal(expired.status, 'no_captain_found');
  const noCapEvent = await noCapPromise;
  assert.equal(noCapEvent.rideId, ride2.body._id);

  sUser.close();
  sCap1.close();
});
