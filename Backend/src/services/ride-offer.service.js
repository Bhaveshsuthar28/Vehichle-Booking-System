import { getStorageClient } from '../database/health/db-health.service.js';
import {
  isMongoId,
  isUuid,
  pgCaptainRepository,
} from '../database/repositories/pg.repositories.js';
import { getPgPool } from '../config/database.pg.js';
import { CaptainModel } from '../Models/captain.model.js';
import { RideModel } from '../Models/Ride.model.js';
import { incrementMetric } from './metrics.service.js';
import {
  CAPTAIN_STATES,
  normalizeVehicleType,
  setCaptainPresenceState,
} from './presence.service.js';
import { getRedisClient, isRedisReady, REDIS_KEYS } from './redis.service.js';

export const OFFER_STATUS = {
  PENDING: 'PENDING',
  ACCEPTED: 'ACCEPTED',
  REJECTED: 'REJECTED',
  EXPIRED: 'EXPIRED',
  CANCELLED: 'CANCELLED',
  LOST_TO_OTHER_CAPTAIN: 'LOST_TO_OTHER_CAPTAIN',
};

const DISPATCH_TTL_SEC = 600;

export const getOfferExpiryMs = () =>
  Math.max(2000, Number(process.env.OFFER_EXPIRY_MS || 20_000));

export const createOffersForWave = async ({
  rideId,
  vehicleType,
  captains,
  radiusKm,
  attempt,
}) => {
  if (!isRedisReady() || !captains.length) return { created: [], expiresAt: null };

  const redis = getRedisClient();
  const rId = String(rideId);
  const now = Date.now();
  const expiryMs = getOfferExpiryMs();
  const expiresAt = now + expiryMs;
  const offerKeyTtl = Math.ceil(expiryMs / 1000) + 60;
  const normalizedType = normalizeVehicleType(vehicleType);

  const alreadyOffered = new Set(await redis.smembers(REDIS_KEYS.rideOffers(rId)));
  const alreadyRejected = new Set(await redis.smembers(REDIS_KEYS.rideRejected(rId)));

  const created = [];
  const pipeline = redis.pipeline();

  pipeline
    .hset(REDIS_KEYS.rideDispatch(rId), {
      rideId: rId,
      status: 'SEARCHING',
      vehicleType: normalizedType,
      radiusKm: String(radiusKm),
      attempt: String(attempt),
      updatedAt: String(now),
    })
    .expire(REDIS_KEYS.rideDispatch(rId), DISPATCH_TTL_SEC);

  for (const cap of captains) {
    const cId = String(cap.captainId);
    if (alreadyOffered.has(cId) || alreadyRejected.has(cId)) continue;

    const offerKey = REDIS_KEYS.rideOffer(rId, cId);
    pipeline
      .hset(offerKey, {
        rideId: rId,
        captainId: cId,
        status: OFFER_STATUS.PENDING,
        vehicleType: normalizedType,
        distanceKm: String(cap.distanceKm ?? ''),
        expiresAt: String(expiresAt),
        createdAt: String(now),
      })
      .expire(offerKey, offerKeyTtl)
      .sadd(REDIS_KEYS.rideOffers(rId), cId)
      .expire(REDIS_KEYS.rideOffers(rId), DISPATCH_TTL_SEC)
      .sadd(REDIS_KEYS.captainPendingOffers(cId), rId)
      .expire(REDIS_KEYS.captainPendingOffers(cId), offerKeyTtl);

    created.push({ ...cap, expiresAt });
  }

  if (created.length > 0) {
    await pipeline.exec();
    await Promise.all(
      created.map((cap) =>
        setCaptainPresenceState(cap.captainId, {
          state: CAPTAIN_STATES.OFFER_PENDING,
          vehicleType: normalizedType,
        })
      )
    );
    await incrementMetric('offers_sent', created.length);
  }

  return { created, expiresAt };
};

