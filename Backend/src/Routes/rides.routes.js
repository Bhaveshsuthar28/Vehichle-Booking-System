import express from 'express';
import { body, param, query } from 'express-validator';
import {
  cancelRideByCaptain,
  cancelRideByUser,
  confirmRide,
  createRide,
  EndRide,
  getCaptainActiveRide,
  getCaptainRideHistory,
  GetFareController,
  getRideByIdController,
  getRideRouteController,
  getUserActiveRide,
  getUserRideHistory,
  markCaptainArrived,
  rejectRide,
  releaseRideByCaptain,
  StartRide,
} from '../Controllers/ride.controller.js';
import { authAnyAccount, authCapatain, authUser } from '../middlewares/auth.middleware.js';
import { createRateLimiter } from '../middlewares/rateLimit.middleware.js';
import { ENTITY_ID_REGEX } from '../database/repositories/pg.repositories.js';

export const RideRouter = express.Router();

const createRideLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 10,
  keyPrefix: 'ride-create',
  message: 'Too many ride requests. Please wait before trying again.',
});

const acceptRejectLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 30,
  keyPrefix: 'ride-offer-action',
  message: 'Too many offer actions. Please slow down.',
});

const otpVerifyLimiter = createRateLimiter({
  windowMs: 5 * 60 * 1000,
  max: 15,
  keyPrefix: 'ride-otp',
  message: 'Too many OTP verification attempts. Please wait a few minutes.',
});

const createRideValidators = [
  body('pickup').isString().trim().isLength({ min: 3 }).withMessage('Invalid pickup address'),
  body('destination')
    .isString()
    .trim()
    .isLength({ min: 3 })
    .withMessage('Invalid destination address'),
  body('vehicleType').isString().isIn(['car', 'bike', 'auto']).withMessage('Invalid vehicleType'),
  body('passengerCount')
    .optional()
    .isInt({ min: 1, max: 4 })
    .withMessage('Passenger count must be between 1 and 4'),
  body('fareQuoteId').optional({ values: 'falsy' }).isString(),
];

RideRouter.post('/create', authUser, createRideLimiter, createRideValidators, createRide);
RideRouter.post('/', authUser, createRideLimiter, createRideValidators, createRide);

RideRouter.get(
  '/get-fare',
  authUser,
  [
    query('pickup').isString().trim().isLength({ min: 3 }).withMessage('Invalid pickup address'),
    query('destination')
      .isString()
      .trim()
      .isLength({ min: 3 })
      .withMessage('Invalid destination address'),
    query('passengerCount').optional().isInt({ min: 1, max: 4 }),
  ],
  GetFareController
);

RideRouter.post(
  '/confirm',
  authCapatain,
  acceptRejectLimiter,
  [body('rideId').matches(ENTITY_ID_REGEX).withMessage('Invalid ride id')],
  confirmRide
);

RideRouter.post(
  '/reject',
  authCapatain,
  acceptRejectLimiter,
  [body('rideId').matches(ENTITY_ID_REGEX).withMessage('Invalid ride id')],
  rejectRide
);

RideRouter.post(
  '/cancel',
  authUser,
  [
    body('rideId').matches(ENTITY_ID_REGEX).withMessage('Invalid ride id'),
    body('reason').optional().isString().isLength({ max: 300 }),
  ],
  cancelRideByUser
);

RideRouter.post(
  '/captain-cancel',
  authCapatain,
  [
    body('rideId').matches(ENTITY_ID_REGEX).withMessage('Invalid ride id'),
    body('reason').optional().isString().isLength({ max: 300 }),
  ],
  cancelRideByCaptain
);

RideRouter.post(
  '/captain-release',
  authCapatain,
  [
    body('rideId').matches(ENTITY_ID_REGEX).withMessage('Invalid ride id'),
    body('reason').optional().isString().isLength({ max: 300 }),
  ],
  releaseRideByCaptain
);

RideRouter.post(
  '/start-ride',
  authCapatain,
  otpVerifyLimiter,
  [
    body('rideId').matches(ENTITY_ID_REGEX).withMessage('Invalid ride id'),
    body('otp').isString().trim().isLength({ min: 4, max: 4 }).withMessage('Invalid otp'),
  ],
  StartRide
);

RideRouter.get(
  '/start-ride',
  authCapatain,
  otpVerifyLimiter,
  [
    query('rideId').matches(ENTITY_ID_REGEX).withMessage('Invalid ride id'),
    query('otp').isString().trim().isLength({ min: 4, max: 4 }).withMessage('Invalid otp'),
  ],
  StartRide
);

RideRouter.post(
  '/end-ride',
  authCapatain,
  [
    body('rideId').optional().matches(ENTITY_ID_REGEX).withMessage('Invalid ride id'),
    query('rideId').optional().matches(ENTITY_ID_REGEX).withMessage('Invalid ride id'),
    body().custom((_, { req }) => {
      if (!req.body?.rideId && !req.query?.rideId) {
        throw new Error('rideId is required in body or query');
      }
      return true;
    }),
  ],
  EndRide
);

RideRouter.get('/user-active', authUser, getUserActiveRide);
RideRouter.get('/captain-active', authCapatain, getCaptainActiveRide);

RideRouter.get(
  '/user-history',
  authUser,
  [
    query('page').optional().isInt({ min: 1 }),
    query('limit').optional().isInt({ min: 1, max: 50 }),
  ],
  getUserRideHistory
);

RideRouter.post(
  '/arrived',
  authCapatain,
  [body('rideId').matches(ENTITY_ID_REGEX).withMessage('Invalid ride id')],
  markCaptainArrived
);

RideRouter.get(
  '/captain-history',
  authCapatain,
  [
    query('page').optional().isInt({ min: 1 }),
    query('limit').optional().isInt({ min: 1, max: 50 }),
  ],
  getCaptainRideHistory
);

RideRouter.post(
  '/:id/arrived',
  authCapatain,
  [param('id').matches(ENTITY_ID_REGEX).withMessage('Invalid ride id')],
  markCaptainArrived
);

RideRouter.get(
  '/:id/route',
  authAnyAccount,
  [param('id').matches(ENTITY_ID_REGEX).withMessage('Invalid ride id')],
  getRideRouteController
);

RideRouter.post(
  '/:id/start',
  authCapatain,
  otpVerifyLimiter,
  [
    param('id').matches(ENTITY_ID_REGEX).withMessage('Invalid ride id'),
    body('otp').isString().trim().isLength({ min: 4, max: 4 }).withMessage('Invalid otp'),
  ],
  StartRide
);

RideRouter.post(
  '/:id/complete',
  authCapatain,
  [param('id').matches(ENTITY_ID_REGEX).withMessage('Invalid ride id')],
  EndRide
);

RideRouter.get(
  '/:id',
  authAnyAccount,
  [param('id').matches(ENTITY_ID_REGEX).withMessage('Invalid ride id')],
  getRideByIdController
);
