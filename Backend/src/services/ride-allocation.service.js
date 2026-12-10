import { getStorageClient } from '../database/health/db-health.service.js';
import { pgRideRepository } from '../database/repositories/pg.repositories.js';
import { CaptainModel } from '../Models/captain.model.js';
import { RideModel } from '../Models/Ride.model.js';
import { addUserToRideRoom, emitToCaptain, emitToUser } from '../../socket.js';
import { AppError } from '../utils/AppError.js';
import { logger } from '../utils/logger.js';
import { clearDispatchTimers } from './dispatch.service.js';
import { incrementMetric, recordLatency } from './metrics.service.js';
import {
  markCaptainBusyOnRide,
  normalizeVehicleType,
} from './presence.service.js';
import {
  getOfferRecord,
  markOfferAcceptedAndInvalidateOthers,
  OFFER_STATUS,
} from './ride-offer.service.js';
import { getRedisClient, isRedisReady, REDIS_KEYS } from './redis.service.js';

const stripRideForCaptain = (rideDoc) => {
  const obj = typeof rideDoc.toObject === 'function' ? rideDoc.toObject() : { ...rideDoc };
  delete obj.otp;
  delete obj.otpAttempts;
  delete obj.otpLockedUntil;
  return obj;
};

const stripRideForPassenger = (rideDoc) => {
  const obj = typeof rideDoc.toObject === 'function' ? rideDoc.toObject() : { ...rideDoc };
  delete obj.otpAttempts;
  delete obj.otpLockedUntil;
  return obj;
};