export const getOfferRecord = async (rideId, captainId) => {
  if (!isRedisReady()) return null;
  const raw = await getRedisClient().hgetall(REDIS_KEYS.rideOffer(rideId, captainId));
  if (!raw || Object.keys(raw).length === 0) return null;
  return {
    ...raw,
    expiresAt: Number(raw.expiresAt || 0),
    createdAt: Number(raw.createdAt || 0),
  };
};

export const markOfferAcceptedAndInvalidateOthers = async ({ rideId, winningCaptainId }) => {
  if (!isRedisReady()) return [];
  const redis = getRedisClient();
  const rId = String(rideId);
  const winner = String(winningCaptainId);
  const now = Date.now();

  const offeredCaptains = await redis.smembers(REDIS_KEYS.rideOffers(rId));
  const losers = offeredCaptains.filter((cId) => cId !== winner);

  const pipeline = redis.pipeline();
  pipeline
    .hset(REDIS_KEYS.rideOffer(rId, winner), {
      status: OFFER_STATUS.ACCEPTED,
      updatedAt: String(now),
    })
    .srem(REDIS_KEYS.captainPendingOffers(winner), rId)
    .hset(REDIS_KEYS.rideDispatch(rId), {
      status: 'ALLOCATED',
      winningCaptainId: winner,
      updatedAt: String(now),
    });

  for (const loserId of losers) {
    pipeline
      .hset(REDIS_KEYS.rideOffer(rId, loserId), {
        status: OFFER_STATUS.LOST_TO_OTHER_CAPTAIN,
        updatedAt: String(now),
      })
      .srem(REDIS_KEYS.captainPendingOffers(loserId), rId);
  }
  await pipeline.exec();

  await restoreCaptainsToAvailableIfIdle(losers);
  return losers;
};

export const invalidateAllOffersForRide = async ({ rideId, reason = OFFER_STATUS.CANCELLED }) => {
  if (!isRedisReady()) return [];
  const redis = getRedisClient();
  const rId = String(rideId);
  const now = Date.now();

  const offeredCaptains = await redis.smembers(REDIS_KEYS.rideOffers(rId));
  const pipeline = redis.pipeline();
  pipeline.hset(REDIS_KEYS.rideDispatch(rId), {
    status: reason,
    updatedAt: String(now),
  });

  for (const cId of offeredCaptains) {
    pipeline
      .hset(REDIS_KEYS.rideOffer(rId, cId), {
        status: reason,
        updatedAt: String(now),
      })
      .srem(REDIS_KEYS.captainPendingOffers(cId), rId);
  }
  await pipeline.exec();

  await restoreCaptainsToAvailableIfIdle(offeredCaptains);
  return offeredCaptains;
};

export const markOfferRejectedByCaptain = async ({ rideId, captainId }) => {
  if (!isRedisReady()) return;
  const redis = getRedisClient();
  const rId = String(rideId);
  const cId = String(captainId);

  await redis
    .pipeline()
    .hset(REDIS_KEYS.rideOffer(rId, cId), {
      status: OFFER_STATUS.REJECTED,
      updatedAt: String(Date.now()),
    })
    .sadd(REDIS_KEYS.rideRejected(rId), cId)
    .expire(REDIS_KEYS.rideRejected(rId), DISPATCH_TTL_SEC)
    .srem(REDIS_KEYS.captainPendingOffers(cId), rId)
    .exec();

  await incrementMetric('offers_rejected', 1);
  await restoreCaptainsToAvailableIfIdle([cId]);
};

