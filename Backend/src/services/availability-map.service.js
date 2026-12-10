import { AppError } from '../utils/AppError.js';
import { incrementMetric, recordLatency } from './metrics.service.js';
import {
  CAPTAIN_STATES,
  isValidCoordinatePair,
  removeCaptainFromAllGeo,
} from './presence.service.js';
import { getRedisClient, isRedisReady, REDIS_KEYS } from './redis.service.js';

const VEHICLE_TYPES = ['bike', 'auto', 'car'];
const CELL_STEP = 0.005; // ~550m coarse grid cell to protect exact Captain coordinates
const getLocationMaxAgeMs = () => Math.max(5000, Number(process.env.CAPTAIN_LOCATION_MAX_AGE_MS || 60_000));

const quantizeCell = (lat, lng) => ({
  lat: Number((Math.round(lat / CELL_STEP) * CELL_STEP).toFixed(4)),
  lng: Number((Math.round(lng / CELL_STEP) * CELL_STEP).toFixed(4)),
});

export const getNearbyAvailability = async ({ lat, lng, radiusKm = 5 }) => {
  const startMs = performance.now();

  if (!isValidCoordinatePair(lat, lng)) {
    throw new AppError(400, 'Valid latitude and longitude are required', 'INVALID_COORDINATES');
  }

  const safeRadius = Number.isFinite(radiusKm) && radiusKm > 0 ? Math.min(radiusKm, 25) : 5;
  await incrementMetric('availability_queries', 1);

  if (!isRedisReady()) {
    return {
      available: false,
      stale: true,
      radiusKm: safeRadius,
      counts: { bike: 0, auto: 0, car: 0 },
      cells: [],
      timestamp: new Date().toISOString(),
      reason: 'Live availability service is temporarily unavailable',
    };
  }

  const redis = getRedisClient();
  const counts = { bike: 0, auto: 0, car: 0 };
  const cellMap = new Map();
  const staleIds = [];
  const now = Date.now();
  const maxAgeMs = getLocationMaxAgeMs();

  for (const type of VEHICLE_TYPES) {
    const geoResults = await redis.geosearch(
      REDIS_KEYS.geoByVehicle(type),
      'FROMLONLAT',
      lng,
      lat,
      'BYRADIUS',
      safeRadius,
      'km',
      'ASC',
      'COUNT',
      100,
      'WITHCOORD'
    );

    if (!Array.isArray(geoResults) || geoResults.length === 0) continue;

    const pipeline = redis.pipeline();
    for (const [captainId] of geoResults) {
      pipeline.hgetall(REDIS_KEYS.captainPresence(captainId));
      pipeline.hgetall(REDIS_KEYS.captainLocation(captainId));
    }
    const pipeRes = await pipeline.exec();

    for (let i = 0; i < geoResults.length; i += 1) {
      const [captainId, coordPair] = geoResults[i];
      const presence = pipeRes[i * 2]?.[1] || {};
      const loc = pipeRes[i * 2 + 1]?.[1] || {};

      const updatedAt = Number(loc.updatedAt);
      const isFresh = Number.isFinite(updatedAt) && now - updatedAt <= maxAgeMs;
      const isAvailable = presence.state === CAPTAIN_STATES.ONLINE_AVAILABLE;

      if (Object.keys(presence).length === 0 || !isFresh) {
        staleIds.push(String(captainId));
        continue;
      }

      if (!isAvailable || presence.vehicleType !== type) continue;

      counts[type] += 1;

      const capLng = Number(coordPair?.[0]);
      const capLat = Number(coordPair?.[1]);
      if (Number.isFinite(capLat) && Number.isFinite(capLng)) {
        const cell = quantizeCell(capLat, capLng);
        const cellKey = `${type}:${cell.lat}:${cell.lng}`;
        const existingCell = cellMap.get(cellKey);
        if (existingCell) {
          existingCell.count += 1;
        } else {
          cellMap.set(cellKey, {
            vehicleType: type,
            lat: cell.lat,
            lng: cell.lng,
            count: 1,
          });
        }
      }
    }
  }

  if (staleIds.length > 0) {
    await Promise.all(staleIds.map((id) => removeCaptainFromAllGeo(id)));
  }

  await recordLatency('availability_ms', performance.now() - startMs);

  return {
    available: true,
    stale: false,
    radiusKm: safeRadius,
    counts,
    cells: Array.from(cellMap.values()),
    timestamp: new Date().toISOString(),
  };
};
