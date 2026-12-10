import { getPgPool, withPgTransaction } from '../config/database.pg.js';
import { getCanonicalVehicleCapacity, SUPPORTED_VEHICLE_TYPES } from '../config/vehicle.config.js';
import { getStorageClient } from '../database/health/db-health.service.js';
import { FareQuoteModel } from '../Models/FareQuote.model.js';
import { GetDistanceTime } from './maps.service.js';
import { getRedisClient, isRedisReady, REDIS_KEYS } from './redis.service.js';
import { AppError } from '../utils/AppError.js';

export const FARE_QUOTE_TTL_MINUTES = 5;

const buildRates = ({ bike, auto, car }) => ({
  bike: {
    baseFarePaise: bike[0],
    perKmPaise: bike[1],
    perMinPaise: bike[2],
    minimumFarePaise: bike[3],
    freeWaitMinutes: 3,
    waitingPerMinPaise: 100,
    cancellationAfterAcceptPaise: 1000,
    cancellationAfterArrivalPaise: 2000,
    platformFeePaise: 200,
    gstBps: 500,
    maxDemandMultiplierBps: 15000,
  },
  auto: {
    baseFarePaise: auto[0],
    perKmPaise: auto[1],
    perMinPaise: auto[2],
    minimumFarePaise: auto[3],
    freeWaitMinutes: 3,
    waitingPerMinPaise: 150,
    cancellationAfterAcceptPaise: 1500,
    cancellationAfterArrivalPaise: 2500,
    platformFeePaise: 300,
    gstBps: 500,
    maxDemandMultiplierBps: 15000,
  },
  car: {
    baseFarePaise: car[0],
    perKmPaise: car[1],
    perMinPaise: car[2],
    minimumFarePaise: car[3],
    freeWaitMinutes: 3,
    waitingPerMinPaise: 250,
    cancellationAfterAcceptPaise: 2500,
    cancellationAfterArrivalPaise: 4500,
    platformFeePaise: 500,
    gstBps: 500,
    maxDemandMultiplierBps: 15000,
  },
});

/**
 * Configurable development pricing defaults for Indian cities (in integer paise).
 * Values are labelled configurable baselines for development, adjustable in city_pricing_profiles.
 */
