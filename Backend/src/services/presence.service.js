import { getStorageClient } from '../database/health/db-health.service.js';
import {
  pgCaptainRepository,
  pgRideRepository,
} from '../database/repositories/pg.repositories.js';
import { CaptainModel } from '../Models/captain.model.js';
import { RideModel } from '../Models/Ride.model.js';
import { AppError } from '../utils/AppError.js';
import { logger } from '../utils/logger.js';
import { getRedisClient, isRedisReady, REDIS_KEYS } from './redis.service.js';

export const CAPTAIN_STATES = {
  OFFLINE: 'OFFLINE',
  ONLINE_AVAILABLE: 'ONLINE_AVAILABLE',
  OFFER_PENDING: 'OFFER_PENDING',
  ON_RIDE: 'ON_RIDE',
  TEMPORARILY_UNAVAILABLE: 'TEMPORARILY_UNAVAILABLE',
  DISCONNECTED: 'DISCONNECTED',
};

const VEHICLE_TYPES = ['bike', 'auto', 'car'];

const getPresenceTtlSec = () => Math.max(10, Number(process.env.CAPTAIN_PRESENCE_TTL_SECONDS || 45));
const getLocationTtlSec = () => Math.max(30, Number(process.env.CAPTAIN_LOCATION_TTL_SECONDS || 120));
const getLocationMaxAgeMs = () => Math.max(5000, Number(process.env.CAPTAIN_LOCATION_MAX_AGE_MS || 60_000));

export const isValidCoordinatePair = (lat, lng) =>
  typeof lat === 'number' &&
  typeof lng === 'number' &&
  Number.isFinite(lat) &&
  Number.isFinite(lng) &&
  !(lat === 0 && lng === 0) &&
  lat >= -90 &&
  lat <= 90 &&
  lng >= -180 &&
  lng <= 180;

export const normalizeVehicleType = (vehicleType) => {
  if (!vehicleType || typeof vehicleType !== 'string') return null;
  const lower = vehicleType.trim().toLowerCase();
  return VEHICLE_TYPES.includes(lower) ? lower : null;
};

const loadCaptainRecord = async (captainId) => {
  if (getStorageClient() === 'postgres') {
    return pgCaptainRepository.findById(captainId);
  }
  return CaptainModel.findById(captainId)
    .select('status vehicle location locationUpdatedAt')
    .lean();
};

const findCaptainActiveRideId = async (captainId) => {
  if (getStorageClient() === 'postgres') {
    const rideId = await pgRideRepository.hasActiveRideForCaptain(captainId);
    return rideId ? String(rideId) : null;
  }
  const active = await RideModel.findOne({
    captain: captainId,
    status: { $in: ['accepted', 'ongoing'] },
  })
    .select('_id')
    .lean();
  return active?._id ? active._id.toString() : null;
};

const persistCaptainStatus = async (captainId, status) => {
  if (getStorageClient() === 'postgres') {
    await pgCaptainRepository.setAvailabilityStatus(captainId, status);
    return;
  }
  await CaptainModel.findByIdAndUpdate(captainId, { $set: { status } });
};

export const removeCaptainFromAllGeo = async (captainId) => {
  if (!isRedisReady()) return;
  const redis = getRedisClient();
  const id = String(captainId);
  const pipeline = redis.pipeline();
  pipeline.zrem(REDIS_KEYS.GEO_ALL, id);
  for (const type of VEHICLE_TYPES) {
    pipeline.zrem(REDIS_KEYS.geoByVehicle(type), id);
  }
  await pipeline.exec();
};

export const addCaptainToGeo = async (captainId, vehicleType, lat, lng) => {
  if (!isRedisReady()) return false;
  const normalizedType = normalizeVehicleType(vehicleType);
  if (!normalizedType || !isValidCoordinatePair(lat, lng)) {
    return false;
  }

  const redis = getRedisClient();
  const id = String(captainId);
  const pipeline = redis.pipeline();

  for (const t of VEHICLE_TYPES) {
    if (t !== normalizedType) {
      pipeline.zrem(REDIS_KEYS.geoByVehicle(t), id);
    }
  }
  pipeline.geoadd(REDIS_KEYS.GEO_ALL, lng, lat, id);
  pipeline.geoadd(REDIS_KEYS.geoByVehicle(normalizedType), lng, lat, id);
  await pipeline.exec();
  return true;
};

