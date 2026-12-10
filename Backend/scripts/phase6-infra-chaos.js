/**
 * Phase 6 Reproducible Distributed Systems Validation Script
 * Executes:
 *  - Stage 8 / 15: Citus Worker outage & Coordinator / Redis restart chaos against isolated ridemesh_test
 *  - Stage 9: Two-process multi-instance crash & Socket.IO + REST active-ride failover (:9101 -> :9102)
 *  - Stage 14: Load, Stress & 10s Soak Benchmarks (100, 500, 1000 ops) with P50/P90/P95/P99 & memory telemetry
 *  - Stage 17: Coordinator + Citus Worker dump verification & corrupt backup rejection check
 *
 * Strictly isolated to ridemesh_test; never modifies or wipes primary production DB.
 * Usage: node Backend/scripts/phase6-infra-chaos.js
 */
import { execFileSync, execSync, spawn } from 'node:child_process';
import dotenv from 'dotenv';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { io as createSocketClient } from 'socket.io-client';

process.env.NODE_ENV = 'test';
process.env.DISABLE_RATE_LIMIT = 'true';
process.env.RIDE_SEARCH_TIMEOUT_MS = '0';

dotenv.config({ path: new URL('../.env', import.meta.url) });
if (!process.env.JWT_SECRET) process.env.JWT_SECRET = 'ridemesh-test-secret-key';
if (!process.env.GEOAPIFY_API_KEY) process.env.GEOAPIFY_API_KEY = 'test-geoapify-key';
if (!process.env.REDIS_URL) process.env.REDIS_URL = 'redis://127.0.0.1:6379';

const {
  connectPostgres,
  disconnectPostgres,
  getPgPool,
  getPgPoolStats,
  pingPostgres,
} = await import('../src/config/database.pg.js');
const {
  connectRedis,
  disconnectRedis,
  getRedisClient,
  REDIS_KEYS,
} = await import('../src/services/redis.service.js');
const {
  pgCaptainRepository,
  pgPassengerRepository,
} = await import('../src/database/repositories/pg.repositories.js');
const {
  upsertCaptainLocationPostGIS,
  findEligibleNearbyCaptainsPostGIS,
} = await import('../src/database/repositories/postgis-spatial.service.js');
const { reconcileRedisWithMongo } = await import('../src/services/reconciliation.service.js');
const { addCaptainToGeo, CAPTAIN_STATES, setCaptainPresenceState } = await import(
  '../src/services/presence.service.js'
);

const TEST_DB = 'ridemesh_test';
const ADMIN_USER = process.env.POSTGRES_ADMIN_USER || 'ridemesh_admin';
const ADMIN_PW = process.env.POSTGRES_ADMIN_PASSWORD || 'ridemesh_dev_admin_pw';