export const DEFAULT_CITY_PRICING_PROFILES = Object.freeze({
  VADODARA: {
    cityCode: 'VADODARA',
    cityName: 'Vadodara',
    stateName: 'Gujarat',
    centerLat: 22.3072,
    centerLng: 73.1812,
    serviceRadiusKm: 28,
    configVersion: 1,
    isDevelopmentExample: true,
    vehicles: buildRates({
      bike: [1500, 600, 100, 2200],
      auto: [2500, 1100, 150, 3200],
      car: [4500, 1600, 200, 6000],
    }),
  },
  AHMEDABAD: {
    cityCode: 'AHMEDABAD',
    cityName: 'Ahmedabad',
    stateName: 'Gujarat',
    centerLat: 23.0225,
    centerLng: 72.5714,
    serviceRadiusKm: 35,
    configVersion: 1,
    isDevelopmentExample: true,
    vehicles: buildRates({
      bike: [1800, 650, 100, 2500],
      auto: [2800, 1200, 150, 3500],
      car: [5000, 1700, 220, 6500],
    }),
  },
  MUMBAI: {
    cityCode: 'MUMBAI',
    cityName: 'Mumbai',
    stateName: 'Maharashtra',
    centerLat: 19.076,
    centerLng: 72.8777,
    serviceRadiusKm: 42,
    configVersion: 1,
    isDevelopmentExample: true,
    vehicles: buildRates({
      bike: [2000, 750, 125, 2800],
      auto: [2600, 1500, 200, 3500],
      car: [5500, 2100, 280, 7500],
    }),
  },
  DELHI: {
    cityCode: 'DELHI',
    cityName: 'Delhi NCR',
    stateName: 'Delhi',
    centerLat: 28.6139,
    centerLng: 77.209,
    serviceRadiusKm: 45,
    configVersion: 1,
    isDevelopmentExample: true,
    vehicles: buildRates({
      bike: [2000, 700, 120, 2600],
      auto: [3000, 1150, 180, 3800],
      car: [5000, 1900, 250, 7000],
    }),
  },
  BENGALURU: {
    cityCode: 'BENGALURU',
    cityName: 'Bengaluru',
    stateName: 'Karnataka',
    centerLat: 12.9716,
    centerLng: 77.5946,
    serviceRadiusKm: 40,
    configVersion: 1,
    isDevelopmentExample: true,
    vehicles: buildRates({
      bike: [2000, 750, 150, 2800],
      auto: [3000, 1400, 200, 4000],
      car: [5500, 2000, 280, 7500],
    }),
  },
  JAIPUR: {
    cityCode: 'JAIPUR',
    cityName: 'Jaipur',
    stateName: 'Rajasthan',
    centerLat: 26.9124,
    centerLng: 75.7873,
    serviceRadiusKm: 32,
    configVersion: 1,
    isDevelopmentExample: true,
    vehicles: buildRates({
      bike: [1500, 600, 100, 2200],
      auto: [2500, 1100, 150, 3200],
      car: [4500, 1650, 200, 6000],
    }),
  },
  HYDERABAD: {
    cityCode: 'HYDERABAD',
    cityName: 'Hyderabad',
    stateName: 'Telangana',
    centerLat: 17.385,
    centerLng: 78.4867,
    serviceRadiusKm: 38,
    configVersion: 1,
    isDevelopmentExample: true,
    vehicles: buildRates({
      bike: [1800, 700, 120, 2500],
      auto: [2800, 1300, 175, 3600],
      car: [5000, 1850, 240, 6800],
    }),
  },
  PUNE: {
    cityCode: 'PUNE',
    cityName: 'Pune',
    stateName: 'Maharashtra',
    centerLat: 18.5204,
    centerLng: 73.8567,
    serviceRadiusKm: 35,
    configVersion: 1,
    isDevelopmentExample: true,
    vehicles: buildRates({
      bike: [1800, 700, 120, 2500],
      auto: [2600, 1400, 180, 3500],
      car: [5000, 1800, 240, 6500],
    }),
  },
  DEFAULT: {
    cityCode: 'DEFAULT',
    cityName: 'Standard India Baseline',
    stateName: 'All-India Configurable Default',
    centerLat: null,
    centerLng: null,
    serviceRadiusKm: null,
    configVersion: 1,
    isDevelopmentExample: true,
    vehicles: buildRates({
      bike: [1800, 650, 110, 2500],
      auto: [2600, 1200, 160, 3500],
      car: [4800, 1700, 220, 6500],
    }),
  },
});

let cachedCityProfiles = null;
let cacheExpiresAt = 0;

export const resetFareConfigCacheForTests = () => {
  cachedCityProfiles = null;
  cacheExpiresAt = 0;
};

const haversineDistanceKm = (lat1, lng1, lat2, lng2) => {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
};

export const ensureCityPricingProfilesSeeded = async () => {
  if (getStorageClient() !== 'postgres') return;
  const pool = getPgPool({ admin: false });
  const existing = await pool.query(`SELECT count(*)::int AS c FROM city_pricing_profiles`);
  if (Number(existing.rows[0]?.c || 0) >= Object.keys(DEFAULT_CITY_PRICING_PROFILES).length) {
    return;
  }

  for (const profile of Object.values(DEFAULT_CITY_PRICING_PROFILES)) {
    await pool.query(
      `
      INSERT INTO city_pricing_profiles (
        city_code, city_name, state_name, center_lat, center_lng,
        service_radius_km, config_version, config, is_active
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, TRUE)
      ON CONFLICT (city_code) DO NOTHING
      `,
      [
        profile.cityCode,
        profile.cityName,
        profile.stateName,
        profile.centerLat,
        profile.centerLng,
        profile.serviceRadiusKm ?? 0,
        profile.configVersion,
        JSON.stringify({
          isDevelopmentExample: profile.isDevelopmentExample,
          vehicles: profile.vehicles,
        }),
      ]
    );
  }
};

