import { validationResult } from 'express-validator';
import { getNearbyAvailability } from '../services/availability-map.service.js';

export const getNearbyAvailabilityController = async (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ status: 'error', errors: errors.array() });
  }

  try {
    const lat = Number(req.query.lat);
    const lng = Number(req.query.lng);
    const radiusKm = req.query.radius !== undefined ? Number(req.query.radius) : 5;

    const availability = await getNearbyAvailability({ lat, lng, radiusKm });
    return res.status(200).json(availability);
  } catch (error) {
    return next(error);
  }
};
