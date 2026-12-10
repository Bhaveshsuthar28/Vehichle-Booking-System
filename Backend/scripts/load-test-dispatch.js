/**
 * Controlled RideMesh Phase 4 Load Test
 * Tests 100, 500, and 1,000 online Captains in Redis GEO against discovery, availability, and concurrent acceptance.
 * Usage: node Backend/scripts/load-test-dispatch.js
 */
import dotenv from 'dotenv';
import dns from 'node:dns';
import mongoose from 'mongoose';
import {
  connectRedis,
  disconnectRedis,
  getRedisClient,
  REDIS_KEYS,
} from '../src/services/redis.service.js';
import { addCaptainToGeo, CAPTAIN_STATES, setCaptainPresenceState } from '../src/services/presence.service.js';
import { discoverEligibleCaptains } from '../src/services/driver-discovery.service.js';
import { getNearbyAvailability } from '../src/services/availability-map.service.js';
import { CaptainModel } from '../src/Models/captain.model.js';
import { RideModel } from '../src/Models/Ride.model.js';
import { userModel } from '../src/Models/user.model.js';
import { allocateRideToCaptain } from '../src/services/ride-allocation.service.js';

process.env.NODE_ENV = 'test';
dotenv.config({ path: new URL('../.env', import.meta.url) });
dns.setServers(['8.8.8.8', '8.8.4.4']);

const TEST_DB_NAME = 'ridemesh_test';

async function seedRedisCaptains(count) {
  const redis = getRedisClient();
  await redis.flushdb();
  const types = ['bike', 'auto', 'car'];
  const now = String(Date.now());
  const pipeline = redis.pipeline();

  for (let i = 0; i < count; i += 1) {
    const id = `65f0000000000000000${String(i).padStart(5, '0')}`;
    const type = types[i % 3];
    const lat = 12.95 + (i % 50) * 0.0012;
    const lng = 77.57 + Math.floor(i / 50) * 0.0015;

    pipeline.geoadd(REDIS_KEYS.GEO_ALL, lng, lat, id);
    pipeline.geoadd(REDIS_KEYS.geoByVehicle(type), lng, lat, id);
    pipeline.hset(REDIS_KEYS.captainPresence(id), {
      state: CAPTAIN_STATES.ONLINE_AVAILABLE,
      vehicleType: type,
      lastHeartbeatAt: now,
      activeRideId: '',
    });
    pipeline.expire(REDIS_KEYS.captainPresence(id), 120);
    pipeline.hset(REDIS_KEYS.captainLocation(id), {
      lat: String(lat),
      lng: String(lng),
      updatedAt: now,
    });
    pipeline.expire(REDIS_KEYS.captainLocation(id), 120);
  }
  await pipeline.exec();
}