export const getActiveCityProfiles = async () => {
  if (cachedCityProfiles && Date.now() < cacheExpiresAt) {
    return cachedCityProfiles;
  }

  if (getStorageClient() !== 'postgres') {
    cachedCityProfiles = DEFAULT_CITY_PRICING_PROFILES;
    cacheExpiresAt = Date.now() + 30_000;
    return cachedCityProfiles;
  }

  try {
    await ensureCityPricingProfilesSeeded();
    const res = await getPgPool({ admin: false }).query(
      `
      SELECT city_code, city_name, state_name, center_lat, center_lng,
             service_radius_km, config_version, config, effective_from, updated_at
      FROM city_pricing_profiles
      WHERE is_active = TRUE
      `
    );
    const map = {};
    for (const row of res.rows) {
      map[row.city_code] = {
        cityCode: row.city_code,
        cityName: row.city_name,
        stateName: row.state_name,
        centerLat: row.center_lat != null ? Number(row.center_lat) : null,
        centerLng: row.center_lng != null ? Number(row.center_lng) : null,
        serviceRadiusKm: row.service_radius_km != null ? Number(row.service_radius_km) : null,
        configVersion: Number(row.config_version || 1),
        effectiveFrom: row.effective_from,
        isDevelopmentExample: Boolean(row.config?.isDevelopmentExample),
        vehicles: row.config?.vehicles || DEFAULT_CITY_PRICING_PROFILES.DEFAULT.vehicles,
      };
    }
    cachedCityProfiles = Object.keys(map).length > 0 ? map : DEFAULT_CITY_PRICING_PROFILES;
    cacheExpiresAt = Date.now() + 30_000;
    return cachedCityProfiles;
  } catch {
    return DEFAULT_CITY_PRICING_PROFILES;
  }
};

export const resolveCityProfileForLocation = async ({ lat, lng, pickupText = '' }) => {
  const profiles = await getActiveCityProfiles();
  const cleanText = String(pickupText || '').toLowerCase();

  // 1. Geo-distance matching against city service-area polygons/radii
  if (Number.isFinite(lat) && Number.isFinite(lng)) {
    let best = null;
    let bestDist = Infinity;
    for (const prof of Object.values(profiles)) {
      if (prof.cityCode === 'DEFAULT' || prof.centerLat == null || prof.centerLng == null) continue;
      const dist = haversineDistanceKm(lat, lng, prof.centerLat, prof.centerLng);
      const radius = Number(prof.serviceRadiusKm || 35);
      if (dist <= radius && dist < bestDist) {
        best = prof;
        bestDist = dist;
      }
    }
    if (best) return best;
  }

  // 2. Explicit city name match fallback when address text clearly specifies a supported city
  for (const prof of Object.values(profiles)) {
    if (prof.cityCode === 'DEFAULT') continue;
    if (cleanText.includes(prof.cityName.toLowerCase()) || cleanText.includes(prof.cityCode.toLowerCase())) {
      return prof;
    }
  }

  // 3. Configurable default profile (unless strict city-only mode disables fallback)
  if (String(process.env.ALLOW_DEFAULT_CITY_PRICING || 'true').toLowerCase() === 'false') {
    throw new AppError(
      422,
      'Fare estimation is currently unavailable for this service area.',
      'PRICING_UNAVAILABLE'
    );
  }
  if (!profiles.DEFAULT) {
    throw new AppError(
      422,
      'Fare estimation is currently unavailable for this service area.',
      'PRICING_UNAVAILABLE'
    );
  }
  return profiles.DEFAULT;
};

/**
 * Pure integer-paise calculation for a single vehicle category.
 * Uses real Redis supply count when dynamic demand is explicitly enabled; never invents counts.
 */
