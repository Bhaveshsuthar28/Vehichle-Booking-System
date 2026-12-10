import { validationResult } from 'express-validator';
import {
  GetDistanceTime as GetDistanceTimeService,
  GetLocationCoordinate,
  GetLocationSuggestions,
} from '../services/maps.service.js';

export const MapController = async (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ status: 'error', errors: errors.array() });
  }

  try {
    const coordinate = await GetLocationCoordinate(req.query.address);
    return res.status(200).json(coordinate);
  } catch (error) {
    return next(error);
  }
};

export const GetDistanceTime = async (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ status: 'error', errors: errors.array() });
  }

  try {
    const { origin, destination } = req.query;
    const distanceTime = await GetDistanceTimeService(origin, destination);
    return res.status(200).json({
      distance: distanceTime.distance,
      time: distanceTime.time,
    });
  } catch (error) {
    return next(error);
  }
};

export const getAutoCompleteSuggestions = async (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ status: 'error', errors: errors.array() });
  }

  try {
    const suggestions = await GetLocationSuggestions(req.query.input);
    return res.status(200).json(suggestions);
  } catch (error) {
    return next(error);
  }
};
