import http from 'node:http';
import dns from 'node:dns';
import dotenv from 'dotenv';
import mongoose from 'mongoose';
import { io as createSocketClient } from 'socket.io-client';

process.env.NODE_ENV = 'test';
process.env.DISABLE_RATE_LIMIT = 'true';
process.env.RIDE_SEARCH_TIMEOUT_MS = '0';

dotenv.config({ path: new URL('../.env', import.meta.url) });

if (!process.env.JWT_SECRET) {
  process.env.JWT_SECRET = 'ridemesh-test-secret-key';
}
if (!process.env.GEOAPIFY_API_KEY) {
  process.env.GEOAPIFY_API_KEY = 'test-geoapify-key';
}
if (!process.env.REDIS_URL) {
  process.env.REDIS_URL = 'redis://127.0.0.1:6379';
}

dns.setServers(['8.8.8.8', '8.8.4.4']);

const { app } = await import('../app.js');
const { initializeSocket, closeSocketAdapter, clearSocketStateForTests } = await import('../socket.js');
const { geoapifyClient } = await import('../src/services/maps.service.js');
const { connectRedis, disconnectRedis, getRedisClient, isRedisReady } = await import(
  '../src/services/redis.service.js'
);
const { clearLocationThrottleForTests } = await import(
  '../src/services/captain-location.service.js'
);
const { resetMetricsForTests } = await import('../src/services/metrics.service.js');
const { connectPostgres, disconnectPostgres, getPgPool } = await import('../src/config/database.pg.js');
const { getStorageClient } = await import('../src/database/health/db-health.service.js');
const {
  pgCaptainRepository,
  pgRideRepository,
  pgTokenRepository,
  resolveRideWhere,
  isUuid,
  isMongoId,
} = await import('../src/database/repositories/pg.repositories.js');
const { userModel } = await import('../src/Models/user.model.js');
const { CaptainModel } = await import('../src/Models/captain.model.js');
const { RideModel } = await import('../src/Models/Ride.model.js');
const { blackListToken } = await import('../src/Models/blackListToken.model.js');
const { EmailOtpVerificationModel } = await import(
  '../src/Models/EmailOtpVerification.model.js'
);
const { PasswordResetOtpModel } = await import(
  '../src/Models/PasswordResetOtp.model.js'
);
const { FareQuoteModel } = await import('../src/Models/FareQuote.model.js');
const { VehicleVerificationAuditModel } = await import(
  '../src/Models/VehicleVerificationAudit.model.js'
);
const {
  getLastTestEmailForAddress,
  resetEmailTransportForTests,
} = await import('../src/services/emailService.js');

const TEST_DB_NAME = 'ridemesh_test';

const buildTestMongoUri = (rawUri) => {
  if (!rawUri) {
    throw new Error('MONGO_URI must be configured in Backend/.env to run integration tests');
  }
  const parsed = new URL(rawUri);
  parsed.pathname = `/${TEST_DB_NAME}`;
  return parsed.toString();
};

