import Redis from 'ioredis';
import { logger } from '../utils/logger.js';

export const REDIS_KEYS = {
  GEO_ALL: 'captains:geo:online',
  geoByVehicle: (vehicleType) => `captains:geo:${String(vehicleType || '').toLowerCase()}`,
  captainPresence: (captainId) => `captain:${String(captainId)}:presence`,
  captainLocation: (captainId) => `captain:${String(captainId)}:location`,
  captainPendingOffers: (captainId) => `captain:${String(captainId)}:pending-offers`,
  rideDispatch: (rideId) => `ride:${String(rideId)}:dispatch`,
  rideOffers: (rideId) => `ride:${String(rideId)}:offers`,
  rideRejected: (rideId) => `ride:${String(rideId)}:rejected`,
  rideOffer: (rideId, captainId) => `ride:${String(rideId)}:offer:${String(captainId)}`,
  rideAcceptLock: (rideId) => `ride:${String(rideId)}:accept-lock`,
  metricsDispatch: 'metrics:dispatch',
  metricsLatencies: (metricName) => `metrics:latency:${metricName}`,
};

let primaryClient = null;
let ready = false;

const buildRedisOptions = () => {
  const url = process.env.REDIS_URL || 'redis://127.0.0.1:6379';
  return {
    url,
    options: {
      lazyConnect: true,
      maxRetriesPerRequest: 2,
      enableReadyCheck: true,
      retryStrategy: (times) => {
        if (process.env.NODE_ENV === 'test' && times > 3) {
          return null;
        }
        return Math.min(times * 250, 3000);
      },
    },
  };
};

export const createRedisClient = (label = 'primary') => {
  const { url, options } = buildRedisOptions();
  const client = new Redis(url, options);

  client.on('ready', () => {
    if (label === 'primary') ready = true;
    logger.info('Redis client ready', { label });
  });

  client.on('close', () => {
    if (label === 'primary') ready = false;
  });

  client.on('error', (error) => {
    if (label === 'primary') ready = false;
    logger.warn('Redis client error', { label, message: error?.message });
  });

  return client;
};

export const connectRedis = async () => {
  if (!primaryClient) {
    primaryClient = createRedisClient('primary');
  }
  if (primaryClient.status === 'wait' || primaryClient.status === 'end') {
    await primaryClient.connect();
  }
  if (primaryClient.status === 'ready') {
    ready = true;
  } else {
    const pong = await primaryClient.ping();
    ready = pong === 'PONG';
  }
  return primaryClient;
};

export const getRedisClient = () => primaryClient;

export const isRedisReady = () =>
  Boolean(primaryClient && (ready || primaryClient.status === 'ready'));

export const pingRedis = async () => {
  if (!primaryClient) return false;
  try {
    const res = await primaryClient.ping();
    ready = res === 'PONG';
    return ready;
  } catch {
    ready = false;
    return false;
  }
};

export const disconnectRedis = async () => {
  ready = false;
  if (primaryClient) {
    const client = primaryClient;
    primaryClient = null;
    const quitPromise = Promise.resolve(client.quit()).catch(() => {});
    await Promise.race([
      quitPromise,
      new Promise((resolve) => setTimeout(resolve, 600)),
    ]);
    try {
      client.disconnect();
    } catch {
      // Already disconnected
    }
  }
};
