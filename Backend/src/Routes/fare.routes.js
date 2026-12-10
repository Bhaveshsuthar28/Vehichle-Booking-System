import express from 'express';
import { body } from 'express-validator';
import {
  estimateFareController,
  getFareConfigurationController,
} from '../Controllers/fare.controller.js';
import { authUser } from '../middlewares/auth.middleware.js';
import { createRateLimiter } from '../middlewares/rateLimit.middleware.js';

export const FareRouter = express.Router();

const fareEstimateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 30,
  keyPrefix: 'fare-estimate',
  message: 'Too many fare estimation requests. Please wait a moment.',
});

FareRouter.get('/configuration', getFareConfigurationController);

FareRouter.post(
  '/estimate',
  authUser,
  fareEstimateLimiter,
  [
    body('pickup').isString().trim().isLength({ min: 3 }).withMessage('Invalid pickup address'),
    body('destination')
      .isString()
      .trim()
      .isLength({ min: 3 })
      .withMessage('Invalid destination address'),
    body('passengerCount')
      .optional()
      .isInt({ min: 1, max: 4 })
      .withMessage('Passenger count must be between 1 and 4'),
    body('tollPaise').optional().isInt({ min: 0, max: 500000 }),
    body('parkingPaise').optional().isInt({ min: 0, max: 500000 }),
  ],
  estimateFareController
);