export const getCaptainPresence = async (captainId) => {
  if (!isRedisReady()) return null;
  const raw = await getRedisClient().hgetall(REDIS_KEYS.captainPresence(captainId));
  if (!raw || Object.keys(raw).length === 0) return null;
  return raw;
};

export const setCaptainPresenceState = async (
  captainId,
  { state, vehicleType = null, activeRideId = '' }
) => {
  if (!isRedisReady()) return;
  const redis = getRedisClient();
  const key = REDIS_KEYS.captainPresence(captainId);
  const ttl = getPresenceTtlSec();

  const fields = {
    state,
    lastHeartbeatAt: String(Date.now()),
    activeRideId: activeRideId ? String(activeRideId) : '',
  };
  if (vehicleType) {
    const normalized = normalizeVehicleType(vehicleType);
    if (normalized) fields.vehicleType = normalized;
  }

  const pipeline = redis.pipeline();
  pipeline.hset(key, fields);
  pipeline.expire(key, ttl);
  await pipeline.exec();
};

export const goOnline = async ({ captainId, location = null }) => {
  const capIdStr = String(captainId);
  const captain = await loadCaptainRecord(capIdStr);

  if (!captain) {
    throw new AppError(401, 'Captain account not found', 'ACCOUNT_NOT_FOUND');
  }

  const vehicleType = normalizeVehicleType(captain.vehicle?.vehicleType);
  if (!vehicleType || !captain.vehicle?.plate) {
    throw new AppError(400, 'Complete vehicle details are required before going online', 'INVALID_VEHICLE');
  }

  const activeRideId = await findCaptainActiveRideId(capIdStr);
  if (activeRideId) {
    await persistCaptainStatus(capIdStr, 'active');
    await removeCaptainFromAllGeo(capIdStr);
    await setCaptainPresenceState(capIdStr, {
      state: CAPTAIN_STATES.ON_RIDE,
      vehicleType,
      activeRideId,
    });
    return {
      status: 'active',
      presenceState: CAPTAIN_STATES.ON_RIDE,
      geoRegistered: false,
      activeRideId,
    };
  }

  let coords = null;
  if (location && isValidCoordinatePair(location.lat, location.lng)) {
    coords = { lat: location.lat, lng: location.lng };
  } else if (isRedisReady()) {
    const cachedLoc = await getRedisClient().hgetall(REDIS_KEYS.captainLocation(capIdStr));
    const lat = Number(cachedLoc?.lat);
    const lng = Number(cachedLoc?.lng);
    const updatedAt = Number(cachedLoc?.updatedAt);
    if (
      isValidCoordinatePair(lat, lng) &&
      Number.isFinite(updatedAt) &&
      Date.now() - updatedAt <= getLocationMaxAgeMs()
    ) {
      coords = { lat, lng };
    }
  }
  if (
    !coords &&
    Array.isArray(captain.location?.coordinates) &&
    captain.locationUpdatedAt &&
    Date.now() - new Date(captain.locationUpdatedAt).getTime() <= getLocationMaxAgeMs()
  ) {
    const [lng, lat] = captain.location.coordinates;
    if (isValidCoordinatePair(lat, lng)) {
      coords = { lat, lng };
    }
  }

  await persistCaptainStatus(capIdStr, 'active');

  if (!coords) {
    await removeCaptainFromAllGeo(capIdStr);
    await setCaptainPresenceState(capIdStr, {
      state: CAPTAIN_STATES.TEMPORARILY_UNAVAILABLE,
      vehicleType,
    });
    return {
      status: 'active',
      presenceState: CAPTAIN_STATES.TEMPORARILY_UNAVAILABLE,
      geoRegistered: false,
    };
  }

  if (isRedisReady()) {
    const redis = getRedisClient();
    const locKey = REDIS_KEYS.captainLocation(capIdStr);
    await redis
      .pipeline()
      .hset(locKey, {
        lat: String(coords.lat),
        lng: String(coords.lng),
        updatedAt: String(Date.now()),
      })
      .expire(locKey, getLocationTtlSec())
      .exec();

    await addCaptainToGeo(capIdStr, vehicleType, coords.lat, coords.lng);
    await setCaptainPresenceState(capIdStr, {
      state: CAPTAIN_STATES.ONLINE_AVAILABLE,
      vehicleType,
    });
  }

  logger.info('Captain went online', {
    captainId: capIdStr,
    vehicleType,
    geoRegistered: true,
  });

  return {
    status: 'active',
    presenceState: CAPTAIN_STATES.ONLINE_AVAILABLE,
    geoRegistered: true,
  };
};

