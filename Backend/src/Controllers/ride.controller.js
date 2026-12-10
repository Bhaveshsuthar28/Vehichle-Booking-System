import { validationResult } from 'express-validator';
import {
  cancelRideService,
  confirmRideService,
  CreateRide,
  endRideService,
  getActiveRideForActor,
  getAuthorizedRideByIdService,
  getAuthorizedRideRouteService,
  GetFare,
  getRideHistoryForActor,
  markCaptainArrivedService,
  rejectRideService,
  releaseRideByCaptainService,
  StartRideService,
} from '../services/ride.service.js';
import { CalculateFareQuote } from '../services/ride.service.js';

export const createRide = async (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ status: 'error', errors: errors.array() });
  }

  try {
    const { pickup, destination, vehicleType, passengerCount = 1, fareQuoteId = null } = req.body;
    const idempotencyKey = req.headers['idempotency-key'] || req.body.idempotencyKey || null;

    const result = await CreateRide({
      user: req.user._id,
      pickup,
      destination,
      vehicleType,
      passengerCount: Number(passengerCount),
      fareQuoteId,
      idempotencyKey,
    });

    return res.status(result.isDuplicate ? 200 : 201).json({
      ...result.ride,
      dispatchedCount: result.dispatchedCount,
    });
  } catch (error) {
    return next(error);
  }
};

export const GetFareController = async (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ status: 'error', errors: errors.array() });
  }

  try {
    const { pickup, destination, passengerCount = 1 } = req.query;
    const est = await CalculateFareQuote(pickup, destination, {
      passengerCount: Number(passengerCount),
      passengerId: String(req.user?._id || ''),
      persistQuotes: true,
    });
    return res.status(200).json({
      ...est.fares,
      fares: est.fares,
      quotes: est.quotes,
      city: est.city,
      passengerCount: est.passengerCount,
      distance: est.distance,
      time: est.time,
    });
  } catch (error) {
    return next(error);
  }
};

export const confirmRide = async (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ status: 'error', errors: errors.array() });
  }

  try {
    const { rideId } = req.body;
    const ride = await confirmRideService({
      rideId,
      captainId: req.captain._id,
    });
    return res.status(200).json(ride);
  } catch (error) {
    return next(error);
  }
};

export const rejectRide = async (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ status: 'error', errors: errors.array() });
  }

  try {
    const { rideId } = req.body;
    const result = await rejectRideService({
      rideId,
      captainId: req.captain._id,
    });
    return res.status(200).json(result);
  } catch (error) {
    return next(error);
  }
};

export const cancelRideByUser = async (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ status: 'error', errors: errors.array() });
  }

  try {
    const { rideId, reason } = req.body;
    const ride = await cancelRideService({
      rideId,
      actorId: req.user._id,
      actorRole: 'user',
      reason,
    });
    return res.status(200).json(ride);
  } catch (error) {
    return next(error);
  }
};

export const cancelRideByCaptain = async (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ status: 'error', errors: errors.array() });
  }

  try {
    const { rideId, reason } = req.body;
    const ride = await cancelRideService({
      rideId,
      actorId: req.captain._id,
      actorRole: 'captain',
      reason,
    });
    return res.status(200).json(ride);
  } catch (error) {
    return next(error);
  }
};

export const releaseRideByCaptain = async (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ status: 'error', errors: errors.array() });
  }

  try {
    const { rideId, reason } = req.body;
    const ride = await releaseRideByCaptainService({
      rideId,
      captainId: req.captain._id,
      reason,
    });
    return res.status(200).json(ride);
  } catch (error) {
    return next(error);
  }
};

export const markCaptainArrived = async (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ status: 'error', errors: errors.array() });
  }

  try {
    const rideId = req.params?.id || req.body?.rideId;
    const ride = await markCaptainArrivedService({ rideId, captain: req.captain });
    return res.status(200).json(ride);
  } catch (error) {
    return next(error);
  }
};

export const StartRide = async (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ status: 'error', errors: errors.array() });
  }

  try {
    const rideId = req.params?.id || req.body?.rideId || req.query?.rideId;
    const otp = req.body?.otp || req.query?.otp;
    const ride = await StartRideService({ rideId, otp, captain: req.captain });
    return res.status(200).json(ride);
  } catch (error) {
    return next(error);
  }
};

export const EndRide = async (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ status: 'error', errors: errors.array() });
  }

  try {
    const rideId = req.params?.id || req.body?.rideId || req.query?.rideId;
    const ride = await endRideService({ rideId, captain: req.captain });
    return res.status(200).json(ride);
  } catch (error) {
    return next(error);
  }
};

export const getRideByIdController = async (req, res, next) => {
  try {
    const ride = await getAuthorizedRideByIdService({
      rideId: req.params.id,
      actorId: req.authAccount._id,
      actorRole: req.authRole,
    });
    return res.status(200).json(ride);
  } catch (error) {
    return next(error);
  }
};

export const getRideRouteController = async (req, res, next) => {
  try {
    const route = await getAuthorizedRideRouteService({
      rideId: req.params.id,
      actorId: req.authAccount._id,
      actorRole: req.authRole,
      originLat: req.query?.originLat,
      originLng: req.query?.originLng,
    });
    return res.status(200).json(route);
  } catch (error) {
    return next(error);
  }
};

export const getUserActiveRide = async (req, res, next) => {
  try {
    const ride = await getActiveRideForActor({ actorId: req.user._id, role: 'user' });
    return res.status(200).json({ ride });
  } catch (error) {
    return next(error);
  }
};

export const getCaptainActiveRide = async (req, res, next) => {
  try {
    const ride = await getActiveRideForActor({ actorId: req.captain._id, role: 'captain' });
    return res.status(200).json({ ride });
  } catch (error) {
    return next(error);
  }
};

export const getUserRideHistory = async (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ status: 'error', errors: errors.array() });
  }

  try {
    const result = await getRideHistoryForActor({
      actorId: req.user._id,
      role: 'user',
      page: req.query.page,
      limit: req.query.limit,
    });
    return res.status(200).json(result);
  } catch (error) {
    return next(error);
  }
};

export const getCaptainRideHistory = async (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ status: 'error', errors: errors.array() });
  }

  try {
    const result = await getRideHistoryForActor({
      actorId: req.captain._id,
      role: 'captain',
      page: req.query.page,
      limit: req.query.limit,
    });
    return res.status(200).json(result);
  } catch (error) {
    return next(error);
  }
};
