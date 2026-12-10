import { getStorageClient } from '../database/health/db-health.service.js';
import { pgRideRepository } from '../database/repositories/pg.repositories.js';
import { RideModel } from '../Models/Ride.model.js';
import { emitToCaptain, emitToUser } from '../../socket.js';
import { logger } from '../utils/logger.js';
import { discoverEligibleCaptains } from './driver-discovery.service.js';
import { incrementMetric, recordLatency } from './metrics.service.js';
import {
  createOffersForWave,
  expirePendingOffersForWave,
  getOfferExpiryMs,
  invalidateAllOffersForRide,
  OFFER_STATUS,
} from './ride-offer.service.js';
import { getRedisClient, isRedisReady, REDIS_KEYS } from './redis.service.js';

const activeWaveTimers = new Map();

const getRadiusStages = () => {
  const base = Math.max(1, Number(process.env.SEARCH_RADIUS_KM || 5));
  const max = Math.max(base, Number(process.env.MAX_SEARCH_RADIUS_KM || 15));
  const mid = Math.min(max, Math.round(base * 2));
  return Array.from(new Set([base, mid, max])).sort((a, b) => a - b);
};

export const clearDispatchTimers = (rideId) => {
  const key = String(rideId);
  const timer = activeWaveTimers.get(key);
  if (timer) {
    clearTimeout(timer);
    activeWaveTimers.delete(key);
  }
};

export const finalizeNoCaptainFound = async (rideId) => {
  clearDispatchTimers(rideId);
  const usePg = getStorageClient() === 'postgres';

  const expired = usePg
    ? await pgRideRepository.finalizeNoCaptainAtomic(rideId)
    : await RideModel.findOneAndUpdate(
        { _id: rideId, status: 'pending' },
        { $set: { status: 'no_captain_found' } },
        { new: true }
      ).lean();

  await invalidateAllOffersForRide({
    rideId,
    reason: OFFER_STATUS.EXPIRED,
  });

  if (expired) {
    await incrementMetric('no_captain', 1);
    const expiredId = expired._id.toString();
    const userId = expired.user?._id ? String(expired.user._id) : expired.user?.toString();
    logger.info('Ride search finished with no captain found', {
      rideId: expiredId,
      userId,
      vehicleType: expired.vehicleType,
    });
    emitToUser(userId, 'ride-no-captain', {
      rideId: expiredId,
      status: 'no_captain_found',
      vehicleType: expired.vehicleType,
      message: `No ${expired.vehicleType || ''} captains accepted your ride request in time.`.trim(),
    });
  }

  return expired;
};

export const dispatchRideWave = async (rideDoc, stageIndex = 0) => {
  const startMs = performance.now();
  const rId = String(rideDoc._id);
  const stages = getRadiusStages();
  const usePg = getStorageClient() === 'postgres';

  if (stageIndex >= stages.length) {
    await finalizeNoCaptainFound(rId);
    return { dispatchedCount: 0, stageIndex, exhausted: true };
  }

  const latestRide = usePg
    ? await pgRideRepository.findById(rId, { includeOtp: false })
    : await RideModel.findById(rId)
        .populate('user', 'fullname')
        .select('-otp -otpAttempts -otpLockedUntil')
        .lean();

  if (!latestRide || latestRide.status !== 'pending') {
    clearDispatchTimers(rId);
    return { dispatchedCount: 0, stageIndex, stopped: true };
  }

  const radiusKm = stages[stageIndex];
  const alreadyOffered = isRedisReady()
    ? await getRedisClient().smembers(REDIS_KEYS.rideOffers(rId))
    : [];
  const rejected = usePg
    ? await pgRideRepository.getRejectedCaptainPublicIds(rId)
    : (latestRide.rejectedCaptains || []).map((id) => String(id));
  const excludeIds = Array.from(new Set([...alreadyOffered, ...rejected]));

  const discovery = await discoverEligibleCaptains({
    lat: latestRide.pickupCoords?.lat,
    lng: latestRide.pickupCoords?.lng,
    vehicleType: latestRide.vehicleType,
    passengerCount: latestRide.passengerCount || 1,
    radiusKm,
    excludeCaptainIds: excludeIds,
  });

  if (!discovery.available) {
    await incrementMetric('dispatch_errors', 1);
    return { dispatchedCount: 0, stageIndex, unavailable: true };
  }

  const { created, expiresAt } = await createOffersForWave({
    rideId: rId,
    vehicleType: latestRide.vehicleType,
    captains: discovery.captains,
    radiusKm,
    attempt: stageIndex + 1,
  });

  if (usePg && created.length > 0) {
    await pgRideRepository.recordWaveOffers({ rideId: rId, offers: created }).catch((err) => {
      logger.warn('Failed to persist durable ride_offers batch', { rideId: rId, error: err });
    });
  }

  for (const cap of created) {
    const offerPayload = {
      _id: String(latestRide._id),
      pickup: latestRide.pickup,
      destination: latestRide.destination,
      vehicleType: latestRide.vehicleType,
      passengerCount: latestRide.passengerCount || 1,
      fare: latestRide.fare,
      distance: latestRide.distance,
      durations: latestRide.durations,
      status: latestRide.status,
      user: latestRide.user ? { fullname: latestRide.user.fullname } : undefined,
      distanceToPickupKm: cap.distanceKm,
      offerExpiresAt: expiresAt,
      searchRadiusKm: radiusKm,
    };

    const sent = emitToCaptain(cap.captainId, 'new-ride', offerPayload);
    if (!sent) {
      await incrementMetric('socket_delivery_failures', 1);
    }
  }

  await recordLatency('dispatch_ms', performance.now() - startMs);

  const waveCaptainIds = created.map((c) => c.captainId);
  const waveDelayMs =
    created.length > 0
      ? getOfferExpiryMs()
      : Math.min(3000, Number(process.env.NO_MATCH_EXPAND_DELAY_MS || 2000));

  const searchTimeoutDisabled = Number(process.env.RIDE_SEARCH_TIMEOUT_MS) === 0;
  if (!searchTimeoutDisabled) {
    clearDispatchTimers(rId);
    const timer = setTimeout(async () => {
      try {
        if (waveCaptainIds.length > 0) {
          const expiredIds = await expirePendingOffersForWave({
            rideId: rId,
            captainIds: waveCaptainIds,
          });
          for (const cid of expiredIds) {
            emitToCaptain(cid, 'ride-offer-closed', {
              rideId: rId,
              status: OFFER_STATUS.EXPIRED,
              message: 'Ride offer expired.',
            });
          }
        }
        await dispatchRideWave(latestRide, stageIndex + 1);
      } catch (err) {
        logger.error('Dispatch wave timer error', { rideId: rId, error: err });
      }
    }, waveDelayMs);
    timer.unref?.();
    activeWaveTimers.set(rId, timer);
  }

  logger.info('Ride dispatch wave executed', {
    rideId: rId,
    vehicleType: latestRide.vehicleType,
    radiusKm,
    stageIndex,
    offeredCount: created.length,
  });

  return {
    dispatchedCount: created.length,
    radiusKm,
    stageIndex,
    expiresAt,
  };
};