export const invalidateCaptainPendingOffers = async (captainId, reason = 'CANCELLED') => {
  if (!isRedisReady()) return;
  const redis = getRedisClient();
  const pendingKey = REDIS_KEYS.captainPendingOffers(captainId);
  const rideIds = await redis.smembers(pendingKey);
  if (!rideIds.length) return;

  const pipeline = redis.pipeline();
  for (const rideId of rideIds) {
    pipeline.hset(REDIS_KEYS.rideOffer(rideId, captainId), {
      status: reason,
      updatedAt: String(Date.now()),
    });
    pipeline.srem(REDIS_KEYS.rideOffers(rideId), String(captainId));
  }
  pipeline.del(pendingKey);
  await pipeline.exec();
};

export const goOffline = async ({ captainId }) => {
  const capIdStr = String(captainId);
  const activeRideId = await findCaptainActiveRideId(capIdStr);

  await removeCaptainFromAllGeo(capIdStr);
  await invalidateCaptainPendingOffers(capIdStr, 'CANCELLED');
  await persistCaptainStatus(capIdStr, 'inactive');

  if (activeRideId) {
    await setCaptainPresenceState(capIdStr, {
      state: CAPTAIN_STATES.ON_RIDE,
      activeRideId,
    });
    logger.info('Captain toggled offline during active ride (ride preserved)', {
      captainId: capIdStr,
      activeRideId,
    });
    return {
      status: 'inactive',
      presenceState: CAPTAIN_STATES.ON_RIDE,
      activeRidePreserved: true,
    };
  }

  if (isRedisReady()) {
    await getRedisClient().del(REDIS_KEYS.captainPresence(capIdStr));
  }

  logger.info('Captain went offline', { captainId: capIdStr });
  return {
    status: 'inactive',
    presenceState: CAPTAIN_STATES.OFFLINE,
    activeRidePreserved: false,
  };
};

