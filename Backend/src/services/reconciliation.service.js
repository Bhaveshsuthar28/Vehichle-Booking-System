import mongoose from 'mongoose';
import { getPgPool } from '../config/database.pg.js';
import { getStorageClient } from '../database/health/db-health.service.js';
import {
  isMongoId,
  isUuid,
  pgRideRepository,
} from '../database/repositories/pg.repositories.js';
import { CaptainModel } from '../Models/captain.model.js';
import { RideModel } from '../Models/Ride.model.js';
import { logger } from '../utils/logger.js';
import { incrementMetric } from './metrics.service.js';
import {
  CAPTAIN_STATES,
  removeCaptainFromAllGeo,
  setCaptainPresenceState,
} from './presence.service.js';
import { invalidateAllOffersForRide, OFFER_STATUS } from './ride-offer.service.js';
import { getRedisClient, isRedisReady, REDIS_KEYS } from './redis.service.js';

export const reconcileRedisWithMongo = async () => {
  if (!isRedisReady()) {
    return { skipped: true, reason: 'redis_unavailable', fixes: 0 };
  }

  const redis = getRedisClient();
  const usePg = getStorageClient() === 'postgres';
  let fixes = 0;

  // 1. Reconcile GEO online members against authoritative active status, active rides & presence TTL
  const geoMembers = await redis.zrange(REDIS_KEYS.GEO_ALL, 0, -1);
  if (geoMembers.length > 0) {
    const validIds = usePg
      ? geoMembers.filter((id) => isUuid(id) || isMongoId(id))
      : geoMembers.filter((id) => mongoose.Types.ObjectId.isValid(id));
    const invalidIds = geoMembers.filter((id) => !validIds.includes(id));

    for (const badId of invalidIds) {
      await removeCaptainFromAllGeo(badId);
      fixes += 1;
      logger.info('Reconciliation removed invalid ID from GEO', { captainId: badId });
    }

    if (validIds.length > 0) {
      const dbMap = new Map();
      const busySet = new Set();

      if (usePg) {
        const uuids = validIds.filter((id) => isUuid(id));
        const legacy = validIds.filter((id) => isMongoId(id));
        const pool = getPgPool({ admin: false });
        const rowsRes = await pool.query(
          `
          SELECT
            COALESCE(c.legacy_mongo_id, c.id::text) AS public_id,
            c.availability_status AS status,
            v.vehicle_type,
            EXISTS(SELECT 1 FROM captain_active_rides car WHERE car.captain_id = c.id) AS is_busy
          FROM captains c
          LEFT JOIN vehicles v ON v.captain_id = c.id
          WHERE c.id = ANY($1::uuid[]) OR c.legacy_mongo_id = ANY($2::varchar[])
          `,
          [uuids, legacy]
        );
        for (const r of rowsRes.rows) {
          dbMap.set(String(r.public_id), { status: r.status, vehicle: { vehicleType: r.vehicle_type } });
          if (r.is_busy) busySet.add(String(r.public_id));
        }
      } else {
        const [dbCaptains, busyCaptainIds] = await Promise.all([
          CaptainModel.find({ _id: { $in: validIds } })
            .select('_id status vehicle.vehicleType')
            .lean(),
          RideModel.distinct('captain', {
            captain: { $in: validIds },
            status: { $in: ['accepted', 'ongoing'] },
          }),
        ]);
        for (const c of dbCaptains) dbMap.set(c._id.toString(), c);
        for (const b of busyCaptainIds) busySet.add(b.toString());
      }

      for (const captainId of validIds) {
        const dbCap = dbMap.get(captainId);
        const presence = await redis.hgetall(REDIS_KEYS.captainPresence(captainId));
        const missingPresence = !presence || Object.keys(presence).length === 0;

        if (!dbCap || dbCap.status !== 'active' || missingPresence) {
          await removeCaptainFromAllGeo(captainId);
          fixes += 1;
          logger.info('Reconciliation removed stale/inactive captain from GEO', {
            captainId,
            missingPresence,
            dbStatus: dbCap?.status || 'deleted',
          });
        } else if (busySet.has(captainId)) {
          await removeCaptainFromAllGeo(captainId);
          await setCaptainPresenceState(captainId, {
            state: CAPTAIN_STATES.ON_RIDE,
            vehicleType: dbCap.vehicle?.vehicleType,
          });
          fixes += 1;
          logger.info('Reconciliation removed busy captain from GEO', { captainId });
        }
      }
    }
  }

  // 2. Reconcile active Redis dispatch hashes against authoritative rides
  let cursor = '0';
  const dispatchKeys = [];
  do {
    const [nextCursor, keys] = await redis.scan(cursor, 'MATCH', 'ride:*:dispatch', 'COUNT', 100);
    cursor = nextCursor;
    dispatchKeys.push(...keys);
  } while (cursor !== '0');

  for (const key of dispatchKeys) {
    const parts = key.split(':');
    const rideId = parts[1];
    if (!rideId) continue;

    const dispatch = await redis.hgetall(key);
    if (!dispatch || dispatch.status !== 'SEARCHING') continue;

    const ride = usePg
      ? await pgRideRepository.findById(rideId)
      : await RideModel.findById(rideId).select('status').lean();
    if (!ride || ['completed', 'cancelled', 'no_captain_found', 'accepted', 'ongoing'].includes(ride.status)) {
      const reason =
        ride?.status === 'accepted' || ride?.status === 'ongoing'
          ? OFFER_STATUS.LOST_TO_OTHER_CAPTAIN
          : OFFER_STATUS.CANCELLED;
      await invalidateAllOffersForRide({ rideId, reason });
      fixes += 1;
      logger.info('Reconciliation cleaned stale ride dispatch', {
        rideId,
        dbStatus: ride?.status || 'missing',
      });
    }
  }

  if (fixes > 0) {
    await incrementMetric('reconciliation_fixes', fixes);
  }

  return { skipped: false, fixes };
};

let reconciliationInterval = null;

export const startReconciliationScheduler = (intervalMs = 30_000) => {
  if (reconciliationInterval) return;
  reconciliationInterval = setInterval(() => {
    reconcileRedisWithMongo().catch((err) => {
      logger.error('Periodic reconciliation failed', { error: err });
    });
  }, intervalMs);
  reconciliationInterval.unref?.();
};

export const stopReconciliationScheduler = () => {
  if (reconciliationInterval) {
    clearInterval(reconciliationInterval);
    reconciliationInterval = null;
  }
};
