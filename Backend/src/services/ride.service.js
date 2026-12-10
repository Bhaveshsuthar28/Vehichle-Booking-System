import { randomInt } from 'node:crypto';
import { getCanonicalVehicleCapacity } from '../config/vehicle.config.js';
import { getStorageClient } from '../database/health/db-health.service.js';
import { pgCaptainRepository, pgRideRepository } from '../database/repositories/pg.repositories.js';
import { RideModel } from '../Models/Ride.model.js';
import { GetDistanceTime, GetRouteBetweenPoints } from './maps.service.js';
import {
  addUserToRideRoom,
  emitToCaptain,
  emitToUser,
  isCaptainOnline,
} from '../../socket.js';
import { AppError } from '../utils/AppError.js';
import { clearDispatchTimers, dispatchRideWave, finalizeNoCaptainFound } from './dispatch.service.js';
import {
  calculateCancellationFeeForRide,
  consumeAndValidateFareQuote,
  generateServerFareEstimates,
} from './fareEngine.service.js';
import { normalizeVehicleType, releaseCaptainAfterRide } from './presence.service.js';
import { allocateRideToCaptain } from './ride-allocation.service.js';
import {
  invalidateAllOffersForRide,
  markOfferRejectedByCaptain,
  OFFER_STATUS,
  resetRideOffersForRedistribution,
} from './ride-offer.service.js';
import { getRedisClient, isRedisReady, REDIS_KEYS } from './redis.service.js';

const MAX_OTP_ATTEMPTS = 5;
const OTP_LOCK_MS = 5 * 60 * 1000;

export const stripSensitiveRideFields = (rideDoc, { includeOtp = false } = {}) => {
  if (!rideDoc) return null;
  const obj = typeof rideDoc.toObject === 'function' ? rideDoc.toObject() : { ...rideDoc };
  if (!includeOtp) {
    delete obj.otp;
  }
  delete obj.otpAttempts;
  delete obj.otpLockedUntil;
  return obj;
};

export const CalculateFareQuote = async (
  pickup,
  destination,
  { passengerCount = 1, passengerId = null, persistQuotes = false } = {}
) => {
  return generateServerFareEstimates({
    passengerId,
    pickup,
    destination,
    passengerCount,
    persistQuotes,
  });
};

export const GetFare = async (pickup, destination, passengerCount = 1) => {
  const estimate = await CalculateFareQuote(pickup, destination, { passengerCount });
  return estimate.fares;
};

export const GetrideOTP = (digits = 4) => {
  const min = Math.pow(10, digits - 1);
  const max = Math.pow(10, digits);
  return randomInt(min, max).toString();
};

export const expirePendingRideIfUnclaimed = async (rideId) => {
  return finalizeNoCaptainFound(rideId);
};

