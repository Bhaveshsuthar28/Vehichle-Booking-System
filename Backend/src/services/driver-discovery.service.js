import { getStorageClient } from '../database/health/db-health.service.js';
import { pgCaptainRepository } from '../database/repositories/pg.repositories.js';
import { CaptainModel } from '../Models/captain.model.js';
import { RideModel } from '../Models/Ride.model.js';
import { recordLatency } from './metrics.service.js';
import {
  CAPTAIN_STATES,
  isValidCoordinatePair,
  normalizeVehicleType,
  removeCaptainFromAllGeo,
} from './presence.service.js';
import { getRedisClient, isRedisReady, REDIS_KEYS } from './redis.service.js';

const getLocationMaxAgeMs = () => Math.max(5000, Number(process.env.CAPTAIN_LOCATION_MAX_AGE_MS || 60_000));
const getOfferLimit = () => Math.max(1, Number(process.env.DISPATCH_OFFER_LIMIT || 10));

export const discoverEligibleCaptains = async ({
  lat,
  lng,
  vehicleType,
  passengerCount = 1,
  radiusKm = 5,
  limit = getOfferLimit(),
  excludeCaptainIds = [],
  verifyInMongo = true,
}) => {
  const startMs = performance.now();
  const normalizedType = normalizeVehicleType(vehicleType);
  if (!normalizedType || !isValidCoordinatePair(lat, lng)) {
    return { available: true, captains: [] };
  }

  if (!isRedisReady()) {
    return { available: false, captains: [] };
  }

  const redis = getRedisClient();
  const safeRadius = Number.isFinite(radiusKm) && radiusKm > 0 ? Math.min(radiusKm, 50) : 5;
  const fetchLimit = Math.max(limit * 3, 30);

  const geoResults = await redis.geosearch(
    REDIS_KEYS.geoByVehicle(normalizedType),
    'FROMLONLAT',
    lng,
    lat,
    'BYRADIUS',
    safeRadius,
    'km',
    'ASC',
    'COUNT',
    fetchLimit,
    'WITHDIST'
  );

  if (!Array.isArray(geoResults) || geoResults.length === 0) {
    await recordLatency('geo_lookup_ms', performance.now() - startMs);
    return { available: true, captains: [] };
  }

  const excludedSet = new Set((excludeCaptainIds || []).map((id) => String(id)));
  const candidates = [];

  const pipeline = redis.pipeline();
  for (const [captainId, distStr] of geoResults) {
    if (excludedSet.has(String(captainId))) continue;
    candidates.push({ captainId: String(captainId), distanceKm: Number(distStr) });
    pipeline.hgetall(REDIS_KEYS.captainPresence(captainId));
    pipeline.hgetall(REDIS_KEYS.captainLocation(captainId));
  }

  if (candidates.length === 0) {
    await recordLatency('geo_lookup_ms', performance.now() - startMs);
    return { available: true, captains: [] };
  }

  const pipeResults = await pipeline.exec();
  const now = Date.now();
  const maxAgeMs = getLocationMaxAgeMs();
  const staleIds = [];
  const redisFiltered = [];

  for (let i = 0; i < candidates.length; i += 1) {
    const candidate = candidates[i];
    const presence = pipeResults[i * 2]?.[1] || {};
    const loc = pipeResults[i * 2 + 1]?.[1] || {};

    const hasPresence = Object.keys(presence).length > 0;
    const isAvailable = presence.state === CAPTAIN_STATES.ONLINE_AVAILABLE;
    const matchesVehicle = normalizeVehicleType(presence.vehicleType) === normalizedType;
    const updatedAt = Number(loc.updatedAt);
    const isFresh = Number.isFinite(updatedAt) && now - updatedAt <= maxAgeMs;

    if (!hasPresence || !isFresh) {
      staleIds.push(candidate.captainId);
      continue;
    }

    if (!isAvailable || !matchesVehicle) {
      continue;
    }

    redisFiltered.push({
      captainId: candidate.captainId,
      distanceKm: Number(candidate.distanceKm.toFixed(2)),
      vehicleType: normalizedType,
    });
  }

  if (staleIds.length > 0) {
    await Promise.all(staleIds.map((id) => removeCaptainFromAllGeo(id)));
  }

  if (redisFiltered.length === 0 || !verifyInMongo) {
    await recordLatency('geo_lookup_ms', performance.now() - startMs);
    return { available: true, captains: redisFiltered.slice(0, limit) };
  }

  const candidateIds = redisFiltered.map((c) => c.captainId);
  const safePassengers = Math.max(1, Number(passengerCount || 1));
  let eligibleIdSet;

  if (getStorageClient() === 'postgres') {
    const eligibleRows = await pgCaptainRepository.findEligibleByIds(
      candidateIds,
      normalizedType,
      safePassengers
    );
    eligibleIdSet = new Set(eligibleRows.map((r) => String(r.public_id)));
  } else {
    const [validCaptains, busyCaptainIds] = await Promise.all([
      CaptainModel.find({
        _id: { $in: candidateIds },
        status: 'active',
        accountStatus: { $nin: ['suspended', 'deleted'] },
        'vehicle.vehicleType': normalizedType,
        'vehicle.capacity': { $gte: safePassengers },
      })
        .select('_id')
        .lean(),
      RideModel.distinct('captain', {
        captain: { $in: candidateIds },
        status: { $in: ['accepted', 'ongoing'] },
      }),
    ]);

    const validIdSet = new Set(validCaptains.map((c) => c._id.toString()));
    const busyIdSet = new Set(busyCaptainIds.map((id) => id.toString()));
    eligibleIdSet = new Set(
      candidateIds.filter((id) => validIdSet.has(id) && !busyIdSet.has(id))
    );
  }

  const finalEligible = [];
  for (const cand of redisFiltered) {
    if (!eligibleIdSet.has(cand.captainId)) {
      await removeCaptainFromAllGeo(cand.captainId);
      continue;
    }
    finalEligible.push(cand);
    if (finalEligible.length >= limit) break;
  }

  await recordLatency('geo_lookup_ms', performance.now() - startMs);
  return { available: true, captains: finalEligible };
};