export const heartbeatPresence = async ({ captainId }) => {
  if (!isRedisReady()) return { ok: false, reason: 'redis_unavailable' };
  const capIdStr = String(captainId);
  const captain = await loadCaptainRecord(capIdStr);

  if (!captain || captain.status !== 'active') {
    await removeCaptainFromAllGeo(capIdStr);
    await getRedisClient().del(REDIS_KEYS.captainPresence(capIdStr));
    return { ok: false, state: CAPTAIN_STATES.OFFLINE };
  }

  const vehicleType = normalizeVehicleType(captain.vehicle?.vehicleType);
  const activeRideId = await findCaptainActiveRideId(capIdStr);
  if (activeRideId) {
    await removeCaptainFromAllGeo(capIdStr);
    await setCaptainPresenceState(capIdStr, {
      state: CAPTAIN_STATES.ON_RIDE,
      vehicleType,
      activeRideId,
    });
    return { ok: true, state: CAPTAIN_STATES.ON_RIDE };
  }

  const existing = await getCaptainPresence(capIdStr);
  const nextState =
    existing?.state === CAPTAIN_STATES.OFFER_PENDING
      ? CAPTAIN_STATES.OFFER_PENDING
      : CAPTAIN_STATES.ONLINE_AVAILABLE;

  const locRaw = await getRedisClient().hgetall(REDIS_KEYS.captainLocation(capIdStr));
  let lat = Number(locRaw?.lat);
  let lng = Number(locRaw?.lng);
  let updatedAt = Number(locRaw?.updatedAt);
  const idleMaxAgeMs = Math.max(
    getLocationMaxAgeMs(),
    Number(process.env.CAPTAIN_HEARTBEAT_LOCATION_WINDOW_MS || 900_000)
  );
  let hasLiveLoc =
    isValidCoordinatePair(lat, lng) &&
    Number.isFinite(updatedAt) &&
    Date.now() - updatedAt <= idleMaxAgeMs;

  if (
    !hasLiveLoc &&
    Array.isArray(captain.location?.coordinates) &&
    captain.locationUpdatedAt &&
    Date.now() - new Date(captain.locationUpdatedAt).getTime() <= idleMaxAgeMs
  ) {
    const [dbLng, dbLat] = captain.location.coordinates;
    if (isValidCoordinatePair(dbLat, dbLng)) {
      lat = Number(dbLat);
      lng = Number(dbLng);
      hasLiveLoc = true;
    }
  }

  if (!hasLiveLoc) {
    await removeCaptainFromAllGeo(capIdStr);
    await setCaptainPresenceState(capIdStr, {
      state: CAPTAIN_STATES.TEMPORARILY_UNAVAILABLE,
      vehicleType,
    });
    return { ok: true, state: CAPTAIN_STATES.TEMPORARILY_UNAVAILABLE };
  }

  // Keep stationary connected Captain's location fresh in Redis while live heartbeat arrives
  const locKey = REDIS_KEYS.captainLocation(capIdStr);
  await getRedisClient()
    .pipeline()
    .hset(locKey, {
      lat: String(lat),
      lng: String(lng),
      updatedAt: String(Date.now()),
    })
    .expire(locKey, getLocationTtlSec())
    .exec();

  await addCaptainToGeo(capIdStr, vehicleType, lat, lng);
  await setCaptainPresenceState(capIdStr, {
    state: nextState,
    vehicleType,
  });

  return { ok: true, state: nextState };
};

export const markCaptainBusyOnRide = async ({ captainId, rideId, vehicleType = null }) => {
  await removeCaptainFromAllGeo(captainId);
  await setCaptainPresenceState(captainId, {
    state: CAPTAIN_STATES.ON_RIDE,
    vehicleType,
    activeRideId: rideId,
  });
};

export const releaseCaptainAfterRide = async ({ captainId, isConnected = true }) => {
  const capIdStr = String(captainId);
  const captain = await loadCaptainRecord(capIdStr);
  if (!captain) return;

  const vehicleType = normalizeVehicleType(captain.vehicle?.vehicleType);
  const anotherRideId = await findCaptainActiveRideId(capIdStr);

  if (anotherRideId) {
    await removeCaptainFromAllGeo(capIdStr);
    await setCaptainPresenceState(capIdStr, {
      state: CAPTAIN_STATES.ON_RIDE,
      vehicleType,
      activeRideId: anotherRideId,
    });
    return;
  }

  if (captain.status !== 'active' || !isConnected) {
    await removeCaptainFromAllGeo(capIdStr);
    if (isRedisReady()) {
      await getRedisClient().del(REDIS_KEYS.captainPresence(capIdStr));
    }
    return;
  }

  if (isRedisReady()) {
    const locRaw = await getRedisClient().hgetall(REDIS_KEYS.captainLocation(capIdStr));
    const lat = Number(locRaw?.lat);
    const lng = Number(locRaw?.lng);
    const updatedAt = Number(locRaw?.updatedAt);
    if (
      isValidCoordinatePair(lat, lng) &&
      Number.isFinite(updatedAt) &&
      Date.now() - updatedAt <= getLocationMaxAgeMs()
    ) {
      await addCaptainToGeo(capIdStr, vehicleType, lat, lng);
      await setCaptainPresenceState(capIdStr, {
        state: CAPTAIN_STATES.ONLINE_AVAILABLE,
        vehicleType,
      });
      return;
    }
  }

  await removeCaptainFromAllGeo(capIdStr);
  await setCaptainPresenceState(capIdStr, {
    state: CAPTAIN_STATES.TEMPORARILY_UNAVAILABLE,
    vehicleType,
  });
};