export const CreateRide = async ({
  user,
  pickup,
  destination,
  vehicleType,
  passengerCount = 1,
  fareQuoteId = null,
  idempotencyKey = null,
}) => {
  const normalizedVehicle = normalizeVehicleType(vehicleType);
  if (!user || !pickup || !destination || !normalizedVehicle) {
    throw new AppError(400, 'All booking fields are required', 'MISSING_FIELDS');
  }
  if (String(pickup).trim().toLowerCase() === String(destination).trim().toLowerCase()) {
    throw new AppError(400, 'Pickup and destination cannot be the same', 'SAME_PICKUP_DESTINATION');
  }

  const paxCount = Number(passengerCount || 1);
  const maxCapacity = getCanonicalVehicleCapacity(normalizedVehicle);
  if (!Number.isInteger(paxCount) || paxCount < 1 || !maxCapacity || paxCount > maxCapacity) {
    throw new AppError(
      400,
      `${normalizedVehicle.toUpperCase()} supports up to ${maxCapacity || 1} passenger${maxCapacity === 1 ? '' : 's'}.`,
      'CAPACITY_EXCEEDED'
    );
  }

  const cleanKey =
    typeof idempotencyKey === 'string' && idempotencyKey.trim()
      ? idempotencyKey.trim()
      : null;

  if (!isRedisReady()) {
    throw new AppError(
      503,
      'Dispatch service is temporarily unavailable. Please try again shortly.',
      'DISPATCH_UNAVAILABLE'
    );
  }

  const resolveBookingPricing = async () => {
    if (fareQuoteId) {
      return consumeAndValidateFareQuote({
        quoteId: fareQuoteId,
        passengerId: String(user),
        vehicleType: normalizedVehicle,
        passengerCount: paxCount,
        pickup,
        destination,
      });
    }
    const est = await generateServerFareEstimates({
      passengerId: String(user),
      pickup,
      destination,
      passengerCount: paxCount,
      persistQuotes: true,
      onlyVehicleType: normalizedVehicle,
    });
    const q = est.quotes?.[normalizedVehicle];
    if (!q || !Number.isFinite(q.finalFareInr)) {
      throw new AppError(422, 'Fare estimate unavailable for selected vehicle', 'PRICING_UNAVAILABLE');
    }
    return {
      fareQuoteId: q.quoteId || null,
      cityCode: est.city?.cityCode || 'DEFAULT',
      configVersion: est.city?.configVersion || 1,
      fareInr: q.finalFareInr,
      breakdown: q,
      distance: est.distance,
      time: est.time,
      originCoords: est.originCoords,
      destinationCoords: est.destinationCoords,
    };
  };

  if (getStorageClient() === 'postgres') {
    if (cleanKey) {
      const existingByKey = await pgRideRepository.findByIdempotencyKey({
        passengerPublicId: String(user),
        idempotencyKey: cleanKey,
      });
      if (existingByKey) {
        return { ride: existingByKey, dispatchedCount: 0, isDuplicate: true };
      }
    }
    const priced = await resolveBookingPricing();

    const result = await pgRideRepository.createRideAtomic({
      passengerPublicId: String(user),
      pickup,
      destination,
      pickupCoords: priced.originCoords,
      destinationCoords: priced.destinationCoords,
      vehicleType: normalizedVehicle,
      passengerCount: paxCount,
      fare: priced.fareInr,
      fareQuoteId: priced.fareQuoteId,
      pricingVersion: priced.configVersion,
      cityCode: priced.cityCode,
      fareBreakdown: priced.breakdown,
      distance: priced.distance,
      duration: priced.time,
      otp: GetrideOTP(4),
      idempotencyKey: cleanKey,
    });

    if (result.isDuplicate) {
      return {
        ride: result.ride,
        dispatchedCount: 0,
        isDuplicate: true,
      };
    }

    addUserToRideRoom('user', String(user), String(result.ride._id));
    const dispatchResult = await dispatchRideWave(result.ride, 0);

    return {
      ride: result.ride,
      dispatchedCount: dispatchResult.dispatchedCount || 0,
      searchRadiusKm: dispatchResult.radiusKm,
      isDuplicate: false,
    };
  }

  if (cleanKey) {
    const existingByKey = await RideModel.findOne({
      user,
      idempotencyKey: cleanKey,
    }).lean();
    if (existingByKey) {
      return {
        ride: stripSensitiveRideFields(existingByKey, { includeOtp: false }),
        dispatchedCount: 0,
        isDuplicate: true,
      };
    }
  }

  const existingActive = await RideModel.findOne({
    user,
    status: { $in: ['pending', 'accepted', 'ongoing'] },
  }).lean();

  if (existingActive) {
    if (cleanKey && existingActive.idempotencyKey === cleanKey) {
      return {
        ride: stripSensitiveRideFields(existingActive, { includeOtp: false }),
        dispatchedCount: 0,
        isDuplicate: true,
      };
    }
    throw new AppError(
      409,
      'You already have an active ride request or trip in progress',
      'ACTIVE_RIDE_EXISTS',
      { activeRideId: existingActive._id.toString(), status: existingActive.status }
    );
  }

  const priced = await resolveBookingPricing();

  if (cleanKey) {
    const existingAfterQuote = await RideModel.findOne({
      user,
      idempotencyKey: cleanKey,
    }).lean();
    if (existingAfterQuote) {
      return {
        ride: stripSensitiveRideFields(existingAfterQuote, { includeOtp: false }),
        dispatchedCount: 0,
        isDuplicate: true,
      };
    }
  }

  let ride;
  try {
    ride = await RideModel.create({
      user,
      pickup: pickup.trim(),
      destination: destination.trim(),
      pickupCoords: priced.originCoords,
      destinationCoords: priced.destinationCoords,
      vehicleType: normalizedVehicle,
      passengerCount: paxCount,
      fare: priced.fareInr,
      fareQuoteId: priced.fareQuoteId,
      pricingVersion: priced.configVersion,
      cityCode: priced.cityCode,
      fareBreakdown: priced.breakdown,
      distance: priced.distance,
      durations: priced.time,
      otp: GetrideOTP(4),
      ...(cleanKey ? { idempotencyKey: cleanKey } : {}),
    });
  } catch (err) {
    if (err?.code === 11000 && cleanKey) {
      const existingByKey = await RideModel.findOne({
        user,
        idempotencyKey: cleanKey,
      }).lean();
      if (existingByKey) {
        return {
          ride: stripSensitiveRideFields(existingByKey, { includeOtp: false }),
          dispatchedCount: 0,
          isDuplicate: true,
        };
      }
    }
    throw err;
  }

  addUserToRideRoom('user', user, ride._id);

  const dispatchResult = await dispatchRideWave(ride, 0);

  return {
    ride: stripSensitiveRideFields(ride, { includeOtp: false }),
    dispatchedCount: dispatchResult.dispatchedCount || 0,
    searchRadiusKm: dispatchResult.radiusKm,
    isDuplicate: false,
  };
};

