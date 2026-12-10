import axios from 'axios';
import { CaptainModel } from '../Models/captain.model.js';
import { RideModel } from '../Models/Ride.model.js';
import { AppError } from '../utils/AppError.js';
import { logger } from '../utils/logger.js';

export const geoapifyClient = axios.create({
  baseURL: 'https://api.geoapify.com/v1',
  timeout: 8000,
});

const getApiKey = () => {
  const key = process.env.GEOAPIFY_API_KEY;
  if (!key) {
    throw new AppError(503, 'Map service is not configured', 'MAP_SERVICE_UNCONFIGURED');
  }
  return key;
};

const handleGeoapifyError = (error, contextMessage) => {
  if (error instanceof AppError) throw error;
  const status = error?.response?.status;
  logger.error('Geoapify API error', {
    context: contextMessage,
    upstreamStatus: status,
    code: error?.code,
  });

  if (error?.code === 'ECONNABORTED') {
    throw new AppError(504, 'Map service timed out. Please try again.', 'MAP_TIMEOUT');
  }
  if (status === 429) {
    throw new AppError(503, 'Map service rate limit reached. Try again shortly.', 'MAP_RATE_LIMITED');
  }
  if (status === 401 || status === 403) {
    throw new AppError(502, 'Map service authentication failed', 'MAP_AUTH_FAILED');
  }
  throw new AppError(502, contextMessage, 'MAP_UPSTREAM_ERROR');
};

export const GetLocationCoordinate = async (address) => {
  if (!address || typeof address !== 'string' || !address.trim()) {
    throw new AppError(400, 'Address is required', 'INVALID_ADDRESS');
  }

  const apiKey = getApiKey();
  try {
    const response = await geoapifyClient.get('/geocode/search', {
      params: { text: address.trim(), limit: 1, apiKey },
    });

    const feature = response.data?.features?.[0];
    const coords = feature?.geometry?.coordinates;
    if (!Array.isArray(coords) || coords.length < 2) {
      throw new AppError(404, 'Unable to find coordinates for address', 'COORDINATES_NOT_FOUND');
    }

    const lng = Number(coords[0]);
    const lat = Number(coords[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      throw new AppError(502, 'Invalid coordinates returned by map provider', 'MAP_INVALID_RESPONSE');
    }

    return { lat, lng };
  } catch (error) {
    handleGeoapifyError(error, 'Failed to fetch location coordinates');
  }
};

export const GetDistanceTime = async (origin, destination) => {
  if (!origin || !destination) {
    throw new AppError(400, 'Origin and destination are required', 'MISSING_LOCATIONS');
  }

  const apiKey = getApiKey();
  const originCoords = await GetLocationCoordinate(origin);
  const destinationCoords = await GetLocationCoordinate(destination);

  try {
    const waypoints = `${originCoords.lat},${originCoords.lng}|${destinationCoords.lat},${destinationCoords.lng}`;
    const response = await geoapifyClient.get('/routing', {
      params: { waypoints, mode: 'drive', apiKey },
    });

    const info = response.data?.features?.[0]?.properties;
    if (!info || !Number.isFinite(info.distance) || !Number.isFinite(info.time)) {
      throw new AppError(404, 'No driving route found between locations', 'ROUTE_NOT_FOUND');
    }

    return {
      distance: Number((info.distance / 1000).toFixed(2)),
      time: Math.max(1, Math.round(info.time / 60)),
      originCoords,
      destinationCoords,
    };
  } catch (error) {
    handleGeoapifyError(error, 'Unable to calculate route distance and duration');
  }
};

export const GetRouteBetweenPoints = async ({ origin, destination }) => {
  if (
    !origin ||
    !destination ||
    !Number.isFinite(Number(origin.lat)) ||
    !Number.isFinite(Number(origin.lng)) ||
    !Number.isFinite(Number(destination.lat)) ||
    !Number.isFinite(Number(destination.lng))
  ) {
    throw new AppError(400, 'Valid origin and destination coordinates are required', 'INVALID_COORDINATES');
  }

  const apiKey = getApiKey();
  try {
    const waypoints = `${Number(origin.lat)},${Number(origin.lng)}|${Number(destination.lat)},${Number(destination.lng)}`;
    const response = await geoapifyClient.get('/routing', {
      params: { waypoints, mode: 'drive', apiKey },
    });

    const feature = response.data?.features?.[0];
    const info = feature?.properties;
    if (!info || !Number.isFinite(info.distance) || !Number.isFinite(info.time)) {
      throw new AppError(404, 'No driving route found between points', 'ROUTE_NOT_FOUND');
    }

    return {
      distanceKm: Number((info.distance / 1000).toFixed(2)),
      durationMin: Math.max(1, Math.round(info.time / 60)),
      geometry: feature.geometry || {
        type: 'LineString',
        coordinates: [
          [Number(origin.lng), Number(origin.lat)],
          [Number(destination.lng), Number(destination.lat)],
        ],
      },
      origin: { lat: Number(origin.lat), lng: Number(origin.lng) },
      destination: { lat: Number(destination.lat), lng: Number(destination.lng) },
    };
  } catch (error) {
    handleGeoapifyError(error, 'Unable to compute driving route');
  }
};

export const GetLocationSuggestions = async (input) => {
  if (!input || typeof input !== 'string' || input.trim().length < 3) {
    throw new AppError(400, 'Search query must be at least 3 characters', 'INVALID_QUERY');
  }

  const apiKey = getApiKey();
  try {
    const response = await geoapifyClient.get('/geocode/autocomplete', {
      params: { text: input.trim(), limit: 6, apiKey },
    });

    const features = response.data?.features;
    if (!Array.isArray(features) || features.length === 0) {
      throw new AppError(404, 'No location suggestions found', 'SUGGESTIONS_NOT_FOUND');
    }

    return features
      .map((place) => ({
        name: place?.properties?.formatted,
        lat: place?.geometry?.coordinates?.[1],
        lng: place?.geometry?.coordinates?.[0],
      }))
      .filter((item) => item.name && Number.isFinite(item.lat) && Number.isFinite(item.lng));
  } catch (error) {
    handleGeoapifyError(error, 'Unable to fetch location suggestions');
  }
};

export const GetCaptainInRadiuis = async (
  lat,
  lng,
  radiusKm = Number(process.env.SEARCH_RADIUS_KM || 15),
  { excludeCaptainIds = [], maxAgeMs = 15 * 60 * 1000, limit = 20 } = {}
) => {
  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lng) ||
    lat < -90 ||
    lat > 90 ||
    lng < -180 ||
    lng > 180
  ) {
    throw new AppError(400, 'Invalid search coordinates', 'INVALID_COORDINATES');
  }

  const safeRadius = Number.isFinite(radiusKm) && radiusKm > 0 ? Math.min(radiusKm, 200) : 15;
  const staleCutoff = new Date(Date.now() - maxAgeMs);

  const busyCaptainIds = await RideModel.distinct('captain', {
    status: { $in: ['accepted', 'ongoing'] },
    captain: { $ne: null },
  });

  const allExcluded = [...excludeCaptainIds, ...busyCaptainIds];

  return CaptainModel.find({
    status: 'active',
    locationUpdatedAt: { $gte: staleCutoff },
    _id: { $nin: allExcluded },
    location: {
      $near: {
        $geometry: { type: 'Point', coordinates: [lng, lat] },
        $maxDistance: safeRadius * 1000,
      },
    },
  })
    .select('_id fullname vehicle socketId status locationUpdatedAt')
    .limit(limit)
    .lean();
};