export const computeSingleVehicleFarePaise = ({
  profile,
  vehicleType,
  distanceKm,
  durationMin,
  waitingMinutes = 0,
  tollPaise = 0,
  parkingPaise = 0,
  demandMultiplierBps = 10000,
}) => {
  const rates = profile.vehicles?.[vehicleType];
  if (!rates) {
    throw new AppError(422, `Pricing is unavailable for ${vehicleType} in ${profile.cityName}`, 'PRICING_UNAVAILABLE');
  }

  const maxBps = Math.max(10000, Number(rates.maxDemandMultiplierBps || 15000));
  const boundedDemandBps = Math.min(maxBps, Math.max(10000, Math.round(demandMultiplierBps)));

  const baseFarePaise = Math.round(rates.baseFarePaise);
  const distanceMeters = Math.max(0, Math.round(Number(distanceKm) * 1000));
  const distanceFarePaise = Math.round((distanceMeters * rates.perKmPaise) / 1000);
  const timeFarePaise = Math.round(Math.max(0, Number(durationMin)) * rates.perMinPaise);
  const minimumFarePaise = Math.round(rates.minimumFarePaise);

  const preliminaryPaise = baseFarePaise + distanceFarePaise + timeFarePaise;
  const tripCorePaise = Math.max(minimumFarePaise, preliminaryPaise);
  const minimumApplied = preliminaryPaise < minimumFarePaise;

  const demandAdjustmentPaise = Math.round((tripCorePaise * (boundedDemandBps - 10000)) / 10000);

  const billableWaitMinutes = Math.max(0, Math.floor(Number(waitingMinutes || 0)) - Number(rates.freeWaitMinutes || 3));
  const waitingChargePaise = billableWaitMinutes * Number(rates.waitingPerMinPaise || 0);
  const cleanTollPaise = Math.max(0, Math.round(Number(tollPaise || 0)));
  const cleanParkingPaise = Math.max(0, Math.round(Number(parkingPaise || 0)));
  const extrasPaise = waitingChargePaise + cleanTollPaise + cleanParkingPaise;

  const platformFeePaise = Math.round(rates.platformFeePaise || 0);
  const taxablePaise = tripCorePaise + demandAdjustmentPaise + platformFeePaise;
  const taxPaise = Math.round((taxablePaise * Number(rates.gstBps || 0)) / 10000);

  const finalFarePaise = tripCorePaise + demandAdjustmentPaise + extrasPaise + platformFeePaise + taxPaise;
  const finalFareInr = Math.round(finalFarePaise / 100);

  return {
    currency: 'INR',
    cityCode: profile.cityCode,
    cityName: profile.cityName,
    configVersion: profile.configVersion,
    isDevelopmentExample: profile.isDevelopmentExample,
    vehicleType,
    distanceKm: Number(distanceKm),
    durationMin: Number(durationMin),
    baseFarePaise,
    distanceFarePaise,
    timeFarePaise,
    minimumFarePaise,
    minimumApplied,
    demandMultiplier: Number((boundedDemandBps / 10000).toFixed(2)),
    demandAdjustmentPaise,
    waitingChargePaise,
    tollPaise: cleanTollPaise,
    parkingPaise: cleanParkingPaise,
    platformFeePaise,
    gstPercent: Number(((rates.gstBps || 0) / 100).toFixed(2)),
    taxPaise,
    finalFarePaise,
    finalFareInr,
    cancellationPolicy: {
      beforeAcceptancePaise: 0,
      afterAcceptancePaise: Number(rates.cancellationAfterAcceptPaise || 0),
      afterArrivalPaise: Number(rates.cancellationAfterArrivalPaise || 0),
    },
  };
};

const computeBoundedSupplyDemandBps = async ({ lat, lng, vehicleType, maxBps }) => {
  if (String(process.env.ENABLE_DYNAMIC_DEMAND || 'false').toLowerCase() !== 'true') {
    return 10000;
  }
  if (!isRedisReady() || !Number.isFinite(lat) || !Number.isFinite(lng)) {
    return 10000;
  }
  try {
    const nearby = await getRedisClient().geosearch(
      REDIS_KEYS.geoByVehicle(vehicleType),
      'FROMLONLAT',
      lng,
      lat,
      'BYRADIUS',
      5,
      'km',
      'COUNT',
      25
    );
    const supply = Array.isArray(nearby) ? nearby.length : 0;
    if (supply >= 3) return 10000;
    if (supply === 2) return Math.min(maxBps, 11000);
    if (supply === 1) return Math.min(maxBps, 12000);
    return Math.min(maxBps, 13000);
  } catch {
    return 10000;
  }
};