export const confirmRideService = async ({ rideId, captainId }) => {
  return allocateRideToCaptain({ rideId, captainId });
};

export const rejectRideService = async ({ rideId, captainId }) => {
  if (!rideId || !captainId) {
    throw new AppError(400, 'Ride ID and Captain ID are required', 'MISSING_FIELDS');
  }

  let rideForWave;
  if (getStorageClient() === 'postgres') {
    rideForWave = await pgRideRepository.rejectOfferAtomic({
      rideId: String(rideId),
      captainPublicId: String(captainId),
    });
  } else {
    rideForWave = await RideModel.findOneAndUpdate(
      { _id: rideId, status: 'pending' },
      { $addToSet: { rejectedCaptains: captainId } },
      { new: true }
    );

    if (!rideForWave) {
      const existing = await RideModel.findById(rideId).select('status').lean();
      if (!existing) {
        throw new AppError(404, 'Ride not found', 'RIDE_NOT_FOUND');
      }
      throw new AppError(409, 'Ride can no longer be rejected', 'INVALID_STATE');
    }
  }

  await markOfferRejectedByCaptain({ rideId: String(rideId), captainId: String(captainId) });

  const waveResult = await dispatchRideWave(rideForWave, 0);

  return {
    rideId: String(rideForWave._id),
    status: rideForWave.status,
    reDispatchedCount: waveResult.dispatchedCount || 0,
  };
};

