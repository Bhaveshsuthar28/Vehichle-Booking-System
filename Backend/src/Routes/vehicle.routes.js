import express from 'express';
import { body } from 'express-validator';
import {
  getVehicleVerificationStatusController,
  upsertCaptainVehicleController,
  validateVehicleRegistrationController,
} from '../Controllers/vehicle.controller.js';
import { authCapatain } from '../middlewares/auth.middleware.js';
import { createRateLimiter } from '../middlewares/rateLimit.middleware.js';

export const VehicleRouter = express.Router();

const vehicleValidateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 45,
  keyPrefix: 'vehicle-validate',
  message: 'Too many registration validation requests. Please wait a moment.',
});

VehicleRouter.post(
  '/validate-registration',
  vehicleValidateLimiter,
  [
    body('registrationNumber')
      .isString()
      .trim()
      .isLength({ min: 4, max: 24 })
      .withMessage('Enter a valid registration number'),
    body('checkOfficial').optional().isBoolean(),
  ],
  validateVehicleRegistrationController
);

VehicleRouter.post(
  '/',
  authCapatain,
  [
    body('registrationNumber')
      .isString()
      .trim()
      .isLength({ min: 4, max: 24 })
      .withMessage('Enter a valid registration number'),
    body('color')
      .optional({ values: 'falsy' })
      .isString()
      .trim()
      .isLength({ min: 3 })
      .withMessage('Color must be at least 3 characters long'),
    body('reason').optional().isString().trim().isLength({ max: 200 }),
  ],
  upsertCaptainVehicleController
);

VehicleRouter.get('/verification-status', authCapatain, getVehicleVerificationStatusController);