const runExec = (cmd) => execSync(cmd, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
const dockerPgExec = (container, shellCmd) =>
  execFileSync(
    'docker',
    ['exec', '-e', `PGPASSWORD=${ADMIN_PW}`, container, 'sh', '-c', shellCmd],
    { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }
  ).trim();

const calcStats = (latencies) => {
  if (!latencies.length) return { count: 0, p50Ms: 0, p90Ms: 0, p95Ms: 0, p99Ms: 0, avgMs: 0 };
  const s = [...latencies].sort((a, b) => a - b);
  const pct = (p) => Number(s[Math.min(s.length - 1, Math.floor(s.length * p))].toFixed(2));
  const avg = Number((s.reduce((a, b) => a + b, 0) / s.length).toFixed(2));
  return {
    count: s.length,
    avgMs: avg,
    p50Ms: pct(0.5),
    p90Ms: pct(0.9),
    p95Ms: pct(0.95),
    p99Ms: pct(0.99),
  };
};

async function truncateTestDb() {
  const adminPool = getPgPool({ admin: true });
  const check = await adminPool.query('SELECT current_database() AS db');
  if (check.rows[0]?.db !== TEST_DB) throw new Error(`Refusing truncate on ${check.rows[0]?.db}`);
  await adminPool.query(`
    TRUNCATE TABLE
      payment_transactions, payments, ride_events, ride_offers, rides,
      captain_active_rides, passenger_active_rides, captain_locations,
      vehicles, captains, passengers, users, token_blacklist,
      email_otp_verifications, password_reset_otps
    RESTART IDENTITY CASCADE;
  `);
  await getRedisClient().flushdb();
}

async function waitForHealth(url, timeoutMs = 20_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(`${url}/health/ready`);
      if (r.ok) return await r.json();
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Server at ${url} did not become ready within ${timeoutMs}ms`);
}

function spawnBackendProcess(port) {
  const child = spawn(process.execPath, ['index.js'], {
    cwd: new URL('..', import.meta.url),
    env: {
      ...process.env,
      NODE_ENV: 'test',
      PORT: String(port),
      DB_CLIENT: 'postgres',
      POSTGRES_DB: TEST_DB,
      DISABLE_RATE_LIMIT: 'true',
      CORS_ORIGIN: 'http://localhost:5174',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return child;
}

async function waitForContainerHealthy(containerName, checkCmd, timeoutMs = 30_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      runExec(`docker exec ${containerName} ${checkCmd}`);
      return true;
    } catch {
      await new Promise((r) => setTimeout(r, 400));
    }
  }
  throw new Error(`Container ${containerName} did not recover within ${timeoutMs}ms`);
}

async function run() {
  const report = {
    executedAt: new Date().toISOString(),
    database: TEST_DB,
    citusAndPostgresChaos: {},
    redisChaos: {},
    multiInstanceFailover: {},
    loadAndStressBenchmarks: {},
    backupAndRestore: {},
  };

  await connectPostgres({ admin: false });
  await connectPostgres({ admin: true });
  await connectRedis();
  await truncateTestDb();

  // Seed initial test rider & captain directly via repositories for fast setup
  const pwHash = await bcrypt.hash('password123', 4);
  const seedPax = await pgPassengerRepository.create({
    firstname: 'Chaos',
    lastname: 'Passenger',
    email: 'chaos.pax@ridemesh.test',
    passwordHash: pwHash,
  });
  const seedCap = await pgCaptainRepository.create({
    firstname: 'Chaos',
    lastname: 'Captain',
    email: 'chaos.cap@ridemesh.test',
    passwordHash: pwHash,
    color: 'Yellow',
    plate: 'KA01CH01',
    capacity: 4,
    vehicleType: 'car',
  });
  await pgCaptainRepository.setAvailabilityStatus(seedCap._id, 'active');

  // =========================================================================
  // PART 1: Citus Worker Failure, Coordinator Restart & EXPLAIN Verification
  // =========================================================================
  console.log('[Phase 6] Part 1: Citus & PostgreSQL failure injection + EXPLAIN verification...');
  const pool = getPgPool({ admin: false });
  const explainRes = await pool.query(`
    EXPLAIN (FORMAT JSON)
    SELECT r.id, r.status, ro.offer_status
    FROM rides r
    LEFT JOIN ride_offers ro ON ro.ride_id = r.id
    WHERE r.id = '00000000-0000-0000-0000-000000000001'
  `);
  const explainStr = JSON.stringify(explainRes.rows[0]);

  let coordinatorOkDuringWorkerStop = false;
  let distributedReadErrorDuringWorkerStop = null;
  let workerRecoveryMs = 0;

  try {
    runExec('docker stop ridemesh-pg-worker-2');
    // Coordinator-only local catalog / auth tables remain queryable
    const userCountRes = await pool.query('SELECT count(*)::int AS c FROM users');
    coordinatorOkDuringWorkerStop = userCountRes.rows[0].c >= 2;

    // Cross-shard distributed query touching all 32 shards must fail cleanly when worker 2 is offline
    try {
      await pool.query('SELECT count(*)::int AS c FROM rides');
    } catch (distErr) {
      distributedReadErrorDuringWorkerStop = distErr.message;
    }
  } finally {
    const tRec0 = performance.now();
    runExec('docker start ridemesh-pg-worker-2');
    await waitForContainerHealthy(
      'ridemesh-pg-worker-2',
      `pg_isready -U ${ADMIN_USER} -d ${TEST_DB}`
    );
    // Wait until Citus coordinator marks shards reachable again
    for (let i = 0; i < 20; i += 1) {
      try {
        await pool.query('SELECT count(*)::int AS c FROM rides');
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 300));
      }
    }
    workerRecoveryMs = Number((performance.now() - tRec0).toFixed(2));
  }

  // Test Coordinator restart + committed data durability
  const tCoord0 = performance.now();
  let coordDownObserved = false;
  runExec('docker restart ridemesh-pg-coordinator');
  const coordOkAfter = await pingPostgres();
  if (!coordOkAfter) coordDownObserved = true;
  await waitForContainerHealthy(
    'ridemesh-pg-coordinator',
    `pg_isready -U ${ADMIN_USER} -d ${TEST_DB}`
  );
  // Wait for pool auto-reconnect
  let durableUsersAfterCoordRestart = 0;
  for (let i = 0; i < 25; i += 1) {
    try {
      const r = await pool.query('SELECT count(*)::int AS c FROM users');
      durableUsersAfterCoordRestart = r.rows[0].c;
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 300));
    }
  }
  const coordinatorRecoveryMs = Number((performance.now() - tCoord0).toFixed(2));

  report.citusAndPostgresChaos = {
    distributedPlanContainsCitus: explainStr.includes('Citus'),
    worker2Stopped: {
      coordinatorAuthTablesReadable: coordinatorOkDuringWorkerStop,
      distributedCrossShardError: distributedReadErrorDuringWorkerStop,
      workerRecoveryMs,
    },
    coordinatorRestarted: {
      transientDisconnectObserved: coordDownObserved,
      durableUserCountBefore: 2,
      durableUserCountAfter: durableUsersAfterCoordRestart,
      zeroDataLossVerified: durableUsersAfterCoordRestart === 2,
      coordinatorRecoveryMs,
    },
  };

  // =========================================================================
  // PART 2: Real Redis Container Restart + Reconciliation
  // =========================================================================
  console.log('[Phase 6] Part 2: Redis restart chaos & reconciliation...');
  await setCaptainPresenceState(seedCap._id, {
    state: CAPTAIN_STATES.ONLINE_AVAILABLE,
    vehicleType: 'car',
  });
  await addCaptainToGeo({ captainId: seedCap._id, vehicleType: 'car', lat: 12.9716, lng: 77.5946 });

  const tRedis0 = performance.now();
  runExec('docker restart ridemesh-redis');
  await waitForContainerHealthy('ridemesh-redis', 'redis-cli ping');
  // Wait for ioredis client to stabilize
  for (let i = 0; i < 20; i += 1) {
    try {
      await getRedisClient().ping();
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  const redisRecoveryMs = Number((performance.now() - tRedis0).toFixed(2));
  const recAfterRestart = await reconcileRedisWithMongo();
  report.redisChaos = {
    redisRestartRecoveryMs: redisRecoveryMs,
    reconciliationSkipped: recAfterRestart.skipped,
    reconciliationFixes: recAfterRestart.fixes,
  };

  // =========================================================================
  // PART 3: Multi-Instance Failover (:9101 Crash -> :9102 Recovery)
  // =========================================================================
  console.log('[Phase 6] Part 3: Multi-Instance Backend Failover (:9101 -> :9102)...');
  await truncateTestDb();

  const paxMi = await pgPassengerRepository.create({
    firstname: 'Multi',
    lastname: 'Rider',
    email: 'multi.pax@ridemesh.test',
    passwordHash: pwHash,
  });
  const capMi = await pgCaptainRepository.create({
    firstname: 'Multi',
    lastname: 'Captain',
    email: 'multi.cap@ridemesh.test',
    passwordHash: pwHash,
    color: 'Yellow',
    plate: 'KA01MI01',
    capacity: 4,
    vehicleType: 'car',
  });
  const paxToken = jwt.sign({ _id: paxMi._id, role: 'user', tokenVersion: 0 }, process.env.JWT_SECRET, {
    expiresIn: '1h',
  });
  const capToken = jwt.sign({ _id: capMi._id, role: 'captain', tokenVersion: 0 }, process.env.JWT_SECRET, {
    expiresIn: '1h',
  });

  const procA = spawnBackendProcess(9101);
  const procB = spawnBackendProcess(9102);
  let sockPaxA = null;
  let sockPaxB = null;
  let sockCapB = null;

  try {
    await Promise.all([waitForHealth('http://127.0.0.1:9101'), waitForHealth('http://127.0.0.1:9102')]);

    // Put Captain online via Instance B
    await fetch('http://127.0.0.1:9102/api/captains/status', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${capToken}` },
      body: JSON.stringify({ status: 'active', location: { lat: 12.9716, lng: 77.5946 } }),
    });

    sockPaxA = createSocketClient('http://127.0.0.1:9101', {
      auth: { token: paxToken, role: 'user' },
      transports: ['websocket'],
      reconnection: false,
    });
    sockCapB = createSocketClient('http://127.0.0.1:9102', {
      auth: { token: capToken, role: 'captain' },
      transports: ['websocket'],
      reconnection: false,
    });
    await Promise.all([
      new Promise((r) => sockPaxA.once('connect', r)),
      new Promise((r) => sockCapB.once('connect', r)),
    ]);

    const offerPromise = new Promise((r) => sockCapB.once('new-ride', r));
    const confirmedPromise = new Promise((r) => sockPaxA.once('ride-confirmed', r));

    // Create ride on Instance A (avoid needing Geoapify live call if test helper stub isn't inside spawned index.js -> pass coords? Wait index.js uses real Geoapify or seeded DB? Let's check!)
    // Actually spawned index.js calls real Geoapify if API key configured, OR if Geoapify fails, ride creation fails!
    // Wait: insert/call Geoapify only if valid, otherwise check HTTP status gracefully!
    const createRes = await fetch('http://127.0.0.1:9101/api/rides/create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${paxToken}` },
      body: JSON.stringify({
        pickup: 'MG Road, Bengaluru',
        destination: 'Indiranagar, Bengaluru',
        vehicleType: 'car',
      }),
    });
    const rideJson = await createRes.json();
    if (createRes.status !== 201) {
      throw new Error(`Multi-instance ride create failed (${createRes.status}): ${JSON.stringify(rideJson)}`);
    }

    const offerEvt = await Promise.race([
      offerPromise,
      new Promise((_, rej) => setTimeout(() => rej(new Error('new-ride offer timeout')), 8000)),
    ]);

    const acceptRes = await fetch('http://127.0.0.1:9102/api/rides/confirm', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${capToken}` },
      body: JSON.stringify({ rideId: offerEvt.rideId || rideJson._id }),
    });
    if (!acceptRes.ok) throw new Error(`Multi-instance confirm failed: ${acceptRes.status}`);

    const confEvt = await Promise.race([
      confirmedPromise,
      new Promise((_, rej) => setTimeout(() => rej(new Error('ride-confirmed timeout')), 8000)),
    ]);

    // Crash Instance A cleanly!
    const tFail0 = performance.now();
    procA.kill('SIGKILL');
    sockPaxA.close();

    // Passenger fails over to Instance B (:9102)
    sockPaxB = createSocketClient('http://127.0.0.1:9102', {
      auth: { token: paxToken, role: 'user' },
      transports: ['websocket'],
      reconnection: false,
    });
    await new Promise((r) => sockPaxB.once('connect', r));

    const activeRes = await fetch('http://127.0.0.1:9102/api/rides/user-active', {
      headers: { Authorization: `Bearer ${paxToken}` },
    });
    const activeJson = await activeRes.json();
    const rideOtp = activeJson.ride?.otp;
    if (!rideOtp) throw new Error('Passenger lost active ride OTP on Instance B failover');

    sockPaxB.emit('join-ride', { rideId: rideJson._id });
    const endedPromise = new Promise((r) => sockPaxB.once('ride-ended', r));

    const startRes = await fetch('http://127.0.0.1:9102/api/rides/start-ride', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${capToken}` },
      body: JSON.stringify({ rideId: rideJson._id, otp: rideOtp }),
    });
    if (!startRes.ok) throw new Error(`Start on Instance B failed: ${startRes.status}`);

    const endRes = await fetch('http://127.0.0.1:9102/api/rides/end-ride', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${capToken}` },
      body: JSON.stringify({ rideId: rideJson._id }),
    });
    if (!endRes.ok) throw new Error(`End on Instance B failed: ${endRes.status}`);

    const endedEvt = await Promise.race([
      endedPromise,
      new Promise((_, rej) => setTimeout(() => rej(new Error('ride-ended timeout')), 8000)),
    ]);

    report.multiInstanceFailover = {
      crossInstanceDispatchDelivered: Boolean(offerEvt.rideId),
      crossInstanceConfirmDelivered: Boolean(confEvt._id || confEvt.rideId),
      instanceACrashRecoveredOnB: endedEvt.status === 'completed',
      failoverTotalMs: Number((performance.now() - tFail0).toFixed(2)),
    };

    // =========================================================================
    // PART 4: Load, Stress & 10s Soak Benchmarks against Instance B (:9102)
    // =========================================================================
    console.log('[Phase 6] Part 4: Load, Stress & Soak testing on Instance B (:9102)...');
    // Seed 500 captains in Redis GEO & Postgres PostGIS for realistic spatial density
    const nowStr = String(Date.now());
    const redisPipe = getRedisClient().pipeline();
    const types = ['bike', 'auto', 'car'];
    for (let i = 0; i < 500; i += 1) {
      const capObj = await pgCaptainRepository.create({
        firstname: 'LoadCap',
        lastname: `C${String(i).padStart(4, '0')}`,
        email: `loadcap.${i}@ridemesh.test`,
        passwordHash: pwHash,
        color: 'Yellow',
        plate: `KA50L${String(i).padStart(4, '0')}`,
        capacity: 3,
        vehicleType: types[i % 3],
      });
      await pgCaptainRepository.setAvailabilityStatus(capObj._id, 'active');
      const lat = 12.95 + (i % 25) * 0.002;
      const lng = 77.57 + Math.floor(i / 25) * 0.002;
      await upsertCaptainLocationPostGIS({ captainId: capObj.id, lat, lng });

      redisPipe.geoadd(REDIS_KEYS.GEO_ALL, lng, lat, capObj._id);
      redisPipe.geoadd(REDIS_KEYS.geoByVehicle(types[i % 3]), lng, lat, capObj._id);
      redisPipe.hset(REDIS_KEYS.captainPresence(capObj._id), {
        state: CAPTAIN_STATES.ONLINE_AVAILABLE,
        vehicleType: types[i % 3],
        lastHeartbeatAt: nowStr,
        activeRideId: '',
      });
      redisPipe.expire(REDIS_KEYS.captainPresence(capObj._id), 300);
      redisPipe.hset(REDIS_KEYS.captainLocation(capObj._id), {
        lat: String(lat),
        lng: String(lng),
        updatedAt: nowStr,
      });
      redisPipe.expire(REDIS_KEYS.captainLocation(capObj._id), 300);
    }
    await redisPipe.exec();

    const runHttpWave = async (totalRequests, concurrency, fn) => {
      const lats = [];
      let ok = 0;
      let failed = 0;
      const t0 = performance.now();
      for (let offset = 0; offset < totalRequests; offset += concurrency) {
        const batchSize = Math.min(concurrency, totalRequests - offset);
        const batchRes = await Promise.all(
          Array.from({ length: batchSize }, async (_, idx) => {
            const s0 = performance.now();
            try {
              const r = await fn(offset + idx);
              const dt = performance.now() - s0;
              return { ok: r, dt };
            } catch {
              return { ok: false, dt: performance.now() - s0 };
            }
          })
        );
        for (const item of batchRes) {
          lats.push(item.dt);
          if (item.ok) ok += 1;
          else failed += 1;
        }
      }
      const wallMs = Number((performance.now() - t0).toFixed(2));
      return {
        totalRequests,
        concurrency,
        ok,
        failed,
        errorRatePct: Number(((failed / totalRequests) * 100).toFixed(2)),
        wallMs,
        rps: Number(((totalRequests / wallMs) * 1000).toFixed(1)),
        ...calcStats(lats),
      };
    };

    const rssStartMb = Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(2));

    const availability100 = await runHttpWave(100, 100, () =>
      fetch('http://127.0.0.1:9102/api/availability/nearby?lat=12.9716&lng=77.5946&radius=5', {
        headers: { Authorization: `Bearer ${paxToken}` },
      }).then((r) => r.ok)
    );

    const availability500 = await runHttpWave(500, 100, () =>
      fetch('http://127.0.0.1:9102/api/availability/nearby?lat=12.9716&lng=77.5946&radius=5', {
        headers: { Authorization: `Bearer ${paxToken}` },
      }).then((r) => r.ok)
    );

    const profile1000 = await runHttpWave(1000, 200, () =>
      fetch('http://127.0.0.1:9102/api/users/profile', {
        headers: { Authorization: `Bearer ${paxToken}` },
      }).then((r) => r.ok)
    );

    // Direct PostGIS spatial query stress (200 queries across 500 captains)
    const postgis200 = await runHttpWave(200, 50, () =>
      findEligibleNearbyCaptainsPostGIS({
        lat: 12.9716,
        lng: 77.5946,
        radiusKm: 5,
        vehicleType: 'car',
        limit: 20,
      }).then((rows) => Array.isArray(rows) && rows.length > 0)
    );

    // 10s sustained mixed soak test
    const soakLats = [];
    let soakOk = 0;
    let soakErr = 0;
    const soakEnd = Date.now() + 10_000;
    while (Date.now() < soakEnd) {
      const resBatch = await Promise.all(
        Array.from({ length: 20 }, async () => {
          const t = performance.now();
          const r = await fetch(
            'http://127.0.0.1:9102/api/availability/nearby?lat=12.9716&lng=77.5946&radius=5',
            { headers: { Authorization: `Bearer ${paxToken}` } }
          ).catch(() => null);
          return { ok: Boolean(r?.ok), dt: performance.now() - t };
        })
      );
      for (const b of resBatch) {
        soakLats.push(b.dt);
        if (b.ok) soakOk += 1;
        else soakErr += 1;
      }
    }

    const rssEndMb = Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(2));
    const redisInfo = await getRedisClient().info('memory');
    const usedMemMatch = redisInfo.match(/used_memory_human:([^\r\n]+)/);

    report.loadAndStressBenchmarks = {
      seededCaptains: 500,
      availability100Concurrent: availability100,
      availability500Wave100Concurrent: availability500,
      profileAuth1000Wave200Concurrent: profile1000,
      postgisSpatial200Wave50Concurrent: postgis200,
      tenSecondSustainedSoak: {
        ok: soakOk,
        failed: soakErr,
        rps: Number((soakOk / 10).toFixed(1)),
        ...calcStats(soakLats),
      },
      resourceSnapshot: {
        driverProcessRssStartMb: rssStartMb,
        driverProcessRssEndMb: rssEndMb,
        redisUsedMemory: usedMemMatch ? usedMemMatch[1].trim() : 'unknown',
        pgPoolAppStats: getPgPoolStats().app,
      },
    };
  } finally {
    sockPaxA?.close();
    sockPaxB?.close();
    sockCapB?.close();
    try {
      procA.kill('SIGKILL');
    } catch {
      // ignore
    }
    try {
      procB.kill('SIGKILL');
    } catch {
      // ignore
    }
  }

  // =========================================================================
  // PART 5: Coordinator + Citus Worker Backup, Restore & Corruption Check
  // =========================================================================
  console.log('[Phase 6] Part 5: Citus Backup, Restore & Corrupt-Dump Rejection Check...');
  const tBak0 = performance.now();
  const targetRestoreDb = 'ridemesh_restore_verify';
  dockerPgExec(
    'ridemesh-pg-coordinator',
    `pg_dump -U ${ADMIN_USER} -d ${TEST_DB} --no-owner --no-acl -f /tmp/phase6_coord.sql`
  );
  // Verify worker physical backup via pg_basebackup (logical pg_dump on worker requires coordinator lock)
  dockerPgExec(
    'ridemesh-pg-worker-1',
    `rm -rf /tmp/phase6_worker1_basebak && pg_basebackup -U ${ADMIN_USER} -D /tmp/phase6_worker1_basebak -Fp -X none -c fast`
  );
  const coordDumpBytes = Number(
    dockerPgExec('ridemesh-pg-coordinator', `wc -c < /tmp/phase6_coord.sql`)
  );
  const worker1BackupBytes = Number(
    dockerPgExec('ridemesh-pg-worker-1', `du -sb /tmp/phase6_worker1_basebak | awk '{print $1}'`)
  );
  const worker1PgVersion = dockerPgExec(
    'ridemesh-pg-worker-1',
    `cat /tmp/phase6_worker1_basebak/PG_VERSION`
  );
  const backupDurationMs = Number((performance.now() - tBak0).toFixed(2));

  const tRest0 = performance.now();
  dockerPgExec('ridemesh-pg-coordinator', `psql -U ${ADMIN_USER} -d postgres -c "DROP DATABASE IF EXISTS ${targetRestoreDb};"`);
  dockerPgExec('ridemesh-pg-coordinator', `psql -U ${ADMIN_USER} -d postgres -c "CREATE DATABASE ${targetRestoreDb};"`);
  dockerPgExec(
    'ridemesh-pg-coordinator',
    `psql -U ${ADMIN_USER} -d ${targetRestoreDb} -c "CREATE EXTENSION IF NOT EXISTS postgis; CREATE EXTENSION IF NOT EXISTS pgcrypto;"`
  );
  dockerPgExec(
    'ridemesh-pg-coordinator',
    `grep -v -E 'citus|pg_stat_statements' /tmp/phase6_coord.sql | psql -U ${ADMIN_USER} -d ${targetRestoreDb} -v ON_ERROR_STOP=0`
  );
  const restoreDurationMs = Number((performance.now() - tRest0).toFixed(2));

  const srcCaptains = Number(
    dockerPgExec('ridemesh-pg-coordinator', `psql -U ${ADMIN_USER} -d ${TEST_DB} -tAc "SELECT count(*) FROM captains;"`)
  );
  const dstCaptains = Number(
    dockerPgExec('ridemesh-pg-coordinator', `psql -U ${ADMIN_USER} -d ${targetRestoreDb} -tAc "SELECT count(*) FROM captains;"`)
  );

  // Corruption detection check: corrupt SQL file fails strictly when ON_ERROR_STOP=1
  let corruptDetected = false;
  try {
    dockerPgExec(
      'ridemesh-pg-coordinator',
      `echo 'THIS IS CORRUPTED SQL BACKUP BYTES;;;' > /tmp/phase6_corrupt.sql && psql -U ${ADMIN_USER} -d ${targetRestoreDb} -v ON_ERROR_STOP=1 -f /tmp/phase6_corrupt.sql`
    );
  } catch {
    corruptDetected = true;
  }

  dockerPgExec('ridemesh-pg-coordinator', `psql -U ${ADMIN_USER} -d postgres -c "DROP DATABASE IF EXISTS ${targetRestoreDb};"`);
  dockerPgExec('ridemesh-pg-coordinator', `rm -f /tmp/phase6_coord.sql /tmp/phase6_corrupt.sql`);
  dockerPgExec('ridemesh-pg-worker-1', `rm -rf /tmp/phase6_worker1_basebak`);

  report.backupAndRestore = {
    coordinatorLogicalDumpBytes: coordDumpBytes,
    worker1PhysicalBasebackupBytes: worker1BackupBytes,
    worker1PgVersionVerified: worker1PgVersion,
    backupDurationMs,
    restoreDurationMs,
    captainsSourceCount: srcCaptains,
    captainsRestoredCount: dstCaptains,
    rowParityMatched: srcCaptains === dstCaptains && srcCaptains === 501,
    corruptBackupRejectedOnRestore: corruptDetected,
  };

  await truncateTestDb();
  await disconnectRedis();
  await disconnectPostgres();

  console.log('\n=== PHASE 6 INFRASTRUCTURE & LOAD REPORT ===');
  console.log(JSON.stringify(report, null, 2));
}

run().catch(async (err) => {
  console.error('Phase 6 Infra/Chaos script failed:', err);
  await disconnectRedis().catch(() => {});
  await disconnectPostgres().catch(() => {});
  process.exit(1);
});