export const cancelRideService = async ({
  rideId,
  actorId,
  actorRole,
  reason = null,
}) => {
  if (!rideId || !actorId || !actorRole) {
    throw new AppError(400, 'Ride ID and actor identity are required', 'MISSING_FIELDS');
  }

  let sanitized;
  let userId;
  let captainPublicId;

  if (getStorageClient() === 'postgres') {
    sanitized = await pgRideRepository.cancelRideAtomic({
      rideId: String(rideId),
      actorPublicId: String(actorId),
      actorRole,
      reason,
    });
    userId = sanitized.user?._id ? String(sanitized.user._id) : String(sanitized.user);
    captainPublicId = sanitized.captain?._id ? String(sanitized.captain._id) : null;
  } else {
    const allowedStatuses = actorRole === 'user' ? ['pending', 'accepted'] : ['accepted'];
    const ownerField = actorRole === 'user' ? 'user' : 'captain';

    const cancelled = await RideModel.findOneAndUpdate(
      {
        _id: rideId,
        [ownerField]: actorId,
        status: { $in: allowedStatuses },
      },
      {
        $set: {
          status: 'cancelled',
          cancelledBy: actorRole,
          cancellationReason: typeof reason === 'string' ? reason.trim().slice(0, 300) : null,
          cancelledAt: new Date(),
        },
      },
      { new: true }
    )
      .populate('user', 'fullname email')
      .populate('captain', 'fullname vehicle status');

    if (!cancelled) {
      const existing = await RideModel.findById(rideId).select('user captain status').lean();
      if (!existing) {
        throw new AppError(404, 'Ride not found', 'RIDE_NOT_FOUND');
      }
      const isOwner = existing[ownerField]?.toString() === actorId.toString();
      if (!isOwner) {
        throw new AppError(403, 'You are not authorized to cancel this ride', 'FORBIDDEN_RIDE');
      }
      throw new AppError(
        409,
        `Ride cannot be cancelled while status is ${existing.status}`,
        'INVALID_STATE_TRANSITION'
      );
    }

    sanitized = stripSensitiveRideFields(cancelled, { includeOtp: false });
    userId = cancelled.user?._id?.toString();
    captainPublicId = cancelled.captain?._id?.toString() || null;
  }

  clearDispatchTimers(rideId);

  const affectedCaptains = await invalidateAllOffersForRide({
    rideId,
    reason: OFFER_STATUS.CANCELLED,
  });

  for (const cid of affectedCaptains) {
    emitToCaptain(cid, 'ride-offer-closed', {
      rideId: String(sanitized._id),
      status: OFFER_STATUS.CANCELLED,
      message: 'Ride was cancelled by the passenger.',
    });
  }

  if (captainPublicId) {
    await releaseCaptainAfterRide({
      captainId: captainPublicId,
      isConnected: isCaptainOnline(captainPublicId),
    });
  }

  const cancelFee = await calculateCancellationFeeForRide({ ride: sanitized, actorRole });
  const enrichedCancel = { ...sanitized, cancellationFeePaise: cancelFee };

  emitToUser(userId, 'ride-cancelled', enrichedCancel);
  emitToUser(userId, 'ride:cancelled', enrichedCancel);
  if (captainPublicId) {
    emitToCaptain(captainPublicId, 'ride-cancelled', enrichedCancel);
    emitToCaptain(captainPublicId, 'ride:cancelled', enrichedCancel);
  }

  return enrichedCancel;
};

export const releaseRideByCaptainService = async ({ rideId, captainId, reason = null }) => {
  if (!rideId || !captainId) {
    throw new AppError(400, 'Ride ID and Captain ID are required', 'MISSING_FIELDS');
  }

  let releasedRide;
  if (getStorageClient() === 'postgres') {
    releasedRide = await pgRideRepository.releaseRideToQueueAtomic({
      rideId: String(rideId),
      captainPublicId: String(captainId),
      reason,
    });
  } else {
    const existing = await RideModel.findById(rideId).select('captain status').lean();
    if (!existing) throw new AppError(404, 'Ride not found', 'RIDE_NOT_FOUND');
    if (!existing.captain || existing.captain.toString() !== captainId.toString()) {
      throw new AppError(403, 'You are not the assigned captain for this ride', 'FORBIDDEN_CAPTAIN');
    }
    if (existing.status !== 'accepted') {
      throw new AppError(
        409,
        `Ride cannot be released while status is ${existing.status}`,
        'INVALID_STATE_TRANSITION'
      );
    }

    const updated = await RideModel.findOneAndUpdate(
      { _id: rideId, captain: captainId, status: 'accepted' },
      {
        $set: { captain: null, status: 'pending', acceptedAt: null, arrivedAt: null },
        $addToSet: { rejectedCaptains: captainId },
      },
      { new: true }
    )
      .populate('user', 'fullname email')
      .lean();
    if (!updated) {
      throw new AppError(409, 'Ride state changed concurrently', 'INVALID_STATE_TRANSITION');
    }
    releasedRide = stripSensitiveRideFields(updated, { includeOtp: false });
  }

  clearDispatchTimers(rideId);
  await resetRideOffersForRedistribution({
    rideId: String(releasedRide._id),
    excludeCaptainId: String(captainId),
  });
  await releaseCaptainAfterRide({
    captainId: String(captainId),
    isConnected: isCaptainOnline(String(captainId)),
  });

  const userId = releasedRide.user?._id ? String(releasedRide.user._id) : String(releasedRide.user);
  const waveResult = await dispatchRideWave(releasedRide, 0);

  const payload = {
    ...releasedRide,
    dispatchedCount: waveResult.dispatchedCount || 0,
    message: 'Assigned Captain cancelled before pickup. Searching for another nearby Captain.',
  };
  emitToUser(userId, 'ride:captain:released', payload);
  emitToUser(userId, 'ride-researching', payload);

  return payload;
};

