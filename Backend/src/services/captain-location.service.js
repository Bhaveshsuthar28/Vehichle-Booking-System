import { getStorageClient } from '../database/health/db-health.service.js';
import {
  pgCaptainRepository,
  pgRideRepository,
} from '../database/repositories/pg.repositories.js';
import { CaptainModel } from '../Models/captain.model.js';
import { RideModel } from '../Models/Ride.model.js';
import { logger } from '../utils/logger.js';
import {
  addCaptainToGeo,
  CAPTAIN_STATES,
  getCaptainPresence,
  isValidCoordinatePair,
  normalizeVehicleType,
  removeCaptainFromAllGeo,
  setCaptainPresenceState,
} from './presence.service.js';
import { getRedisClient, isRedisReady, REDIS_KEYS } from './redis.service.js';

const lastRedisWriteMs = new Map();
const lastMongoWriteMs = new Map();
const lastCaptainSeqTs = new Map();

const getLocationTtlSec = () => Math.max(30, Number(process.env.CAPTAIN_LOCATION_TTL_SECONDS || 120));
const getMongoWriteIntervalMs = () =>
  Math.max(1000, Number(process.env.CAPTAIN_MONGO_WRITE_INTERVAL_MS || 15_000));

export const updateCaptainOperationalLocation = async ({
  captainId,
  lat,
  lng,
  accuracy = null,
  heading = null,
  speed = null,
  seq = null,
  ts = null,
}) => {
  if (!captainId || !isValidCoordinatePair(lat, lng)) {
    return { updated: false, reason: 'invalid_coordinates' };
  }

  const id = String(captainId);
  const now = Date.now();
  const numericSeq = seq != null && Number.isFinite(Number(seq)) ? Number(seq) : null;
  const numericTs = ts != null && Number.isFinite(Number(ts)) ? Number(ts) : null;

  const prevOrder = lastCaptainSeqTs.get(id);
  if (prevOrder) {
    if (numericSeq !== null && prevOrder.seq !== null && numericSeq <= prevOrder.seq) {
      return { updated: false, reason: 'stale_sequence' };
    }
    if (numericTs !== null && prevOrder.ts !== null && numericTs < prevOrder.ts) {
      return { updated: false, reason: 'stale_timestamp' };
    }
  }
  lastCaptainSeqTs.set(id, {
    seq: numericSeq ?? (prevOrder?.seq ?? null),
    ts: numericTs ?? now,
  });

  const prevRedis = lastRedisWriteMs.get(id) || 0;
  if (now - prevRedis < 400 && process.env.NODE_ENV !== 'test') {
    return { updated: false, reason: 'throttled' };
  }
  lastRedisWriteMs.set(id, now);

  const usePg = getStorageClient() === 'postgres';
  const captain = usePg
    ? await pgCaptainRepository.findById(id)
    : await CaptainModel.findById(id).select('status vehicle.vehicleType').lean();
  if (!captain) {
    return { updated: false, reason: 'captain_not_found' };
  }

  const vehicleType = normalizeVehicleType(captain.vehicle?.vehicleType);
  let activeRide = null;
  if (usePg) {
    const pgActive = await pgRideRepository.getActiveRideForActor({ actorId: id, role: 'captain' });
    if (pgActive) {
      activeRide = {
        rideId: String(pgActive._id),
        userId: pgActive.user?._id ? String(pgActive.user._id) : String(pgActive.user),
        status: pgActive.status,
        vehicleType: pgActive.vehicleType,
        pickupCoords: pgActive.pickupCoords || null,
        destinationCoords: pgActive.destinationCoords || null,
      };
    }
  } else {
    const mActive = await RideModel.findOne({
      captain: id,
      status: { $in: ['accepted', 'ongoing'] },
    })
      .select('_id user status vehicleType pickupCoords destinationCoords')
      .lean();
    if (mActive) {
      activeRide = {
        rideId: mActive._id.toString(),
        userId: mActive.user?.toString(),
        status: mActive.status,
        vehicleType: mActive.vehicleType,
        pickupCoords: mActive.pickupCoords || null,
        destinationCoords: mActive.destinationCoords || null,
      };
    }
  }

  if (isRedisReady()) {
    const redis = getRedisClient();
    const locKey = REDIS_KEYS.captainLocation(id);
    await redis
      .pipeline()
      .hset(locKey, {
        lat: String(lat),
        lng: String(lng),
        updatedAt: String(now),
        ...(accuracy != null && Number.isFinite(Number(accuracy))
          ? { accuracy: String(accuracy) }
          : {}),
        ...(heading != null && Number.isFinite(Number(heading))
          ? { heading: String(heading) }
          : {}),
        ...(speed != null && Number.isFinite(Number(speed))
          ? { speed: String(speed) }
          : {}),
        seq: String(numericSeq ?? now),
      })
      .expire(locKey, getLocationTtlSec())
      .exec();

    if (activeRide) {
      await removeCaptainFromAllGeo(id);
      await setCaptainPresenceState(id, {
        state: CAPTAIN_STATES.ON_RIDE,
        vehicleType,
        activeRideId: activeRide.rideId,
      });
    } else if (captain.status === 'active' && vehicleType) {
      const existingPresence = await getCaptainPresence(id);
      const targetState =
        existingPresence?.state === CAPTAIN_STATES.OFFER_PENDING
          ? CAPTAIN_STATES.OFFER_PENDING
          : CAPTAIN_STATES.ONLINE_AVAILABLE;

      await addCaptainToGeo(id, vehicleType, lat, lng);
      await setCaptainPresenceState(id, {
        state: targetState,
        vehicleType,
      });
    } else {
      await removeCaptainFromAllGeo(id);
    }
  }

  // Throttle persistent DB writes (PostGIS captain_locations / Mongo) so GPS ticks do not overload primary DB
  const prevDb = lastMongoWriteMs.get(id) || 0;
  if (now - prevDb >= getMongoWriteIntervalMs()) {
    lastMongoWriteMs.set(id, now);
    try {
      if (usePg) {
        await pgCaptainRepository.updateLocation({ id, lat, lng, accuracy });
      } else {
        await CaptainModel.findByIdAndUpdate(id, {
          $set: {
            location: {
              type: 'Point',
              coordinates: [lng, lat],
            },
            locationUpdatedAt: new Date(now),
          },
        });
      }
    } catch (error) {
      logger.warn('Failed to persist captain location snapshot', { captainId: id, error });
    }
  }

  return {
    updated: true,
    activeRide,
  };
};

export const clearLocationThrottleForTests = () => {
  lastRedisWriteMs.clear();
  lastMongoWriteMs.clear();
  lastCaptainSeqTs.clear();
};
