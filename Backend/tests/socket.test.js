import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import {
  apiRequest,
  connectAuthenticatedSocket,
  deleteTestPassengerById,
  registerCaptain,
  registerPassenger,
  resetTestDatabase,
  startTestServer,
  stopTestServer,
  waitForSocketEvent,
} from './testHelper.js';
import { getOnlineCaptainIds } from '../socket.js';

before(async () => {
  await startTestServer();
});

beforeEach(async () => {
  await resetTestDatabase();
});

after(async () => {
  await stopTestServer();
});

test('Socket handshake rejects unauthenticated, invalid, expired, revoked, deleted, and cross-role tokens', async () => {
  // 1. Unauthenticated
  await assert.rejects(() => connectAuthenticatedSocket(null, 'user'), /Unauthorized/);

  // 2. Invalid JWT
  await assert.rejects(() => connectAuthenticatedSocket('bad.jwt.token', 'user'), /Unauthorized/);

  // 3. Expired JWT
  const user = await registerPassenger('sockexp');
  const expired = jwt.sign({ _id: user.user._id, role: 'user' }, process.env.JWT_SECRET, {
    expiresIn: -5,
  });
  await assert.rejects(() => connectAuthenticatedSocket(expired, 'user'), /Unauthorized/);

  // 4. Cross-role claim on handshake (passenger token claiming captain)
  await assert.rejects(() => connectAuthenticatedSocket(user.token, 'captain'), /Unauthorized/);

  // 5. Revoked token
  await apiRequest('/api/users/logout', { token: user.token });
  await assert.rejects(() => connectAuthenticatedSocket(user.token, 'user'), /Unauthorized/);

  // 6. Deleted account
  const user2 = await registerPassenger('sockdel');
  await deleteTestPassengerById(user2.user._id);
  await assert.rejects(() => connectAuthenticatedSocket(user2.token, 'user'), /Unauthorized/);
});

test('Socket blocks identity spoofing in join, unauthorized room subscriptions, and bad GPS coordinates', async () => {
  const p1 = await registerPassenger('spoof1');
  const p2 = await registerPassenger('spoof2');
  const cap = await registerCaptain('spoofcap');

  const s1 = await connectAuthenticatedSocket(p1.token, 'user');
  const sCap = await connectAuthenticatedSocket(cap.token, 'captain');

  // Spoof another passenger ID in join
  const errPromise1 = waitForSocketEvent(s1, 'error');
  s1.emit('join', { userType: 'user', userId: p2.user._id });
  const err1 = await errPromise1;
  assert.equal(err1.code, 'FORBIDDEN_IDENTITY');

  // Passenger attempting Captain identity in join
  const errPromise2 = waitForSocketEvent(s1, 'error');
  s1.emit('join', { userType: 'Captain', userId: p1.user._id });
  const err2 = await errPromise2;
  assert.equal(err2.code, 'FORBIDDEN_IDENTITY');

  // Passenger attempting update-location-captain
  const errPromise3 = waitForSocketEvent(s1, 'error');
  s1.emit('update-location-captain', { location: { lat: 12.97, lng: 77.59 } });
  const err3 = await errPromise3;
  assert.equal(err3.code, 'FORBIDDEN_ROLE');

  // Captain sending invalid coordinates (NaN / out-of-bounds lat 95)
  const errPromise4 = waitForSocketEvent(sCap, 'error');
  sCap.emit('update-location-captain', { location: { lat: 95, lng: 77.59 } });
  const err4 = await errPromise4;
  assert.equal(err4.code, 'INVALID_LOCATION');

  // Create ride by p1 and ensure p2 cannot join ride:<id> room
  const rideRes = await apiRequest('/api/rides/create', {
    method: 'POST',
    token: p1.token,
    body: {
      pickup: 'Koramangala, Bengaluru',
      destination: 'Indiranagar, Bengaluru',
      vehicleType: 'car',
    },
  });
  assert.equal(rideRes.status, 201);

  const s2 = await connectAuthenticatedSocket(p2.token, 'user');
  const errPromise5 = waitForSocketEvent(s2, 'error');
  s2.emit('join-ride', { rideId: rideRes.body._id });
  const err5 = await errPromise5;
  assert.equal(err5.code, 'FORBIDDEN_RIDE_ROOM');

  s1.close();
  s2.close();
  sCap.close();
});

test('Multi-tab Captain connections keep online status until last tab disconnects, and reconnect restores identity', async () => {
  const cap = await registerCaptain('multitab');

  const tab1 = await connectAuthenticatedSocket(cap.token, 'captain');
  const tab2 = await connectAuthenticatedSocket(cap.token, 'captain');

  assert.ok(getOnlineCaptainIds().includes(cap.captain._id));

  const waitUntil = async (fn, timeoutMs = 2000) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (fn()) return;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error('Timed out waiting for condition');
  };

  tab1.close();
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(getOnlineCaptainIds().includes(cap.captain._id));

  tab2.close();
  await waitUntil(() => !getOnlineCaptainIds().includes(cap.captain._id));
  assert.ok(!getOnlineCaptainIds().includes(cap.captain._id));

  // Reconnect restores authenticated socket
  const tab3 = await connectAuthenticatedSocket(cap.token, 'captain');
  const joinPromise = waitForSocketEvent(tab3, 'join-success');
  tab3.emit('join', { userType: 'Captain', userId: cap.captain._id });
  const joinOk = await joinPromise;
  assert.equal(joinOk.role, 'captain');
  assert.ok(getOnlineCaptainIds().includes(cap.captain._id));

  tab3.close();
});