export const resetRideOffersForRedistribution = async ({ rideId, excludeCaptainId }) => {
  if (!isRedisReady()) return;
  const redis = getRedisClient();
  const rId = String(rideId);
  const cId = String(excludeCaptainId);

  const prevOffered = await redis.smembers(REDIS_KEYS.rideOffers(rId));
  const pipeline = redis.pipeline();
  for (const prevCid of prevOffered) {
    pipeline.srem(REDIS_KEYS.captainPendingOffers(prevCid), rId);
    if (String(prevCid) !== cId) {
      pipeline.del(REDIS_KEYS.rideOffer(rId, prevCid));
    }
  }
  pipeline
    .del(REDIS_KEYS.rideOffers(rId))
    .sadd(REDIS_KEYS.rideOffers(rId), cId)
    .expire(REDIS_KEYS.rideOffers(rId), DISPATCH_TTL_SEC)
    .hset(REDIS_KEYS.rideOffer(rId, cId), {
      rideId: rId,
      captainId: cId,
      status: OFFER_STATUS.REJECTED,
      updatedAt: String(Date.now()),
    })
    .sadd(REDIS_KEYS.rideRejected(rId), cId)
    .expire(REDIS_KEYS.rideRejected(rId), DISPATCH_TTL_SEC);
  await pipeline.exec();
};

export const expirePendingOffersForWave = async ({ rideId, captainIds }) => {
  if (!isRedisReady() || !captainIds?.length) return [];
  const redis = getRedisClient();
  const rId = String(rideId);
  const now = Date.now();

  const expiredIds = [];
  const pipeline = redis.pipeline();
  for (const cId of captainIds) {
    const offer = await getOfferRecord(rId, cId);
    if (offer && offer.status === OFFER_STATUS.PENDING) {
      expiredIds.push(cId);
      pipeline
        .hset(REDIS_KEYS.rideOffer(rId, cId), {
          status: OFFER_STATUS.EXPIRED,
          updatedAt: String(now),
        })
        .srem(REDIS_KEYS.captainPendingOffers(cId), rId);
    }
  }

  if (expiredIds.length > 0) {
    await pipeline.exec();
    await incrementMetric('offers_expired', expiredIds.length);
    await restoreCaptainsToAvailableIfIdle(expiredIds);
  }
  return expiredIds;
};

const restoreCaptainsToAvailableIfIdle = async (captainIds) => {
  if (!captainIds || captainIds.length === 0) return;

  if (getStorageClient() === 'postgres') {
    const uuids = captainIds.filter((i) => isUuid(String(i)));
    const legacy = captainIds.filter((i) => isMongoId(String(i)));
    if (uuids.length === 0 && legacy.length === 0) return;
    const pool = getPgPool({ admin: false });
    const res = await pool.query(
      `
      SELECT COALESCE(c.legacy_mongo_id, c.id::text) AS id, v.vehicle_type
      FROM captains c
      JOIN vehicles v ON v.captain_id = c.id
      WHERE (c.id = ANY($1::uuid[]) OR c.legacy_mongo_id = ANY($2::varchar[]))
        AND c.availability_status = 'active'
        AND NOT EXISTS (SELECT 1 FROM captain_active_rides car WHERE car.captain_id = c.id)
      `,
      [uuids, legacy]
    );
    for (const row of res.rows) {
      await setCaptainPresenceState(row.id, {
        state: CAPTAIN_STATES.ONLINE_AVAILABLE,
        vehicleType: row.vehicle_type,
      });
    }
    return;
  }

  const [activeCaptains, busyIds] = await Promise.all([
    CaptainModel.find({ _id: { $in: captainIds }, status: 'active' })
      .select('_id vehicle.vehicleType')
      .lean(),
    RideModel.distinct('captain', {
      captain: { $in: captainIds },
      status: { $in: ['accepted', 'ongoing'] },
    }),
  ]);

  const busySet = new Set(busyIds.map((id) => id.toString()));
  for (const cap of activeCaptains) {
    const id = cap._id.toString();
    if (!busySet.has(id)) {
      await setCaptainPresenceState(id, {
        state: CAPTAIN_STATES.ONLINE_AVAILABLE,
        vehicleType: cap.vehicle?.vehicleType,
      });
    }
  }
};
