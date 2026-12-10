import { getPgPool } from '../../config/database.pg.js';
import { AppError } from '../../utils/AppError.js';

export const isValidGeoPoint = (lat, lng) =>
  typeof lat === 'number' &&
  typeof lng === 'number' &&
  Number.isFinite(lat) &&
  Number.isFinite(lng) &&
  !(lat === 0 && lng === 0) &&
  lat >= -90 &&
  lat <= 90 &&
  lng >= -180 &&
  lng <= 180;

/**
 * PostGIS durable captain discovery using SRID 4326 geography points + GiST index.
 * Strictly orders ST_MakePoint(lng, lat) to match (X=longitude, Y=latitude).
 */
export const findEligibleNearbyCaptainsPostGIS = async ({
  lat,
  lng,
  radiusKm = 5,
  vehicleType = null,
  maxAgeSeconds = 120,
  limit = 20,
} = {}) => {
  if (!isValidGeoPoint(lat, lng)) {
    throw new AppError(400, 'Valid latitude and longitude are required', 'INVALID_COORDINATES');
  }

  const safeRadiusKm = Number.isFinite(Number(radiusKm)) && Number(radiusKm) > 0
    ? Math.min(Number(radiusKm), 50)
    : 5;
  const safeMaxAge = Math.max(5, Number(maxAgeSeconds || 120));
  const safeLimit = Math.min(100, Math.max(1, Number(limit || 20)));
  const cleanVehicle =
    typeof vehicleType === 'string' && ['bike', 'auto', 'car'].includes(vehicleType.trim().toLowerCase())
      ? vehicleType.trim().toLowerCase()
      : null;

  const pool = getPgPool({ admin: false });
  const sql = `
    SELECT
      c.id AS captain_id,
      COALESCE(c.legacy_mongo_id, c.id::text) AS public_captain_id,
      v.vehicle_type,
      v.registration_number,
      v.capacity,
      ROUND((ST_Distance(cl.location, ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography) / 1000.0)::numeric, 2)::double precision AS distance_km,
      cl.updated_at
    FROM captain_locations cl
    JOIN captains c ON c.id = cl.captain_id
    JOIN users u ON u.id = c.user_id
    JOIN vehicles v ON v.captain_id = c.id
    WHERE u.account_status = 'active'
      AND u.deleted_at IS NULL
      AND c.availability_status = 'active'
      AND c.verification_status = 'verified'
      AND v.verification_status = 'verified'
      AND cl.updated_at >= NOW() - make_interval(secs => $4)
      AND ($5::varchar IS NULL OR v.vehicle_type = $5)
      AND NOT EXISTS (
        SELECT 1 FROM captain_active_rides car WHERE car.captain_id = c.id
      )
      AND ST_DWithin(
        cl.location,
        ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography,
        $3 * 1000.0
      )
    ORDER BY cl.location <-> ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography ASC
    LIMIT $6
  `;

  const res = await pool.query(sql, [
    lng, // $1 X = longitude
    lat, // $2 Y = latitude
    safeRadiusKm, // $3
    safeMaxAge, // $4
    cleanVehicle, // $5
    safeLimit, // $6
  ]);

  return res.rows;
};

export const upsertCaptainLocationPostGIS = async ({
  captainId,
  lat,
  lng,
  accuracy = null,
}) => {
  if (!captainId || !isValidGeoPoint(lat, lng)) {
    throw new AppError(400, 'Valid captainId and coordinates are required', 'INVALID_COORDINATES');
  }

  const pool = getPgPool({ admin: false });
  const res = await pool.query(
    `
    INSERT INTO captain_locations (captain_id, location, accuracy_m, updated_at)
    VALUES (
      $1,
      ST_SetSRID(ST_MakePoint($2, $3), 4326)::geography,
      $4,
      NOW()
    )
    ON CONFLICT (captain_id) DO UPDATE
      SET location = EXCLUDED.location,
          accuracy_m = EXCLUDED.accuracy_m,
          updated_at = EXCLUDED.updated_at
    RETURNING captain_id, updated_at
    `,
    [captainId, lng, lat, Number.isFinite(Number(accuracy)) ? Number(accuracy) : null]
  );

  return res.rows[0];
};

export const calculateDistanceMetersPostGIS = async ({ fromLat, fromLng, toLat, toLng }) => {
  if (!isValidGeoPoint(fromLat, fromLng) || !isValidGeoPoint(toLat, toLng)) {
    throw new AppError(400, 'Valid origin and destination coordinates are required', 'INVALID_COORDINATES');
  }
  const pool = getPgPool({ admin: false });
  const res = await pool.query(
    `
    SELECT ROUND(
      ST_Distance(
        ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography,
        ST_SetSRID(ST_MakePoint($3, $4), 4326)::geography
      )::numeric,
      2
    )::double precision AS meters
    `,
    [fromLng, fromLat, toLng, toLat]
  );
  return res.rows[0]?.meters ?? 0;
};

/**
 * Coarse snapped spatial grid aggregation for analytical queries without leaking individual Captain points.
 */
export const getCoarseAvailabilityCellsPostGIS = async ({
  lat,
  lng,
  radiusKm = 5,
  maxAgeSeconds = 120,
}) => {
  if (!isValidGeoPoint(lat, lng)) {
    throw new AppError(400, 'Valid latitude and longitude are required', 'INVALID_COORDINATES');
  }
  const pool = getPgPool({ admin: false });
  const res = await pool.query(
    `
    SELECT
      v.vehicle_type,
      ROUND(ST_Y(ST_SnapToGrid(cl.location::geometry, 0.005))::numeric, 4)::double precision AS cell_lat,
      ROUND(ST_X(ST_SnapToGrid(cl.location::geometry, 0.005))::numeric, 4)::double precision AS cell_lng,
      count(*)::int AS captain_count
    FROM captain_locations cl
    JOIN captains c ON c.id = cl.captain_id
    JOIN users u ON u.id = c.user_id
    JOIN vehicles v ON v.captain_id = c.id
    WHERE u.account_status = 'active'
      AND u.deleted_at IS NULL
      AND c.availability_status = 'active'
      AND c.verification_status = 'verified'
      AND cl.updated_at >= NOW() - make_interval(secs => $4)
      AND NOT EXISTS (SELECT 1 FROM captain_active_rides car WHERE car.captain_id = c.id)
      AND ST_DWithin(
        cl.location,
        ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography,
        $3 * 1000.0
      )
    GROUP BY v.vehicle_type, ST_SnapToGrid(cl.location::geometry, 0.005)
    ORDER BY captain_count DESC
    `,
    [lng, lat, Math.min(25, Math.max(0.5, Number(radiusKm || 5))), Math.max(5, Number(maxAgeSeconds || 120))]
  );
  return res.rows;
};
