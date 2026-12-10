import express from 'express';
import { body } from 'express-validator';
import {
  CaptainRegister,
  CaptainLogin,
  GetCaptainProfile,
  updateCaptainStatus,
  captainHeartbeat,
  getCaptainOpsMetrics,
  Captainlogout,
} from '../Controllers/captain.controller.js';
import { authCapatain } from '../middlewares/auth.middleware.js';
import { createRateLimiter } from '../middlewares/rateLimit.middleware.js';
import { getCanonicalVehicleCapacity } from '../config/vehicle.config.js';
import { assertValidIndianPlateOrThrow } from '../services/vehicleValidation.service.js';

const CaptainRouter = express.Router();

const captainAuthRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 25,
  keyPrefix: 'captain-auth',
  message: 'Too many authentication attempts. Please wait a few minutes.',
});

const statusChangeLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 20,
  keyPrefix: 'captain-status',
  message: 'Too many status updates. Please slow down.',
});

CaptainRouter.post(
  '/register',
  captainAuthRateLimiter,
  [
    body('email').trim().isEmail().toLowerCase().withMessage('Invalid email'),
    body('fullname.firstname')
      .isString()
      .trim()
      .isLength({ min: 3 })
      .withMessage('First name must be at least 3 characters long'),
    body('fullname.lastname')
      .optional({ values: 'falsy' })
      .isString()
      .trim()
      .isLength({ min: 3 })
      .withMessage('Last name must be at least 3 characters long'),
    body('phone')
      .optional({ values: 'falsy' })
      .isString()
      .trim()
      .matches(/^[+\d\s()-]{7,20}$/)
      .withMessage('Enter a valid phone number'),
    body('password')
      .isString()
      .isLength({ min: 6 })
      .withMessage('Password must contain at least 6 characters'),
    body('confirmPassword')
      .optional({ values: 'falsy' })
      .custom((val, { req }) => {
        if (val !== req.body?.password) throw new Error('Passwords do not match');
        return true;
      }),
    body('vehicle.color')
      .isString()
      .trim()
      .isLength({ min: 3 })
      .withMessage('Color must be at least 3 characters long'),
    body('vehicle.plate')
      .isString()
      .trim()
      .custom((val) => {
        assertValidIndianPlateOrThrow(val);
        return true;
      }),
    body('vehicle.vehicleType')
      .isString()
      .trim()
      .toLowerCase()
      .isIn(['car', 'bike', 'auto'])
      .withMessage('Invalid vehicle type'),
    body('vehicle.capacity')
      .optional({ values: 'falsy' })
      .isInt({ min: 1, max: 4 })
      .custom((val, { req }) => {
        const expected = getCanonicalVehicleCapacity(req.body?.vehicle?.vehicleType);
        if (expected && Number(val) !== expected) {
          throw new Error(`Capacity must be ${expected} for ${req.body.vehicle.vehicleType}`);
        }
        return true;
      }),
  ],
  CaptainRegister
);

CaptainRouter.post(
  '/login',
  captainAuthRateLimiter,
  [
    body('email').trim().isEmail().toLowerCase().withMessage('Invalid email'),
    body('password')
      .isString()
      .isLength({ min: 6 })
      .withMessage('Password must contain at least 6 characters'),
  ],
  CaptainLogin
);

CaptainRouter.get('/profile', authCapatain, GetCaptainProfile);

CaptainRouter.patch(
  '/status',
  authCapatain,
  statusChangeLimiter,
  [
    body('status').isIn(['active', 'inactive']).withMessage('Status must be active or inactive'),
    body('location.lat').optional().isFloat({ min: -90, max: 90 }),
    body('location.lng').optional().isFloat({ min: -180, max: 180 }),
  ],
  updateCaptainStatus
);

CaptainRouter.post('/heartbeat', authCapatain, captainHeartbeat);
CaptainRouter.get('/ops-metrics', authCapatain, getCaptainOpsMetrics);
CaptainRouter.get('/logout', authCapatain, Captainlogout);

export { CaptainRouter };