async function runScenario(captainCount) {
  await seedRedisCaptains(captainCount);

  // Measure Redis-only GEO discovery latency across 20 queries
  const discoveryTimes = [];
  let totalDiscovered = 0;
  for (let q = 0; q < 20; q += 1) {
    const t0 = performance.now();
    const res = await discoverEligibleCaptains({
      lat: 12.9716,
      lng: 77.5946,
      vehicleType: 'car',
      radiusKm: 5,
      limit: 10,
      verifyInMongo: false,
    });
    discoveryTimes.push(performance.now() - t0);
    totalDiscovered += res.captains.length;
  }

  // Measure Availability API aggregation latency across 20 queries
  const availTimes = [];
  let sampleCounts = null;
  for (let q = 0; q < 20; q += 1) {
    const t0 = performance.now();
    const avail = await getNearbyAvailability({ lat: 12.9716, lng: 77.5946, radiusKm: 5 });
    availTimes.push(performance.now() - t0);
    sampleCounts = avail.counts;
  }

  const avg = (arr) => Number((arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(2));
  const max = (arr) => Number(Math.max(...arr).toFixed(2));

  return {
    captainCount,
    avgGeoDiscoveryMs: avg(discoveryTimes),
    maxGeoDiscoveryMs: max(discoveryTimes),
    avgMatchedPerQuery: Number((totalDiscovered / 20).toFixed(1)),
    avgAvailabilityMs: avg(availTimes),
    maxAvailabilityMs: max(availTimes),
    sampleAvailabilityCounts: sampleCounts,
  };
}

async function runConcurrentAcceptanceBenchmark() {
  await userModel.deleteMany({});
  await CaptainModel.deleteMany({});
  await RideModel.deleteMany({});
  await getRedisClient().flushdb();

  const passenger = await userModel.create({
    fullname: { firstname: 'Load', lastname: 'Rider' },
    email: 'load.rider@ridemesh.test',
    password: 'hashedpassword123',
  });

  const captains = await Promise.all(
    Array.from({ length: 10 }, (_, idx) =>
      CaptainModel.create({
        fullname: { firstname: 'Cap', lastname: `Load${idx}` },
        email: `load.cap${idx}@ridemesh.test`,
        password: 'hashedpassword123',
        status: 'active',
        vehicle: { color: 'Yellow', plate: `LD00${idx}`, capacity: 1, vehicleType: 'bike' },
      })
    )
  );

  for (const cap of captains) {
    await addCaptainToGeo(cap._id, 'bike', 12.9716, 77.5946);
    await setCaptainPresenceState(cap._id, {
      state: CAPTAIN_STATES.ONLINE_AVAILABLE,
      vehicleType: 'bike',
    });
  }

  const ride = await RideModel.create({
    user: passenger._id,
    pickup: 'Koramangala',
    destination: 'Indiranagar',
    vehicleType: 'bike',
    fare: 50,
    otp: '1234',
  });

  const t0 = performance.now();
  const outcomes = await Promise.allSettled(
    captains.map((cap) =>
      allocateRideToCaptain({ rideId: ride._id, captainId: cap._id })
    )
  );
  const totalMs = Number((performance.now() - t0).toFixed(2));
  const successes = outcomes.filter((o) => o.status === 'fulfilled').length;
  const conflicts = outcomes.filter((o) => o.status === 'rejected').length;

  await userModel.deleteMany({});
  await CaptainModel.deleteMany({});
  await RideModel.deleteMany({});

  return {
    simultaneousAcceptors: 10,
    totalWallMs: totalMs,
    successes,
    conflicts,
  };
}

async function runConcurrentPassengerDispatchBenchmark(concurrentRides = 10) {
  await userModel.deleteMany({});
  await CaptainModel.deleteMany({});
  await RideModel.deleteMany({});
  await getRedisClient().flushdb();

  const { dispatchRideWave } = await import('../src/services/dispatch.service.js');
  const { getOperationalMetrics, resetMetricsForTests } = await import(
    '../src/services/metrics.service.js'
  );
  resetMetricsForTests();

  const passengers = await Promise.all(
    Array.from({ length: concurrentRides }, (_, idx) =>
      userModel.create({
        fullname: { firstname: 'Pax', lastname: `Wave${idx}` },
        email: `load.pax${idx}@ridemesh.test`,
        password: 'hashedpassword123',
      })
    )
  );

  const captains = await Promise.all(
    Array.from({ length: 20 }, (_, idx) =>
      CaptainModel.create({
        fullname: { firstname: 'Cap', lastname: `Wave${idx}` },
        email: `load.wcap${idx}@ridemesh.test`,
        password: 'hashedpassword123',
        status: 'active',
        vehicle: { color: 'Yellow', plate: `WV00${idx}`, capacity: 3, vehicleType: 'auto' },
      })
    )
  );

  const redis = getRedisClient();
  const nowStr = String(Date.now());
  for (let i = 0; i < captains.length; i += 1) {
    const cap = captains[i];
    const lat = 12.9716 + i * 0.0002;
    const lng = 77.5946 + i * 0.0002;
    await addCaptainToGeo(cap._id, 'auto', lat, lng);
    await redis.hset(REDIS_KEYS.captainLocation(cap._id), {
      lat: String(lat),
      lng: String(lng),
      updatedAt: nowStr,
    });
    await setCaptainPresenceState(cap._id, {
      state: CAPTAIN_STATES.ONLINE_AVAILABLE,
      vehicleType: 'auto',
    });
  }

  const rides = await Promise.all(
    passengers.map((p) =>
      RideModel.create({
        user: p._id,
        pickup: 'Koramangala',
        destination: 'Indiranagar',
        pickupCoords: { lat: 12.9716, lng: 77.5946 },
        vehicleType: 'auto',
        fare: 90,
        otp: '1234',
      })
    )
  );

  const t0 = performance.now();
  const waveResults = await Promise.all(rides.map((r) => dispatchRideWave(r, 0)));
  const totalDispatchWallMs = Number((performance.now() - t0).toFixed(2));
  const ops = await getOperationalMetrics();

  await userModel.deleteMany({});
  await CaptainModel.deleteMany({});
  await RideModel.deleteMany({});

  return {
    concurrentPassengers: concurrentRides,
    totalDispatchWallMs,
    avgDispatchMs: ops.latencies?.dispatch_ms?.avgMs ?? 0,
    maxDispatchMs: ops.latencies?.dispatch_ms?.maxMs ?? 0,
    totalOffersSent: waveResults.reduce((acc, w) => acc + (w.dispatchedCount || 0), 0),
    offersSentMetric: ops.counters?.offers_sent ?? 0,
    socketDeliveryFailures: ops.counters?.socket_delivery_failures ?? 0,
  };
}

async function main() {
  const parsed = new URL(process.env.MONGO_URI);
  parsed.pathname = `/${TEST_DB_NAME}`;
  await mongoose.connect(parsed.toString());
  await connectRedis();

  const scenarios = [];
  for (const count of [100, 500, 1000]) {
    scenarios.push(await runScenario(count));
  }
  const multiPassengerDispatch = await runConcurrentPassengerDispatchBenchmark(10);
  const concurrency = await runConcurrentAcceptanceBenchmark();

  console.log(JSON.stringify({ scenarios, multiPassengerDispatch, concurrency }, null, 2));
}

main()
  .finally(async () => {
    await disconnectRedis();
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
  });