export const markCaptainArrivedService = async ({ rideId, captain }) => {
  if (!rideId || !captain?._id) {
    throw new AppError(400, 'Ride ID is required', 'MISSING_FIELDS');
  }

  let arrivedRide;
  if (getStorageClient() === 'postgres') {
    arrivedRide = await pgRideRepository.markArrivedAtomic({
      rideId: String(rideId),
      captainPublicId: String(captain._id),
    });
  } else {
    const existing = await RideModel.findById(rideId).select('captain status arrivedAt');
    if (!existing) throw new AppError(404, 'Ride not found', 'RIDE_NOT_FOUND');
    if (!existing.captain || existing.captain.toString() !== captain._id.toString()) {
      throw new AppError(403, 'You are not the assigned captain for this ride', 'FORBIDDEN_CAPTAIN');
    }
    if (existing.status !== 'accepted') {
      throw new AppError(409, `Cannot mark arrival when ride is ${existing.status}`, 'INVALID_STATE_TRANSITION');
    }
    const updated = await RideModel.findOneAndUpdate(
      { _id: rideId, captain: captain._id, status: 'accepted' },
      { $set: { arrivedAt: existing.arrivedAt || new Date() } },
      { new: true }
    )
      .populate('user', 'fullname email')
      .populate('captain', 'fullname vehicle status');
    arrivedRide = stripSensitiveRideFields(updated, { includeOtp: false });
  }

  const passengerId = arrivedRide.user?._id
    ? String(arrivedRide.user._id)
    : String(arrivedRide.user);
  const payload = {
    rideId: String(arrivedRide._id),
    status: 'accepted',
    arrivedAt: arrivedRide.arrivedAt || new Date().toISOString(),
    message: 'Captain has arrived at your pickup point.',
  };
  emitToUser(passengerId, 'captain-arrived', payload);
  emitToUser(passengerId, 'ride:captain:arrived', payload);

  return arrivedRide;
};

