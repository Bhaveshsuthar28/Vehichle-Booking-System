import express from 'express';
import { query } from 'express-validator';
import { authUser } from '../middlewares/auth.middleware.js';
import {
  getAutoCompleteSuggestions,
  GetDistanceTime,
  MapController,
} from '../Controllers/Maps.controller.js';
import { createRateLimiter } from '../middlewares/rateLimit.middleware.js';

const MapRouter = express.Router();

const mapsRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 60,
  keyPrefix: 'maps',
  message: 'Too many map requests. Please slow down.',
});

MapRouter.get(
  '/get-coordinate',
  authUser,
  mapsRateLimiter,
  [query('address').isString().trim().isLength({ min: 3 }).withMessage('Invalid address')],
  MapController
);

MapRouter.get(
  '/get-distance-time',
  authUser,
  mapsRateLimiter,
  [
    query('origin').isString().trim().isLength({ min: 3 }).withMessage('Invalid origin'),
    query('destination')
      .isString()
      .trim()
      .isLength({ min: 3 })
      .withMessage('Invalid destination'),
  ],
  GetDistanceTime
);

MapRouter.get(
  '/get-suggestions',
  authUser,
  mapsRateLimiter,
  [query('input').isString().trim().isLength({ min: 3 }).withMessage('Invalid input')],
  getAutoCompleteSuggestions
);

export { MapRouter };