export const allocateRideToCaptain = async ({ rideId, captainId }) => {
  const startMs = performance.now();

  if (!rideId || !captainId) {
    throw new AppError(400, 'Ride ID and Captain ID are required', 'MISSING_FIELDS');
  }

  const rId = String(rideId);
  const cId = String(captainId);
  const usePg = getStorageClient() === 'postgres';

  // 1. Check Redis offer validity (fast reject before DB lock if offer already expired/lost/rejected)
  if (isRedisReady()) {
    const offer = await getOfferRecord(rId, cId);
    if (offer) {
      if (offer.status === OFFER_STATUS.REJECTED) {
        throw new AppError(409, 'You already declined this ride request', 'RIDE_REJECTED');
      }
      if (offer.status === OFFER_STATUS.EXPIRED || (offer.expiresAt && Date.now() > offer.expiresAt)) {
        throw new AppError(409, 'This ride offer has expired', 'OFFER_EXPIRED');
      }
      if (
        offer.status === OFFER_STATUS.LOST_TO_OTHER_CAPTAIN ||
        offer.status === OFFER_STATUS.CANCELLED
      ) {
        throw new AppError(409, 'Ride accepted by another Captain.', 'RIDE_UNAVAILABLE');
      }
    }
  }

  // 2. Optional short Redis coordination lock to reduce DB contention; primary DB remains authoritative
  let lockAcquired = false;
  if (isRedisReady()) {
    try {
      const res = await getRedisClient().set(
        REDIS_KEYS.rideAcceptLock(rId),
        cId,
        'EX',
        5,
        'NX'
      );
      lockAcquired = res === 'OK';
      if (!lockAcquired) {
        const current = usePg
          ? await pgRideRepository.findById(rId)
          : await RideModel.findById(rId).select('status').lean();
        if (!current) {
          throw new AppError(404, 'Ride not found', 'RIDE_NOT_FOUND');
        }
        if (current.status !== 'pending') {
          await incrementMetric('duplicate_accept_blocked', 1);
          throw new AppError(409, 'Ride accepted by another Captain.', 'RIDE_UNAVAILABLE');
        }
      }
    } catch (err) {
      if (err instanceof AppError) throw err;
      logger.warn('Redis accept-lock check failed; falling back to database atomic guard', {
        rideId: rId,
        error: err,
      });
    }
  }

  try {
    let rideForPassenger;
    let rideForCaptain;
    let passengerId;
    let assignedVehicleType;

    if (usePg) {
      try {
        const alloc = await pgRideRepository.allocateRideAtomic({
          ridePublicId: rId,
          captainPublicId: cId,
        });
        rideForPassenger = alloc.rideWithOtp;
        rideForCaptain = alloc.rideWithoutOtp;
        passengerId = rideForPassenger.user?._id ? String(rideForPassenger.user._id) : String(rideForPassenger.user);
        assignedVehicleType = normalizeVehicleType(rideForCaptain.vehicleType);
      } catch (err) {
        if (err instanceof AppError && err.code === 'RIDE_UNAVAILABLE') {
          await incrementMetric('duplicate_accept_blocked', 1);
        }
        throw err;
      }
    } else {
      const captain = await CaptainModel.findById(cId)
        .select('status vehicle fullname')
        .lean();
      if (!captain) {
        throw new AppError(401, 'Captain account not found', 'ACCOUNT_NOT_FOUND');
      }
      if (captain.status !== 'active') {
        throw new AppError(
          403,
          'You must be online (active) to accept ride requests',
          'CAPTAIN_INACTIVE'
        );
      }

      const existingCaptainRide = await RideModel.findOne({
        captain: cId,
        status: { $in: ['accepted', 'ongoing'] },
      })
        .select('_id status')
        .lean();

      if (existingCaptainRide) {
        throw new AppError(
          409,
          'You already have an active ride assigned',
          'CAPTAIN_ALREADY_ON_RIDE'
        );
      }

      const captainVehicleType = normalizeVehicleType(captain.vehicle?.vehicleType);
      const updatedRide = await RideModel.findOneAndUpdate(
        {
          _id: rId,
          status: 'pending',
          $or: [{ captain: { $exists: false } }, { captain: null }],
          rejectedCaptains: { $ne: cId },
          ...(captainVehicleType ? { vehicleType: captainVehicleType } : {}),
        },
        {
          $set: {
            status: 'accepted',
            captain: cId,
            acceptedAt: new Date(),
          },
        },
        { new: true }
      )
        .populate('user', 'fullname email')
        .populate('captain', 'fullname vehicle status')
        .select('+otp');

      if (!updatedRide) {
        await incrementMetric('duplicate_accept_blocked', 1);
        const existing = await RideModel.findById(rId)
          .select('status captain vehicleType rejectedCaptains')
          .lean();

        if (!existing) {
          throw new AppError(404, 'Ride not found', 'RIDE_NOT_FOUND');
        }
        if (existing.vehicleType && captainVehicleType && existing.vehicleType !== captainVehicleType) {
          throw new AppError(
            403,
            `This ride requires a ${existing.vehicleType} vehicle`,
            'VEHICLE_TYPE_MISMATCH'
          );
        }
        const rejected = (existing.rejectedCaptains || []).some((id) => id.toString() === cId);
        if (rejected) {
          throw new AppError(409, 'You already declined this ride request', 'RIDE_REJECTED');
        }
        throw new AppError(409, 'Ride accepted by another Captain.', 'RIDE_UNAVAILABLE');
      }

      rideForPassenger = stripRideForPassenger(updatedRide);
      rideForCaptain = stripRideForCaptain(updatedRide);
      passengerId = updatedRide.user?._id?.toString();
      assignedVehicleType = captainVehicleType;
    }

    clearDispatchTimers(rId);
    await incrementMetric('offers_accepted', 1);

    try {
      await markCaptainBusyOnRide({
        captainId: cId,
        rideId: rId,
        vehicleType: assignedVehicleType,
      });

      const losingCaptains = await markOfferAcceptedAndInvalidateOthers({
        rideId: rId,
        winningCaptainId: cId,
      });

      for (const loserId of losingCaptains) {
        emitToCaptain(loserId, 'ride-offer-closed', {
          rideId: rId,
          status: OFFER_STATUS.LOST_TO_OTHER_CAPTAIN,
          message: 'Ride accepted by another Captain.',
        });
      }
    } catch (redisErr) {
      await incrementMetric('dispatch_errors', 1);
      logger.error('Post-assignment Redis cleanup failed; database assignment preserved', {
        rideId: rId,
        captainId: cId,
        error: redisErr,
      });
    }

    addUserToRideRoom('user', passengerId, rId);
    addUserToRideRoom('captain', cId, rId);

    emitToUser(passengerId, 'ride-confirmed', rideForPassenger);
    emitToUser(passengerId, 'ride:captain:accepted', rideForPassenger);

    await recordLatency('acceptance_ms', performance.now() - startMs);
    return rideForCaptain;
  } finally {
    if (lockAcquired && isRedisReady()) {
      try {
        await getRedisClient().eval(
          "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
          1,
          REDIS_KEYS.rideAcceptLock(rId),
          cId
        );
      } catch {
        // Lock has 5s TTL
      }
    }
  }
};