export const StartRideService = async ({ rideId, otp, captain }) => {
  if (!rideId || !otp) {
    throw new AppError(400, 'Ride ID and OTP are required', 'MISSING_FIELDS');
  }

  if (getStorageClient() === 'postgres') {
    const sanitized = await pgRideRepository.startRideAtomic({
      rideId: String(rideId),
      otp,
      captainPublicId: String(captain._id),
      maxOtpAttempts: MAX_OTP_ATTEMPTS,
      otpLockMs: OTP_LOCK_MS,
    });
    const passengerId = sanitized.user?._id ? String(sanitized.user._id) : String(sanitized.user);
    emitToUser(passengerId, 'ride-started', sanitized);
    emitToUser(passengerId, 'ride:started', sanitized);
    return sanitized;
  }

  const cleanOtp = String(otp).trim();
  if (!/^\d{4}$/.test(cleanOtp)) {
    throw new AppError(400, 'OTP must be a 4-digit numeric PIN', 'INVALID_OTP_FORMAT');
  }

  const ride = await RideModel.findById(rideId).select('+otp +otpAttempts +otpLockedUntil');
  if (!ride) {
    throw new AppError(404, 'Ride not found', 'RIDE_NOT_FOUND');
  }

  if (!ride.captain || ride.captain.toString() !== captain._id.toString()) {
    throw new AppError(403, 'You are not the assigned captain for this ride', 'FORBIDDEN_CAPTAIN');
  }

  if (ride.status !== 'accepted') {
    throw new AppError(
      409,
      `Cannot start ride when status is ${ride.status}`,
      'INVALID_STATE_TRANSITION'
    );
  }

  if (ride.otpLockedUntil && ride.otpLockedUntil > new Date()) {
    throw new AppError(
      429,
      'Too many incorrect OTP attempts. Please wait 5 minutes before retrying.',
      'OTP_LOCKED'
    );
  }

  if (ride.otp !== cleanOtp) {
    const nextAttempts = (ride.otpAttempts || 0) + 1;
    const lockUntil = nextAttempts >= MAX_OTP_ATTEMPTS ? new Date(Date.now() + OTP_LOCK_MS) : null;

    await RideModel.findByIdAndUpdate(rideId, {
      $set: {
        otpAttempts: nextAttempts,
        ...(lockUntil ? { otpLockedUntil: lockUntil } : {}),
      },
    });

    if (lockUntil) {
      throw new AppError(
        429,
        'Maximum OTP attempts exceeded. Verification temporarily locked.',
        'OTP_LOCKED'
      );
    }
    throw new AppError(401, 'Invalid OTP', 'INVALID_OTP');
  }

  const startedRide = await RideModel.findOneAndUpdate(
    {
      _id: rideId,
      captain: captain._id,
      status: 'accepted',
      otp: cleanOtp,
    },
    {
      $set: {
        status: 'ongoing',
        startedAt: new Date(),
        otpAttempts: 0,
        otpLockedUntil: null,
      },
    },
    { new: true }
  )
    .populate('user', 'fullname email')
    .populate('captain', 'fullname vehicle status');

  if (!startedRide) {
    throw new AppError(409, 'Ride could not be started due to concurrent state change', 'CONFLICT');
  }

  const sanitized = stripSensitiveRideFields(startedRide, { includeOtp: false });
  emitToUser(startedRide.user?._id, 'ride-started', sanitized);
  emitToUser(startedRide.user?._id, 'ride:started', sanitized);

  return sanitized;
};

export const endRideService = async ({ rideId, captain }) => {
  if (!rideId) {
    throw new AppError(400, 'Ride ID is required', 'MISSING_FIELDS');
  }

  let sanitized;
  let userId;

  if (getStorageClient() === 'postgres') {
    sanitized = await pgRideRepository.endRideAtomic({
      rideId: String(rideId),
      captainPublicId: String(captain._id),
    });
    userId = sanitized.user?._id ? String(sanitized.user._id) : String(sanitized.user);
  } else {
    const completedRide = await RideModel.findOneAndUpdate(
      {
        _id: rideId,
        captain: captain._id,
        status: 'ongoing',
      },
      {
        $set: {
          status: 'completed',
          completedAt: new Date(),
        },
      },
      { new: true }
    )
      .populate('user', 'fullname email')
      .populate('captain', 'fullname vehicle status');

    if (!completedRide) {
      const existing = await RideModel.findById(rideId).select('captain status').lean();
      if (!existing) {
        throw new AppError(404, 'Ride not found', 'RIDE_NOT_FOUND');
      }
      if (!existing.captain || existing.captain.toString() !== captain._id.toString()) {
        throw new AppError(403, 'You are not the assigned captain for this ride', 'FORBIDDEN_CAPTAIN');
      }
      throw new AppError(
        409,
        `Cannot complete ride when status is ${existing.status}`,
        'INVALID_STATE_TRANSITION'
      );
    }

    sanitized = stripSensitiveRideFields(completedRide, { includeOtp: false });
    userId = completedRide.user?._id?.toString();
  }

  await releaseCaptainAfterRide({
    captainId: captain._id,
    isConnected: isCaptainOnline(captain._id),
  });

  emitToUser(userId, 'ride-ended', sanitized);
  emitToUser(userId, 'ride:completed', sanitized);

  return sanitized;
};

