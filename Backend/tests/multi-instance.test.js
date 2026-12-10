import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Server } from 'socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import {
  apiRequest,
  connectAuthenticatedSocket,
  createRedisClientForMultiTest,
  registerCaptain,
  registerPassenger,
  resetTestDatabase,
  startTestServer,
  stopTestServer,
  waitForSocketEvent,
} from './multiInstanceHelper.js';

// Note: uses a dedicated helper so we run two independent HTTP + Socket.IO server instances
let instanceB = null;

before(async () => {
  await startTestServer();
  instanceB = await createSecondSocketInstance();
});

beforeEach(async () => {
  await resetTestDatabase();
});

after(async () => {
  if (instanceB) {
    await instanceB.close();
    instanceB = null;
  }
  await stopTestServer();
});

async function createSecondSocketInstance() {
  const { createCorsOptions } = await import('../src/config/cors.config.js');
  const { verifyTokenAndLoadAccount } = await import('../src/middlewares/auth.middleware.js');
  const { updateCaptainOperationalLocation } = await import(
    '../src/services/captain-location.service.js'
  );

  const srv = http.createServer();
  const ioB = new Server(srv, { cors: createCorsOptions() });
  const pub = createRedisClientForMultiTest('instB-pub');
  const sub = createRedisClientForMultiTest('instB-sub');
  await Promise.all([pub.connect(), sub.connect()]);
  ioB.adapter(createAdapter(pub, sub));

  ioB.use(async (socket, next) => {
    try {
      const token = socket.handshake.auth?.token;
      const role = socket.handshake.auth?.role;
      const { account, role: resolvedRole } = await verifyTokenAndLoadAccount(token, role);
      socket.data.userId = account._id.toString();
      socket.data.role = resolvedRole;
      next();
    } catch {
      next(new Error('Unauthorized'));
    }
  });

  ioB.on('connection', (socket) => {
    const { userId, role } = socket.data;
    socket.join(`${role}:${userId}`);

    socket.on('update-location-captain', async (data = {}) => {
      if (role !== 'captain') return;
      const { location } = data;
      const res = await updateCaptainOperationalLocation({
        captainId: userId,
        lat: location.lat,
        lng: location.lng,
      });
      socket.emit('location-updated', { role: 'captain', location });
      if (res.activeRide?.userId) {
        ioB.to(`user:${res.activeRide.userId}`).emit('captain-location', {
          rideId: res.activeRide.rideId,
          location,
        });
      }
      return res;
    });
  });

  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${srv.address().port}`;

  return {
    url,
    close: async () => {
      await new Promise((r) => ioB.close(r));
      await pub.quit();
      await sub.quit();
      await new Promise((r) => srv.close(r));
    },
  };
}

test('Multi-instance Socket.IO Redis adapter delivers offers and live GPS across Instance A and Instance B', async () => {
  const passenger = await registerPassenger('multi_p');
  const captain = await registerCaptain('multi_c', { vehicleType: 'car' });

  // Passenger connects to Instance A; Captain connects to Instance B!
  const sPassengerOnA = await connectAuthenticatedSocket(passenger.token, 'user');
  const sCaptainOnB = await connectAuthenticatedSocket(
    captain.token,
    'captain',
    instanceB.url
  );

  // Allow Redis adapter subscriptions to propagate
  await new Promise((r) => setTimeout(r, 150));

  const ack = waitForSocketEvent(sCaptainOnB, 'location-updated');
  sCaptainOnB.emit('update-location-captain', { location: { lat: 12.9716, lng: 77.5946 } });
  await ack;

  // Ride created on Instance A broadcasts `new-ride` across Redis Pub/Sub to Captain on Instance B
  const offerPromise = waitForSocketEvent(sCaptainOnB, 'new-ride');
  const createRes = await apiRequest('/api/rides/create', {
    method: 'POST',
    token: passenger.token,
    body: { pickup: 'Koramangala', destination: 'Indiranagar', vehicleType: 'car' },
  });
  assert.equal(createRes.status, 201);
  const offerOnB = await offerPromise;
  assert.equal(offerOnB._id, createRes.body._id);

  // Confirm on Instance A -> Passenger on Instance A receives confirmation; Captain on Instance B forwards GPS -> Passenger on A receives it
  await apiRequest('/api/rides/confirm', {
    method: 'POST',
    token: captain.token,
    body: { rideId: createRes.body._id },
  });

  const locPromise = waitForSocketEvent(sPassengerOnA, 'captain-location');
  sCaptainOnB.emit('update-location-captain', { location: { lat: 12.9735, lng: 77.601 } });
  const forwarded = await locPromise;
  assert.equal(forwarded.rideId, createRes.body._id);
  assert.equal(forwarded.location.lat, 12.9735);

  sPassengerOnA.close();
  sCaptainOnB.close();
});