export const generateServerFareEstimates = async ({
  passengerId = null,
  pickup,
  destination,
  passengerCount = 1,
  tollPaise = 0,
  parkingPaise = 0,
  persistQuotes = true,
  onlyVehicleType = null,
}) => {
  if (!pickup || !destination) {
    throw new AppError(400, 'Pickup and destination are required', 'MISSING_LOCATIONS');
  }
  if (pickup.trim().toLowerCase() === destination.trim().toLowerCase()) {
    throw new AppError(400, 'Pickup and destination cannot be the same location', 'IDENTICAL_LOCATIONS');
  }

  const paxCount = Number(passengerCount || 1);
  if (!Number.isInteger(paxCount) || paxCount < 1 || paxCount > 4) {
    throw new AppError(400, 'Passenger count must be between 1 and 4', 'INVALID_PASSENGER_COUNT');
  }

  const routeInfo = await GetDistanceTime(pickup, destination);
  const cityProfile = await resolveCityProfileForLocation({
    lat: routeInfo.originCoords?.lat,
    lng: routeInfo.originCoords?.lng,
    pickupText: pickup,
  });

  const expiresAt = new Date(Date.now() + FARE_QUOTE_TTL_MINUTES * 60_000);
  const quotes = {};
  const fares = {};
  const usePg = getStorageClient() === 'postgres';

  const vehicleList =
    onlyVehicleType && SUPPORTED_VEHICLE_TYPES.includes(onlyVehicleType)
      ? [onlyVehicleType]
      : SUPPORTED_VEHICLE_TYPES;

  for (const vType of vehicleList) {
    const cap = getCanonicalVehicleCapacity(vType);
    const eligibleForPassengers = paxCount <= cap;
    const rates = cityProfile.vehicles?.[vType];
    if (!rates) continue;

    const demandBps = await computeBoundedSupplyDemandBps({
      lat: routeInfo.originCoords?.lat,
      lng: routeInfo.originCoords?.lng,
      vehicleType: vType,
      maxBps: rates.maxDemandMultiplierBps || 15000,
    });

    const breakdown = computeSingleVehicleFarePaise({
      profile: cityProfile,
      vehicleType: vType,
      distanceKm: routeInfo.distance,
      durationMin: routeInfo.time,
      tollPaise,
      parkingPaise,
      demandMultiplierBps: demandBps,
    });

    let quoteId = null;
    if (persistQuotes && passengerId && eligibleForPassengers) {
      if (usePg) {
        const ins = await getPgPool({ admin: false }).query(
          `
          INSERT INTO fare_quotes (
            passenger_id, city_code, config_version, vehicle_type, passenger_count,
            pickup_address, destination_address, pickup_lat, pickup_lng, dest_lat, dest_lng,
            distance_km, duration_min, currency, breakdown, final_fare_paise, expires_at
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 'INR', $14::jsonb, $15, $16)
          RETURNING id
          `,
          [
            String(passengerId),
            cityProfile.cityCode,
            cityProfile.configVersion,
            vType,
            paxCount,
            pickup.trim(),
            destination.trim(),
            routeInfo.originCoords?.lat ?? null,
            routeInfo.originCoords?.lng ?? null,
            routeInfo.destinationCoords?.lat ?? null,
            routeInfo.destinationCoords?.lng ?? null,
            routeInfo.distance,
            routeInfo.time,
            JSON.stringify(breakdown),
            breakdown.finalFarePaise,
            expiresAt,
          ]
        );
        quoteId = ins.rows[0].id;
      } else {
        const doc = await FareQuoteModel.create({
          passenger_id: String(passengerId),
          city_code: cityProfile.cityCode,
          config_version: cityProfile.configVersion,
          vehicle_type: vType,
          passenger_count: paxCount,
          pickup_address: pickup.trim(),
          destination_address: destination.trim(),
          pickup_coords: routeInfo.originCoords,
          dest_coords: routeInfo.destinationCoords,
          distance_km: routeInfo.distance,
          duration_min: routeInfo.time,
          currency: 'INR',
          breakdown,
          final_fare_paise: breakdown.finalFarePaise,
          expires_at: expiresAt,
        });
        quoteId = doc._id.toString();
      }
    }

    fares[vType] = breakdown.finalFareInr;
    quotes[vType] = {
      quoteId,
      expiresAt: expiresAt.toISOString(),
      maxCapacity: cap,
      eligibleForPassengers,
      ...breakdown,
    };
  }

  return {
    fares,
    quotes,
    city: {
      cityCode: cityProfile.cityCode,
      cityName: cityProfile.cityName,
      stateName: cityProfile.stateName,
      configVersion: cityProfile.configVersion,
      isDevelopmentExample: cityProfile.isDevelopmentExample,
    },
    passengerCount: paxCount,
    distance: routeInfo.distance,
    time: routeInfo.time,
    originCoords: routeInfo.originCoords,
    destinationCoords: routeInfo.destinationCoords,
  };
};