export const getAuthorizedRideByIdService = async ({ rideId, actorId, actorRole }) => {
  const usePg = getStorageClient() === 'postgres';
  const ride = usePg
    ? await pgRideRepository.findById(rideId, { includeOtp: actorRole === 'user' })
    : await RideModel.findById(rideId)
        .select(actorRole === 'user' ? '+otp' : '')
        .populate('user', 'fullname email')
        .populate('captain', 'fullname vehicle status');

  if (!ride) {
    throw new AppError(404, 'Ride not found', 'RIDE_NOT_FOUND');
  }

  const rUser = ride.user?._id ? String(ride.user._id) : String(ride.user || '');
  const rCap = ride.captain?._id ? String(ride.captain._id) : String(ride.captain || '');
  const isAuthorized =
    (actorRole === 'user' && rUser === String(actorId)) ||
    (actorRole === 'captain' && rCap === String(actorId));

  if (!isAuthorized) {
    throw new AppError(403, 'You are not authorized to access this ride', 'FORBIDDEN_RIDE');
  }

  const includeOtp = actorRole === 'user' && ride.status === 'accepted';
  return stripSensitiveRideFields(ride, { includeOtp });
};

export const getAuthorizedRideRouteService = async ({
  rideId,
  actorId,
  actorRole,
  originLat = null,
  originLng = null,
}) => {
  const ride = await getAuthorizedRideByIdService({ rideId, actorId, actorRole });
  const rCapId = ride.captain?._id ? String(ride.captain._id) : ride.captain ? String(ride.captain) : null;

  let origin = null;
  let destination = null;
  let phase = 'PREVIEW';

  const getCaptainCurrentPoint = async () => {
    const parsedLat =
      originLat !== null && originLat !== undefined && String(originLat).trim() !== ''
        ? Number(originLat)
        : NaN;
    const parsedLng =
      originLng !== null && originLng !== undefined && String(originLng).trim() !== ''
        ? Number(originLng)
        : NaN;
    if (
      Number.isFinite(parsedLat) &&
      Number.isFinite(parsedLng) &&
      parsedLat >= -90 &&
      parsedLat <= 90 &&
      parsedLng >= -180 &&
      parsedLng <= 180 &&
      !(parsedLat === 0 && parsedLng === 0)
    ) {
      return { lat: parsedLat, lng: parsedLng };
    }
    if (rCapId && isRedisReady()) {
      const loc = await getRedisClient().hgetall(REDIS_KEYS.captainLocation(rCapId));
      const rLat = loc?.lat != null && loc.lat !== '' ? Number(loc.lat) : NaN;
      const rLng = loc?.lng != null && loc.lng !== '' ? Number(loc.lng) : NaN;
      if (Number.isFinite(rLat) && Number.isFinite(rLng) && !(rLat === 0 && rLng === 0)) {
        return { lat: rLat, lng: rLng };
      }
    }
    if (rCapId && getStorageClient() === 'postgres') {
      const capDoc = await pgCaptainRepository.findById(rCapId);
      const c = capDoc?.location?.coordinates;
      if (
        Array.isArray(c) &&
        c[0] != null &&
        c[1] != null &&
        Number.isFinite(Number(c[1])) &&
        Number.isFinite(Number(c[0])) &&
        !(Number(c[1]) === 0 && Number(c[0]) === 0)
      ) {
        return { lat: Number(c[1]), lng: Number(c[0]) };
      }
    }
    return null;
  };

  if (ride.status === 'accepted') {
    phase = 'TO_PICKUP';
    origin = (await getCaptainCurrentPoint()) || ride.pickupCoords;
    destination = ride.pickupCoords;
  } else if (ride.status === 'ongoing') {
    phase = 'TO_DESTINATION';
    origin = (await getCaptainCurrentPoint()) || ride.pickupCoords;
    destination = ride.destinationCoords;
  } else {
    phase = 'PREVIEW';
    origin = ride.pickupCoords;
    destination = ride.destinationCoords;
  }

  if (!origin || !destination) {
    throw new AppError(404, 'Coordinates unavailable to compute route', 'COORDINATES_NOT_FOUND');
  }

  // Throttle Geoapify routing calls per ride+phase cleanly (10s window if origin moved <80m)
  const cacheKey = `ride:${String(ride._id)}:route:${phase}`;
  if (isRedisReady()) {
    try {
      const cachedRaw = await getRedisClient().get(cacheKey);
      if (cachedRaw) {
        const cached = JSON.parse(cachedRaw);
        const movedLat = Math.abs((cached.origin?.lat || 0) - origin.lat);
        const movedLng = Math.abs((cached.origin?.lng || 0) - origin.lng);
        if (movedLat < 0.0007 && movedLng < 0.0007) {
          return { ...cached, cached: true };
        }
      }
    } catch {
      // ignore cache parse errors
    }
  }

  let route;
  const nearSamePoint =
    Math.abs(Number(origin.lat) - Number(destination.lat)) < 0.0002 &&
    Math.abs(Number(origin.lng) - Number(destination.lng)) < 0.0002;
  if (nearSamePoint) {
    route = {
      distanceKm: 0,
      durationMin: 1,
      geometry: {
        type: 'LineString',
        coordinates: [
          [Number(origin.lng), Number(origin.lat)],
          [Number(destination.lng), Number(destination.lat)],
        ],
      },
      origin: { lat: Number(origin.lat), lng: Number(origin.lng) },
      destination: { lat: Number(destination.lat), lng: Number(destination.lng) },
    };
  } else {
    try {
      route = await GetRouteBetweenPoints({ origin, destination });
    } catch (err) {
      if (
        ride.status === 'ongoing' &&
        ride.pickupCoords &&
        (origin.lat !== ride.pickupCoords.lat || origin.lng !== ride.pickupCoords.lng)
      ) {
        route = await GetRouteBetweenPoints({ origin: ride.pickupCoords, destination });
      } else {
        throw err;
      }
    }
  }
  const payload = {
    rideId: String(ride._id),
    phase,
    status: ride.status,
    distanceKm: route.distanceKm,
    durationMin: route.durationMin,
    etaMinutes: route.durationMin,
    geometry: route.geometry,
    origin: route.origin,
    destination: route.destination,
    computedAt: new Date().toISOString(),
  };

  if (isRedisReady()) {
    await getRedisClient()
      .set(cacheKey, JSON.stringify(payload), 'EX', 12)
      .catch(() => {});
  }

  return { ...payload, cached: false };
};