export const installGeoapifyTestStub = () => {
  geoapifyClient.defaults.adapter = async (config) => {
    const url = config.url || '';
    if (url.includes('/geocode/search')) {
      const text = (config.params?.text || '').toLowerCase();
      if (text.includes('unknown_place_xyz')) {
        return { data: { features: [] }, status: 200, statusText: 'OK', headers: {}, config };
      }
      const isDest = text.includes('indiranagar') || text.includes('drop');
      return {
        data: {
          features: [
            {
              geometry: {
                coordinates: isDest ? [77.6408, 12.9784] : [77.5946, 12.9716],
              },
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
    if (url.includes('/routing')) {
      return {
        data: {
          features: [{ properties: { distance: 5200, time: 720 } }],
        },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }
    if (url.includes('/geocode/autocomplete')) {
      return {
        data: {
          features: [
            {
              properties: { formatted: 'MG Road, Bengaluru' },
              geometry: { coordinates: [77.609, 12.975] },
            },
          ],
        },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }
    return { data: {}, status: 404, statusText: 'Not Found', headers: {}, config };
  };
};

let server = null;
let io = null;
let baseUrl = '';

export const startTestServer = async ({ enableRedisAdapter = true } = {}) => {
  installGeoapifyTestStub();
  const usePg = getStorageClient() === 'postgres';

  if (usePg) {
    await connectPostgres({ admin: false });
    const dbCheck = await getPgPool({ admin: false }).query('SELECT current_database() AS db');
    if (dbCheck.rows[0]?.db !== TEST_DB_NAME) {
      throw new Error(`Refusing to run tests against non-test PG DB: ${dbCheck.rows[0]?.db}`);
    }
  } else {
    if (mongoose.connection.readyState === 0) {
      const uri = buildTestMongoUri(process.env.MONGO_URI);
      await mongoose.connect(uri, { serverSelectionTimeoutMS: 10_000 });
    }
    if (mongoose.connection.name !== TEST_DB_NAME) {
      throw new Error(`Refusing to run tests against non-test DB: ${mongoose.connection.name}`);
    }
    await Promise.all([
      userModel.syncIndexes(),
      CaptainModel.syncIndexes(),
      RideModel.syncIndexes(),
      blackListToken.syncIndexes(),
    ]);
  }

  await connectRedis();

  if (!server) {
    server = http.createServer(app);
    io = await initializeSocket(server, { enableRedisAdapter });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
  }

  return { baseUrl, server, io };
};

export const stopTestServer = async () => {
  clearSocketStateForTests();
  clearLocationThrottleForTests();
  resetMetricsForTests();
  if (io) {
    io.disconnectSockets?.(true);
    await new Promise((resolve) => setTimeout(resolve, 80));
    await Promise.race([
      new Promise((resolve) => io.close(resolve)),
      new Promise((resolve) => setTimeout(resolve, 1500)),
    ]);
    io = null;
  }
  await Promise.race([
    closeSocketAdapter(),
    new Promise((resolve) => setTimeout(resolve, 1500)),
  ]);
  if (server) {
    server.closeAllConnections?.();
    await Promise.race([
      new Promise((resolve) => server.close(resolve)),
      new Promise((resolve) => setTimeout(resolve, 1500)),
    ]);
    server = null;
  }
  await disconnectRedis();
  await disconnectPostgres();
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
};

export const resetTestDatabase = async () => {
  clearSocketStateForTests();
  clearLocationThrottleForTests();
  resetMetricsForTests();
  resetEmailTransportForTests();
  if (isRedisReady()) {
    await getRedisClient().flushdb();
  }

  if (getStorageClient() === 'postgres') {
    const dbCheck = await getPgPool({ admin: true }).query('SELECT current_database() AS db');
    if (dbCheck.rows[0]?.db !== TEST_DB_NAME) {
      throw new Error('Safety guard: refusing to wipe non-test PG database');
    }
    await getPgPool({ admin: true }).query(`
      TRUNCATE TABLE
        payment_transactions,
        payments,
        ride_events,
        ride_offers,
        rides,
        captain_active_rides,
        passenger_active_rides,
        captain_locations,
        vehicles,
        captains,
        passengers,
        users,
        token_blacklist,
        email_otp_verifications,
        password_reset_otps,
        vehicle_verification_audit,
        fare_quotes
      RESTART IDENTITY CASCADE;
    `);
    return;
  }

  if (mongoose.connection.name !== TEST_DB_NAME) {
    throw new Error('Safety guard: refusing to wipe non-test database');
  }
  await Promise.all([
    userModel.deleteMany({}),
    CaptainModel.deleteMany({}),
    RideModel.deleteMany({}),
    blackListToken.deleteMany({}),
    EmailOtpVerificationModel.deleteMany({}),
    PasswordResetOtpModel.deleteMany({}),
    FareQuoteModel.deleteMany({}),
    VehicleVerificationAuditModel.deleteMany({}),
  ]);
};

export const findTestRideById = async (rideId, { includeOtp = false } = {}) => {
  if (getStorageClient() === 'postgres') {
    return pgRideRepository.findById(rideId, { includeOtp });
  }
  const q = RideModel.findById(rideId);
  if (includeOtp) q.select('+otp');
  return q.lean();
};

export const updateTestRideStatus = async (rideId, status) => {
  if (getStorageClient() === 'postgres') {
    const pool = getPgPool({ admin: false });
    const idStr = String(rideId);
    const col = isUuid(idStr) ? 'id' : 'legacy_mongo_id';
    await pool.query(`UPDATE rides SET status = $1 WHERE ${col} = $2`, [status, idStr]);
    if (['completed', 'cancelled', 'no_captain_found'].includes(status)) {
      await pool.query(`DELETE FROM passenger_active_rides WHERE ride_id::text = $1`, [idStr]);
      await pool.query(`DELETE FROM captain_active_rides WHERE ride_id::text = $1`, [idStr]);
    }
    return;
  }
  await RideModel.findByIdAndUpdate(rideId, { $set: { status } });
};

export const countTestRidesForPassenger = async (passengerId) => {
  if (getStorageClient() === 'postgres') {
    const pool = getPgPool({ admin: false });
    const idStr = String(passengerId);
    const col = isUuid(idStr) ? 'passenger_id' : 'passenger_id';
    const res = await pool.query(`SELECT count(*)::int AS c FROM rides WHERE ${col} = $1`, [idStr]);
    return res.rows[0]?.c || 0;
  }
  return RideModel.countDocuments({ user: passengerId });
};

export const findTestCaptainById = async (captainId) => {
  if (getStorageClient() === 'postgres') {
    return pgCaptainRepository.findById(captainId);
  }
  return CaptainModel.findById(captainId).lean();
};

export const deleteTestPassengerById = async (passengerId) => {
  if (getStorageClient() === 'postgres') {
    const pool = getPgPool({ admin: true });
    await pool.query(`DELETE FROM users WHERE id = $1`, [String(passengerId)]);
    return;
  }
  await userModel.findByIdAndDelete(passengerId);
};

export const isTestTokenBlacklisted = async (token) => {
  if (getStorageClient() === 'postgres') {
    return pgTokenRepository.isTokenBlacklisted(token);
  }
  const doc = await blackListToken.findOne({ token }).lean();
  return Boolean(doc);
};

export const apiRequest = async (path, { method = 'GET', token = null, body = null, headers = {} } = {}) => {
  const finalHeaders = {
    ...(body ? { 'Content-Type': 'application/json' } : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...headers,
  };
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: finalHeaders,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }
  return { status: response.status, headers: response.headers, body: json };
};

export const registerPassenger = async (suffix = Date.now()) => {
  const email = `passenger.${suffix}@ridemesh.test`;
  const initRes = await apiRequest('/api/auth/register/passenger', {
    method: 'POST',
    body: {
      fullname: { firstname: 'Aarav', lastname: 'Sharma' },
      email,
      password: 'password123',
      confirmPassword: 'password123',
    },
  });
  if (initRes.status !== 202 || !initRes.body?.pendingToken) {
    return initRes.body;
  }
  const sent = getLastTestEmailForAddress(email);
  const verifyRes = await apiRequest('/api/auth/verify-email-otp', {
    method: 'POST',
    body: {
      pendingToken: initRes.body.pendingToken,
      otp: sent?.otp,
    },
  });
  return verifyRes.body;
};

const buildValidTestPlate = (suffix) => {
  const s = String(suffix || '0');
  let hash = 0;
  for (let i = 0; i < s.length; i += 1) {
    hash = (hash * 31 + s.charCodeAt(i)) >>> 0;
  }
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const a = letters[hash % letters.length];
  const b = letters[Math.floor(hash / letters.length) % letters.length];
  const num = String((hash % 8999) + 1001).padStart(4, '0');
  return `KA01${a}${b}${num}`;
};

export const registerCaptain = async (
  suffix = Date.now(),
  { active = true, vehicleType = 'car', location = null } = {}
) => {
  const email = `captain.${suffix}@ridemesh.test`;
  const initRes = await apiRequest('/api/auth/register/captain', {
    method: 'POST',
    body: {
      fullname: { firstname: 'Vikram', lastname: 'Patel' },
      email,
      password: 'password123',
      confirmPassword: 'password123',
      vehicle: {
        color: 'Yellow',
        plate: buildValidTestPlate(suffix),
        capacity: vehicleType === 'bike' ? 1 : vehicleType === 'auto' ? 3 : 4,
        vehicleType,
      },
    },
  });
  if (initRes.status !== 202 || !initRes.body?.pendingToken) {
    return initRes.body;
  }
  const sent = getLastTestEmailForAddress(email);
  const res = await apiRequest('/api/auth/verify-email-otp', {
    method: 'POST',
    body: {
      pendingToken: initRes.body.pendingToken,
      otp: sent?.otp,
    },
  });
  if (active && res.body?.token) {
    await apiRequest('/api/captains/status', {
      method: 'PATCH',
      token: res.body.token,
      body: { status: 'active', ...(location ? { location } : {}) },
    });
  }
  return res.body;
};

export const connectAuthenticatedSocket = (token, role, targetUrl = baseUrl) =>
  new Promise((resolve, reject) => {
    const client = createSocketClient(targetUrl, {
      auth: { token, ...(role ? { role } : {}) },
      reconnection: false,
      transports: ['websocket'],
    });
    const timer = setTimeout(() => {
      client.close();
      reject(new Error('Socket connection timed out'));
    }, 5000);

    client.on('connect', () => {
      clearTimeout(timer);
      resolve(client);
    });
    client.on('connect_error', (err) => {
      clearTimeout(timer);
      client.close();
      reject(err);
    });
  });

export const waitForSocketEvent = (socket, eventName, timeoutMs = 4000) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for socket event "${eventName}"`));
    }, timeoutMs);
    socket.once(eventName, (payload) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });

export {
  userModel,
  CaptainModel,
  RideModel,
  blackListToken,
  connectRedis,
  disconnectRedis,
  getRedisClient,
  isRedisReady,
};