export const consumeAndValidateFareQuote = async ({
  quoteId,
  passengerId,
  vehicleType,
  passengerCount,
  pickup,
  destination,
}) => {
  const now = new Date();
  const usePg = getStorageClient() === 'postgres';

  if (usePg) {
    return withPgTransaction(async (client) => {
      const qRes = await client.query(`SELECT * FROM fare_quotes WHERE id = $1 FOR UPDATE`, [quoteId]);
      const quote = qRes.rows[0];
      if (!quote) {
        throw new AppError(400, 'Fare quote not found. Please request a fresh estimate.', 'FARE_QUOTE_NOT_FOUND');
      }
      if (String(quote.passenger_id) !== String(passengerId)) {
        throw new AppError(403, 'Fare quote does not belong to this account.', 'FARE_QUOTE_FORBIDDEN');
      }
      if (quote.consumed_at) {
        throw new AppError(409, 'Fare quote has already been used.', 'FARE_QUOTE_CONSUMED');
      }
      if (new Date(quote.expires_at).getTime() <= now.getTime()) {
        throw new AppError(400, 'Fare quote has expired. Please refresh your fare estimate.', 'FARE_QUOTE_EXPIRED');
      }
      if (
        quote.vehicle_type !== vehicleType ||
        Number(quote.passenger_count) !== Number(passengerCount) ||
        quote.pickup_address.trim().toLowerCase() !== pickup.trim().toLowerCase() ||
        quote.destination_address.trim().toLowerCase() !== destination.trim().toLowerCase()
      ) {
        throw new AppError(400, 'Booking parameters do not match the issued fare quote.', 'FARE_QUOTE_MISMATCH');
      }

      await client.query(`UPDATE fare_quotes SET consumed_at = $2 WHERE id = $1`, [quoteId, now]);
      return {
        fareQuoteId: quote.id,
        cityCode: quote.city_code,
        configVersion: Number(quote.config_version),
        fareInr: Math.round(Number(quote.final_fare_paise) / 100),
        breakdown: quote.breakdown,
        distance: Number(quote.distance_km),
        time: Number(quote.duration_min),
        originCoords:
          quote.pickup_lat != null ? { lat: Number(quote.pickup_lat), lng: Number(quote.pickup_lng) } : null,
        destinationCoords:
          quote.dest_lat != null ? { lat: Number(quote.dest_lat), lng: Number(quote.dest_lng) } : null,
      };
    });
  }

  const quote = await FareQuoteModel.findOne({ _id: quoteId }).lean();
  if (!quote) {
    throw new AppError(400, 'Fare quote not found. Please request a fresh estimate.', 'FARE_QUOTE_NOT_FOUND');
  }
  if (String(quote.passenger_id) !== String(passengerId)) {
    throw new AppError(403, 'Fare quote does not belong to this account.', 'FARE_QUOTE_FORBIDDEN');
  }
  if (quote.consumed_at) {
    throw new AppError(409, 'Fare quote has already been used.', 'FARE_QUOTE_CONSUMED');
  }
  if (new Date(quote.expires_at).getTime() <= now.getTime()) {
    throw new AppError(400, 'Fare quote has expired. Please refresh your fare estimate.', 'FARE_QUOTE_EXPIRED');
  }
  if (
    quote.vehicle_type !== vehicleType ||
    Number(quote.passenger_count) !== Number(passengerCount) ||
    quote.pickup_address.trim().toLowerCase() !== pickup.trim().toLowerCase() ||
    quote.destination_address.trim().toLowerCase() !== destination.trim().toLowerCase()
  ) {
    throw new AppError(400, 'Booking parameters do not match the issued fare quote.', 'FARE_QUOTE_MISMATCH');
  }

  const consumed = await FareQuoteModel.findOneAndUpdate(
    { _id: quoteId, consumed_at: null },
    { $set: { consumed_at: now } },
    { new: false }
  ).lean();
  if (!consumed) {
    throw new AppError(409, 'Fare quote has already been used.', 'FARE_QUOTE_CONSUMED');
  }

  return {
    fareQuoteId: String(quote._id),
    cityCode: quote.city_code,
    configVersion: Number(quote.config_version),
    fareInr: Math.round(Number(quote.final_fare_paise) / 100),
    breakdown: quote.breakdown,
    distance: Number(quote.distance_km),
    time: Number(quote.duration_min),
    originCoords: quote.pickup_coords || null,
    destinationCoords: quote.dest_coords || null,
  };
};

export const calculateCancellationFeeForRide = async ({ ride, actorRole }) => {
  if (!ride || ride.status === 'pending' || actorRole === 'captain') {
    return 0;
  }
  const profiles = await getActiveCityProfiles();
  const profile = profiles[ride.cityCode || 'DEFAULT'] || DEFAULT_CITY_PRICING_PROFILES.DEFAULT;
  const rates = profile.vehicles?.[ride.vehicleType];
  if (!rates) return 0;

  if (ride.arrivedAt) {
    return Number(rates.cancellationAfterArrivalPaise || 0);
  }
  if (ride.status === 'accepted' && ride.acceptedAt) {
    const elapsedSec = (Date.now() - new Date(ride.acceptedAt).getTime()) / 1000;
    if (elapsedSec > 180) {
      return Number(rates.cancellationAfterAcceptPaise || 0);
    }
  }
  return 0;
};