export const getActiveRideForActor = async ({ actorId, role }) => {
  if (getStorageClient() === 'postgres') {
    return pgRideRepository.getActiveRideForActor({ actorId: String(actorId), role });
  }

  const filterField = role === 'user' ? 'user' : 'captain';
  const activeStatuses = role === 'user' ? ['pending', 'accepted', 'ongoing'] : ['accepted', 'ongoing'];

  const query = RideModel.findOne({
    [filterField]: actorId,
    status: { $in: activeStatuses },
  })
    .populate('user', 'fullname email')
    .populate('captain', 'fullname vehicle status');

  if (role === 'user') {
    query.select('+otp');
  }

  const ride = await query;
  if (!ride) return null;

  const includeOtp = role === 'user' && ride.status === 'accepted';
  return stripSensitiveRideFields(ride, { includeOtp });
};

export const getRideHistoryForActor = async ({ actorId, role, page = 1, limit = 10 }) => {
  if (getStorageClient() === 'postgres') {
    return pgRideRepository.getRideHistoryForActor({
      actorId: String(actorId),
      role,
      page,
      limit,
    });
  }

  const safePage = Math.max(1, Number.parseInt(page, 10) || 1);
  const safeLimit = Math.min(50, Math.max(1, Number.parseInt(limit, 10) || 10));
  const skip = (safePage - 1) * safeLimit;
  const filterField = role === 'user' ? 'user' : 'captain';

  const filter = { [filterField]: actorId };

  const [rides, total] = await Promise.all([
    RideModel.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(safeLimit)
      .populate('user', 'fullname')
      .populate('captain', 'fullname vehicle')
      .select('-otp -otpAttempts -otpLockedUntil -rejectedCaptains')
      .lean(),
    RideModel.countDocuments(filter),
  ]);

  return {
    rides,
    pagination: {
      page: safePage,
      limit: safeLimit,
      total,
      totalPages: Math.ceil(total / safeLimit),
    },
  };
};
