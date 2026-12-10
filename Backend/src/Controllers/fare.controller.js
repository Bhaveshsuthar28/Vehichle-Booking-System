import { validationResult } from 'express-validator';
import { VEHICLE_CONFIG } from '../config/vehicle.config.js';
import {
  generateServerFareEstimates,
  getActiveCityProfiles,
} from '../services/fareEngine.service.js';

export const estimateFareController = async (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ status: 'error', errors: errors.array() });
  }

  try {
    const {
      pickup,
      destination,
      passengerCount = 1,
      tollPaise = 0,
      parkingPaise = 0,
    } = req.body;

    const estimate = await generateServerFareEstimates({
      passengerId: String(req.user?.id || req.user?._id),
      pickup,
      destination,
      passengerCount: Number(passengerCount),
      tollPaise: Number(tollPaise || 0),
      parkingPaise: Number(parkingPaise || 0),
      persistQuotes: true,
    });

    return res.status(200).json(estimate);
  } catch (error) {
    return next(error);
  }
};

export const getFareConfigurationController = async (req, res, next) => {
  try {
    const cityProfiles = await getActiveCityProfiles();
    return res.status(200).json({
      currency: 'INR',
      vehicleCapacities: VEHICLE_CONFIG,
      dynamicDemandEnabled:
        String(process.env.ENABLE_DYNAMIC_DEMAND || 'false').toLowerCase() === 'true',
      cities: Object.values(cityProfiles),
    });
  } catch (error) {
    return next(error);
  }
};
