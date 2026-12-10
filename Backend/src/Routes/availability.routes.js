import express from 'express';
import { query } from 'express-validator';
import { getNearbyAvailabilityController } from '../Controllers/availability.controller.js';
import { authUser } from '../middlewares/auth.middleware.js';
import { createRateLimiter } from '../middlewares/rateLimit.middleware.js';

export const AvailabilityRouter = express.Router();

const availabilityLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 45,
  keyPrefix: 'availability',
  message: 'Too many availability queries. Please wait a moment.',
});

AvailabilityRouter.get(
  '/nearby',
  authUser,
  availabilityLimiter,
  [
    query('lat').isFloat({ min: -90, max: 90 }).withMessage('Valid latitude (-90..90) is required'),
    query('lng').isFloat({ min: -180, max: 180 }).withMessage('Valid longitude (-180..180) is required'),
    query('radius')
      .optional()
      .isFloat({ min: 0.5, max: 25 })
      .withMessage('Radius must be between 0.5 and 25 km'),
  ],
  getNearbyAvailabilityController
);
