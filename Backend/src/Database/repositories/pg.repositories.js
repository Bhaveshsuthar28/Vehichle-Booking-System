import { createHash, randomUUID } from 'node:crypto';
import { getPgPool, withPgTransaction } from '../../config/database.pg.js';
import { getCanonicalVehicleCapacity } from '../../config/vehicle.config.js';
import {
  assertValidIndianPlateOrThrow,
  normalizeVehicleRegistration,
  OFFICIAL_VERIFICATION_STATUS,
  VALIDATION_LEVELS,
} from '../../services/vehicleValidation.service.js';
import { AppError } from '../../utils/AppError.js';
import { isValidGeoPoint } from './postgis-spatial.service.js';

export const UUID_REGEX = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
export const MONGO_ID_REGEX = /^[0-9a-fA-F]{24}$/;
export const ENTITY_ID_REGEX = /^(?:[0-9a-fA-F]{24}|[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$/;

export const isUuid = (val) => typeof val === 'string' && UUID_REGEX.test(val.trim());
export const isMongoId = (val) => typeof val === 'string' && MONGO_ID_REGEX.test(val.trim());
export const sha256Hex = (val) => createHash('sha256').update(String(val)).digest('hex');

const formatPassengerRow = (row, { includePassword = false } = {}) => {
  if (!row) return null;
  const out = {
    _id: row.legacy_mongo_id || row.passenger_id,
    id: row.passenger_id,
    userId: row.user_id,
    fullname: {
      firstname: row.first_name,
      ...(row.last_name ? { lastname: row.last_name } : {}),
    },
    email: row.email,
    ...(row.phone ? { phone: row.phone } : {}),
    emailVerified: true,
    accountStatus: row.account_status || 'active',
    tokenVersion: Number(row.token_version || 0),
    socketId: row.socket_id || null,
    role: row.role || 'user',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
  if (includePassword) {
    out.password = row.password_hash;
  }
  return out;
};

const formatCaptainRow = (row, { includePassword = false } = {}) => {
  if (!row) return null;
  const out = {
    _id: row.legacy_mongo_id || row.captain_id,
    id: row.captain_id,
    userId: row.user_id,
    fullname: {
      firstname: row.first_name,
      ...(row.last_name ? { lastname: row.last_name } : {}),
    },
    email: row.email,
    ...(row.phone ? { phone: row.phone } : {}),
    emailVerified: true,
    identityVerificationStatus: 'pending',
    accountStatus: row.account_status || 'active',
    tokenVersion: Number(row.token_version || 0),
    status: row.availability_status || 'inactive',
    verificationStatus: row.verification_status || 'verified',
    socketId: row.socket_id || null,
    vehicle: {
      color: row.color,
      plate: row.registration_number,
      normalizedPlate: row.normalized_plate || normalizeVehicleRegistration(row.registration_number),
      registrationFormat: row.registration_format || 'STANDARD',
      stateCode: row.state_code || null,
      rtoCode: row.rto_code || null,
      validationLevel: row.validation_level || VALIDATION_LEVELS.STRUCTURAL_VALIDATED,
      officialVerificationStatus:
        row.official_verification_status || OFFICIAL_VERIFICATION_STATUS.PENDING,
      externalVerificationRef: row.external_verification_ref || null,
      verifiedAt: row.verified_at || null,
      capacity: Number(row.capacity),
      vehicleType: row.vehicle_type,
    },
    ...(row.cap_lng != null && row.cap_lat != null
      ? {
          location: {
            type: 'Point',
            coordinates: [Number(row.cap_lng), Number(row.cap_lat)],
          },
          locationUpdatedAt: row.location_updated_at || null,
        }
      : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
  if (includePassword) {
    out.password = row.password_hash;
  }
  return out;
};

const formatRideRow = (row, { includeOtp = false } = {}) => {
  if (!row) return null;
  const out = {
    _id: row.legacy_mongo_id || row.id,
    id: row.id,
    user: row.passenger_first_name
      ? {
          _id: row.passenger_public_id || row.passenger_id,
          fullname: {
            firstname: row.passenger_first_name,
            ...(row.passenger_last_name ? { lastname: row.passenger_last_name } : {}),
          },
          ...(row.passenger_email ? { email: row.passenger_email } : {}),
        }
      : row.passenger_public_id || row.passenger_id,
    captain: row.captain_first_name
      ? {
          _id: row.captain_public_id || row.captain_id,
          fullname: {
            firstname: row.captain_first_name,
            ...(row.captain_last_name ? { lastname: row.captain_last_name } : {}),
          },
          status: row.captain_status,
          vehicle: {
            color: row.vehicle_color,
            plate: row.vehicle_plate,
            capacity: Number(row.vehicle_capacity),
            vehicleType: row.captain_vehicle_type || row.vehicle_type,
          },
        }
      : row.captain_public_id || row.captain_id || null,
    pickup: row.pickup_address,
    destination: row.destination_address,
    ...(row.pickup_lat != null && row.pickup_lng != null
      ? { pickupCoords: { lat: Number(row.pickup_lat), lng: Number(row.pickup_lng) } }
      : {}),
    ...(row.dest_lat != null && row.dest_lng != null
      ? { destinationCoords: { lat: Number(row.dest_lat), lng: Number(row.dest_lng) } }
      : {}),
    vehicleType: row.vehicle_type,
    passengerCount: Number(row.passenger_count || 1),
    fare: Number(row.fare_amount),
    currency: row.currency || 'INR',
    ...(row.fare_quote_id ? { fareQuoteId: row.fare_quote_id } : {}),
    ...(row.pricing_version != null ? { pricingVersion: Number(row.pricing_version) } : {}),
    ...(row.city_code ? { cityCode: row.city_code } : {}),
    ...(row.fare_breakdown ? { fareBreakdown: row.fare_breakdown } : {}),
    waitingChargePaise: Number(row.waiting_charge_paise || 0),
    cancellationFeePaise: Number(row.cancellation_fee_paise || 0),
    distance: row.distance_meters != null ? Number(row.distance_meters) : undefined,
    durations: row.duration_seconds != null ? Number(row.duration_seconds) : undefined,
    status: row.status,
    cancelledBy: row.cancelled_by || undefined,
    cancellationReason: row.cancellation_reason || undefined,
    arrivedAt: row.arrived_at || undefined,
    acceptedAt: row.accepted_at || undefined,
    startedAt: row.started_at || undefined,
    completedAt: row.completed_at || undefined,
    cancelledAt: row.cancelled_at || undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
  if (includeOtp && row.otp_code) {
    out.otp = row.otp_code;
  }
  return out;
};

const resolveEntityWhere = (colUuid, colLegacy, rawId, paramIdx = 1) => {
  const s = String(rawId || '').trim();
  if (isUuid(s)) return { clause: `${colUuid} = $${paramIdx}`, value: s };
  if (isMongoId(s)) return { clause: `${colLegacy} = $${paramIdx}`, value: s };
  return null;
};

const resolveRideWhere = (rawId, paramIdx = 1) => resolveEntityWhere('r.id', 'r.legacy_mongo_id', rawId, paramIdx);

const RIDE_SELECT_FIELDS = `
  r.id, r.legacy_mongo_id, r.passenger_id, r.captain_id, r.vehicle_type,
  r.pickup_address, r.destination_address,
  ST_Y(r.pickup_location::geometry) AS pickup_lat,
  ST_X(r.pickup_location::geometry) AS pickup_lng,
  ST_Y(r.destination_location::geometry) AS dest_lat,
  ST_X(r.destination_location::geometry) AS dest_lng,
  r.fare_amount, r.currency, r.distance_meters, r.duration_seconds, r.status,
  r.passenger_count, r.fare_quote_id, r.pricing_version, r.city_code, r.fare_breakdown,
  r.waiting_charge_paise, r.cancellation_fee_paise, r.arrived_at,
  r.otp_code, r.otp_hash, r.otp_attempts, r.otp_locked_until, r.idempotency_key,
  r.cancelled_by, r.cancellation_reason,
  r.accepted_at, r.started_at, r.completed_at, r.cancelled_at, r.created_at, r.updated_at
`;

const RIDE_ENRICHED_FROM = `
  FROM rides r
  LEFT JOIN passengers p ON p.id = r.passenger_id
  LEFT JOIN users pu ON pu.id = p.user_id
  LEFT JOIN captains c ON c.id = r.captain_id
  LEFT JOIN users cu ON cu.id = c.user_id
  LEFT JOIN vehicles v ON v.captain_id = c.id
`;

const RIDE_ENRICHED_COLS = `
  ${RIDE_SELECT_FIELDS},
  COALESCE(p.legacy_mongo_id, p.id::text) AS passenger_public_id,
  pu.first_name AS passenger_first_name,
  pu.last_name AS passenger_last_name,
  pu.email AS passenger_email,
  COALESCE(c.legacy_mongo_id, c.id::text) AS captain_public_id,
  cu.first_name AS captain_first_name,
  cu.last_name AS captain_last_name,
  c.availability_status AS captain_status,
  v.color AS vehicle_color,
  v.registration_number AS vehicle_plate,
  v.capacity AS vehicle_capacity,
  v.vehicle_type AS captain_vehicle_type
`;

export const pgTokenRepository = {
  async blacklistToken(token) {
    if (!token) return;
    const pool = getPgPool({ admin: false });
    await pool.query(
      `
      INSERT INTO token_blacklist (token_hash, expires_at, created_at)
      VALUES ($1, NOW() + INTERVAL '24 hours', NOW())
      ON CONFLICT (token_hash) DO NOTHING
      `,
      [sha256Hex(token)]
    );
  },

  async isTokenBlacklisted(token) {
    if (!token) return false;
    const pool = getPgPool({ admin: false });
    const res = await pool.query(
      `SELECT 1 FROM token_blacklist WHERE token_hash = $1 AND expires_at > NOW() LIMIT 1`,
      [sha256Hex(token)]
    );
    return res.rowCount > 0;
  },
};

export const pgPassengerRepository = {
  async findByEmail(email, { includePassword = false } = {}) {
    const clean = String(email || '').trim().toLowerCase();
    const pool = getPgPool({ admin: false });
    const res = await pool.query(
      `
      SELECT
        p.id AS passenger_id, p.legacy_mongo_id, p.user_id,
        u.first_name, u.last_name, u.email, u.phone, u.password_hash, u.socket_id, u.role,
        u.account_status, u.token_version, u.created_at, u.updated_at
      FROM passengers p
      JOIN users u ON u.id = p.user_id
      WHERE lower(u.email) = $1 AND u.deleted_at IS NULL
      LIMIT 1
      `,
      [clean]
    );
    return formatPassengerRow(res.rows[0], { includePassword });
  },

  async findById(id) {
    const cond = resolveEntityWhere('p.id', 'p.legacy_mongo_id', id, 1);
    if (!cond) return null;
    const pool = getPgPool({ admin: false });
    const res = await pool.query(
      `
      SELECT
        p.id AS passenger_id, p.legacy_mongo_id, p.user_id,
        u.first_name, u.last_name, u.email, u.phone, u.socket_id, u.role,
        u.account_status, u.token_version, u.created_at, u.updated_at
      FROM passengers p
      JOIN users u ON u.id = p.user_id
      WHERE ${cond.clause} AND u.deleted_at IS NULL
      LIMIT 1
      `,
      [cond.value]
    );
    return formatPassengerRow(res.rows[0]);
  },

  async create({ firstname, lastname, email, phone = null, passwordHash }) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    const cleanPhone = typeof phone === 'string' && phone.trim() ? phone.trim() : null;
    return withPgTransaction(async (client) => {
      try {
        const userRes = await client.query(
          `
          INSERT INTO users (first_name, last_name, email, phone, password_hash, role, account_status)
          VALUES ($1, $2, $3, $4, $5, 'user', 'active')
          RETURNING id, first_name, last_name, email, phone, role, account_status, token_version, socket_id, created_at, updated_at
          `,
          [firstname.trim(), lastname ? lastname.trim() : null, cleanEmail, cleanPhone, passwordHash]
        );
        const u = userRes.rows[0];
        const paxRes = await client.query(
          `
          INSERT INTO passengers (id, user_id)
          VALUES ($1, $1)
          RETURNING id AS passenger_id, legacy_mongo_id, user_id
          `,
          [u.id]
        );
        return formatPassengerRow({ ...u, ...paxRes.rows[0] });
      } catch (err) {
        if (err?.code === '23505') {
          if (String(err.constraint || '').includes('phone')) {
            throw new AppError(409, 'Phone number is already registered', 'PHONE_EXISTS');
          }
          throw new AppError(409, 'Email is already registered', 'EMAIL_EXISTS');
        }
        throw err;
      }
    });
  },

  async updateLocationAndSocket({ id, lat = null, lng = null, socketId = undefined }) {
    const cond = resolveEntityWhere('p.id', 'p.legacy_mongo_id', id, 1);
    if (!cond) return null;
    const pool = getPgPool({ admin: false });

    if (socketId !== undefined) {
      await pool.query(
        `
        UPDATE users u
        SET socket_id = $2, updated_at = NOW()
        FROM passengers p
        WHERE p.user_id = u.id AND ${cond.clause}
        `,
        [cond.value, socketId]
      );
    }

    if (lat != null && lng != null && isValidGeoPoint(lat, lng)) {
      await pool.query(
        `
        UPDATE passengers p
        SET last_location = ST_SetSRID(ST_MakePoint($2, $3), 4326)::geography,
            location_updated_at = NOW(),
            updated_at = NOW()
        WHERE ${cond.clause}
        `,
        [cond.value, lng, lat]
      );
    }
    return true;
  },
};

export const pgCaptainRepository = {
  async findByEmail(email, { includePassword = false } = {}) {
    const clean = String(email || '').trim().toLowerCase();
    const pool = getPgPool({ admin: false });
    const res = await pool.query(
      `
      SELECT
        c.id AS captain_id, c.legacy_mongo_id, c.user_id,
        c.availability_status, c.verification_status,
        u.first_name, u.last_name, u.email, u.phone, u.password_hash, u.socket_id,
        u.account_status, u.token_version, u.created_at, u.updated_at,
        v.color, v.registration_number, v.normalized_plate, v.registration_format,
        v.state_code, v.rto_code, v.validation_level, v.official_verification_status,
        v.external_verification_ref, v.verified_at, v.capacity, v.vehicle_type,
        ST_Y(cl.location::geometry) AS cap_lat,
        ST_X(cl.location::geometry) AS cap_lng,
        cl.updated_at AS location_updated_at
      FROM captains c
      JOIN users u ON u.id = c.user_id
      JOIN vehicles v ON v.captain_id = c.id
      LEFT JOIN captain_locations cl ON cl.captain_id = c.id
      WHERE lower(u.email) = $1 AND u.deleted_at IS NULL
      LIMIT 1
      `,
      [clean]
    );
    return formatCaptainRow(res.rows[0], { includePassword });
  },

  async findById(id) {
    const cond = resolveEntityWhere('c.id', 'c.legacy_mongo_id', id, 1);
    if (!cond) return null;
    const pool = getPgPool({ admin: false });
    const res = await pool.query(
      `
      SELECT
        c.id AS captain_id, c.legacy_mongo_id, c.user_id,
        c.availability_status, c.verification_status,
        u.first_name, u.last_name, u.email, u.phone, u.socket_id,
        u.account_status, u.token_version, u.created_at, u.updated_at,
        v.color, v.registration_number, v.normalized_plate, v.registration_format,
        v.state_code, v.rto_code, v.validation_level, v.official_verification_status,
        v.external_verification_ref, v.verified_at, v.capacity, v.vehicle_type,
        ST_Y(cl.location::geometry) AS cap_lat,
        ST_X(cl.location::geometry) AS cap_lng,
        cl.updated_at AS location_updated_at
      FROM captains c
      JOIN users u ON u.id = c.user_id
      JOIN vehicles v ON v.captain_id = c.id
      LEFT JOIN captain_locations cl ON cl.captain_id = c.id
      WHERE ${cond.clause} AND u.deleted_at IS NULL
      LIMIT 1
      `,
      [cond.value]
    );
    return formatCaptainRow(res.rows[0]);
  },

  async findEligibleByIds(ids, vehicleType = null, passengerCount = 1) {
    if (!Array.isArray(ids) || ids.length === 0) return [];
    const uuids = ids.filter((i) => isUuid(String(i)));
    const legacyIds = ids.filter((i) => isMongoId(String(i)));
    if (uuids.length === 0 && legacyIds.length === 0) return [];

    const safePassengers = Math.max(1, Number(passengerCount || 1));
    const pool = getPgPool({ admin: false });
    const res = await pool.query(
      `
      SELECT
        c.id AS captain_id,
        COALESCE(c.legacy_mongo_id, c.id::text) AS public_id
      FROM captains c
      JOIN users u ON u.id = c.user_id
      JOIN vehicles v ON v.captain_id = c.id
      WHERE (c.id = ANY($1::uuid[]) OR c.legacy_mongo_id = ANY($2::varchar[]))
        AND u.account_status = 'active'
        AND u.deleted_at IS NULL
        AND c.availability_status = 'active'
        AND c.verification_status = 'verified'
        AND ($3::varchar IS NULL OR v.vehicle_type = $3)
        AND v.capacity >= $4
        AND NOT EXISTS (SELECT 1 FROM captain_active_rides car WHERE car.captain_id = c.id)
      `,
      [uuids, legacyIds, vehicleType ? vehicleType.toLowerCase() : null, safePassengers]
    );
    return res.rows;
  },

  async checkNormalizedPlateExists(rawPlate, { excludeCaptainPublicId = null } = {}) {
    const normalized = normalizeVehicleRegistration(rawPlate);
    if (!normalized) return false;
    const pool = getPgPool({ admin: false });
    if (excludeCaptainPublicId) {
      const cap = await this.findById(excludeCaptainPublicId);
      if (cap) {
        const res = await pool.query(
          `SELECT 1 FROM vehicles WHERE normalized_plate = $1 AND captain_id <> $2 LIMIT 1`,
          [normalized, cap.id]
        );
        return res.rowCount > 0;
      }
    }
    const res = await pool.query(`SELECT 1 FROM vehicles WHERE normalized_plate = $1 LIMIT 1`, [
      normalized,
    ]);
    return res.rowCount > 0;
  },

  async create({
    firstname,
    lastname,
    email,
    phone = null,
    passwordHash,
    color,
    plate,
    vehicleType,
    validationResult = null,
    officialResult = null,
  }) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    const cleanPhone = typeof phone === 'string' && phone.trim() ? phone.trim() : null;
    const cleanType = String(vehicleType || '').trim().toLowerCase();
    const canonicalCapacity = getCanonicalVehicleCapacity(cleanType);
    if (!canonicalCapacity) {
      throw new AppError(400, 'Invalid vehicle type', 'INVALID_VEHICLE_TYPE');
    }

    const parsedPlate = validationResult || assertValidIndianPlateOrThrow(plate);
    const cleanPlate = parsedPlate.normalizedPlate;
    const valLevel = officialResult?.validationLevel || parsedPlate.validationLevel;
    const offStatus =
      officialResult?.officialVerificationStatus || parsedPlate.officialVerificationStatus;

    return withPgTransaction(async (client) => {
      try {
        const userRes = await client.query(
          `
          INSERT INTO users (first_name, last_name, email, phone, password_hash, role, account_status)
          VALUES ($1, $2, $3, $4, $5, 'captain', 'active')
          RETURNING id, first_name, last_name, email, phone, account_status, token_version, socket_id, created_at, updated_at
          `,
          [firstname.trim(), lastname ? lastname.trim() : null, cleanEmail, cleanPhone, passwordHash]
        );
        const u = userRes.rows[0];
        const capRes = await client.query(
          `
          INSERT INTO captains (id, user_id, verification_status, availability_status)
          VALUES ($1, $1, 'verified', 'inactive')
          RETURNING id AS captain_id, legacy_mongo_id, user_id, availability_status, verification_status
          `,
          [u.id]
        );
        const c = capRes.rows[0];
        const vehRes = await client.query(
          `
          INSERT INTO vehicles (
            captain_id, vehicle_type, registration_number, normalized_plate,
            registration_format, state_code, rto_code, validation_level,
            official_verification_status, external_verification_ref, verified_at,
            color, capacity, verification_status
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 'verified')
          RETURNING id AS vehicle_id, color, registration_number, normalized_plate, registration_format,
                    state_code, rto_code, validation_level, official_verification_status,
                    external_verification_ref, verified_at, capacity, vehicle_type
          `,
          [
            c.captain_id,
            cleanType,
            cleanPlate,
            cleanPlate,
            parsedPlate.registrationFormat || 'STANDARD',
            parsedPlate.stateCode || null,
            parsedPlate.rtoCode || null,
            valLevel,
            offStatus,
            officialResult?.externalRef || null,
            officialResult?.verified ? new Date() : null,
            color.trim(),
            canonicalCapacity,
          ]
        );
        const v = vehRes.rows[0];
        await client.query(
          `
          INSERT INTO vehicle_verification_audit (
            vehicle_id, captain_id, previous_plate, new_plate, registration_format,
            validation_level, official_verification_status, provider, external_ref, actor_role, notes
          )
          VALUES ($1, $2, NULL, $3, $4, $5, $6, $7, $8, 'captain', $9)
          `,
          [
            v.vehicle_id,
            c.captain_id,
            cleanPlate,
            v.registration_format,
            v.validation_level,
            v.official_verification_status,
            officialResult?.provider || null,
            officialResult?.externalRef || null,
            officialResult?.message || parsedPlate.statusMessage || 'Initial vehicle registration',
          ]
        );
        return formatCaptainRow({ ...u, ...c, ...v });
      } catch (err) {
        if (err?.code === '23505') {
          if (
            String(err.constraint || '').includes('registration_number') ||
            String(err.constraint || '').includes('normalized_plate')
          ) {
            throw new AppError(409, 'Vehicle plate is already registered', 'PLATE_EXISTS');
          }
          if (String(err.constraint || '').includes('phone')) {
            throw new AppError(409, 'Phone number is already registered', 'PHONE_EXISTS');
          }
          throw new AppError(409, 'Email is already registered', 'EMAIL_EXISTS');
        }
        throw err;
      }
    });
  },

  async updateVehicleRegistration({
    captainPublicId,
    plate,
    color = null,
    validationResult,
    officialResult = null,
    reason = 'Captain vehicle registration update',
  }) {
    const cap = await this.findById(captainPublicId);
    if (!cap) {
      throw new AppError(404, 'Captain account not found', 'ACCOUNT_NOT_FOUND');
    }

    const cleanPlate = validationResult.normalizedPlate;
    const valLevel = officialResult?.validationLevel || validationResult.validationLevel;
    const offStatus =
      officialResult?.officialVerificationStatus || validationResult.officialVerificationStatus;

    await withPgTransaction(async (client) => {
      try {
        const vehRes = await client.query(
          `SELECT id, registration_number, normalized_plate FROM vehicles WHERE captain_id = $1 FOR UPDATE`,
          [cap.id]
        );
        const existingVeh = vehRes.rows[0];
        if (!existingVeh) {
          throw new AppError(404, 'Registered vehicle not found', 'VEHICLE_NOT_FOUND');
        }

        await client.query(
          `
          UPDATE vehicles
          SET registration_number = $2,
              normalized_plate = $2,
              registration_format = $3,
              state_code = $4,
              rto_code = $5,
              validation_level = $6,
              official_verification_status = $7,
              external_verification_ref = $8,
              verified_at = $9,
              color = COALESCE($10, color),
              updated_at = NOW()
          WHERE id = $1
          `,
          [
            existingVeh.id,
            cleanPlate,
            validationResult.registrationFormat,
            validationResult.stateCode || null,
            validationResult.rtoCode || null,
            valLevel,
            offStatus,
            officialResult?.externalRef || null,
            officialResult?.verified ? new Date() : null,
            color ? color.trim() : null,
          ]
        );

        await client.query(
          `
          INSERT INTO vehicle_verification_audit (
            vehicle_id, captain_id, previous_plate, new_plate, registration_format,
            validation_level, official_verification_status, provider, external_ref, actor_role, notes
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'captain', $10)
          `,
          [
            existingVeh.id,
            cap.id,
            existingVeh.normalized_plate || existingVeh.registration_number,
            cleanPlate,
            validationResult.registrationFormat,
            valLevel,
            offStatus,
            officialResult?.provider || null,
            officialResult?.externalRef || null,
            reason,
          ]
        );
      } catch (err) {
        if (err?.code === '23505') {
          throw new AppError(409, 'Vehicle registration number is already registered to another account', 'PLATE_EXISTS');
        }
        throw err;
      }
    });

    return this.getVehicleVerificationStatus(captainPublicId);
  },

  async getVehicleVerificationStatus(captainPublicId) {
    const cap = await this.findById(captainPublicId);
    if (!cap) {
      throw new AppError(404, 'Captain account not found', 'ACCOUNT_NOT_FOUND');
    }
    const pool = getPgPool({ admin: false });
    const auditRes = await pool.query(
      `
      SELECT previous_plate, new_plate, registration_format, validation_level,
             official_verification_status, provider, external_ref, actor_role, notes, created_at
      FROM vehicle_verification_audit
      WHERE captain_id = $1
      ORDER BY created_at DESC
      LIMIT 20
      `,
      [cap.id]
    );
    return {
      vehicle: cap.vehicle,
      verificationStatus: cap.verificationStatus,
      officialVerificationStatus: cap.vehicle?.officialVerificationStatus,
      validationLevel: cap.vehicle?.validationLevel,
      auditHistory: auditRes.rows,
    };
  },

  async setAvailabilityStatus(id, status) {
    const cond = resolveEntityWhere('c.id', 'c.legacy_mongo_id', id, 2);
    if (!cond) return null;
    const pool = getPgPool({ admin: false });
    await pool.query(
      `
      UPDATE captains c
      SET availability_status = $1, updated_at = NOW()
      WHERE ${cond.clause}
      `,
      [status === 'active' ? 'active' : 'inactive', cond.value]
    );
    return this.findById(id);
  },

  async updateSocketId(id, socketId) {
    const cond = resolveEntityWhere('c.id', 'c.legacy_mongo_id', id, 2);
    if (!cond) return;
    const pool = getPgPool({ admin: false });
    await pool.query(
      `
      UPDATE users u
      SET socket_id = $1, updated_at = NOW()
      FROM captains c
      WHERE c.user_id = u.id AND ${cond.clause}
      `,
      [socketId, cond.value]
    );
  },

  async updateLocation({ id, lat, lng, accuracy = null }) {
    if (!isValidGeoPoint(lat, lng)) return null;
    const cap = await this.findById(id);
    if (!cap) return null;
    const pool = getPgPool({ admin: false });
    await pool.query(
      `
      INSERT INTO captain_locations (captain_id, location, accuracy_m, updated_at)
      VALUES ($1, ST_SetSRID(ST_MakePoint($2, $3), 4326)::geography, $4, NOW())
      ON CONFLICT (captain_id) DO UPDATE
        SET location = EXCLUDED.location,
            accuracy_m = EXCLUDED.accuracy_m,
            updated_at = EXCLUDED.updated_at
      `,
      [cap.id, lng, lat, Number.isFinite(Number(accuracy)) ? Number(accuracy) : null]
    );
    return true;
  },
};

export const pgRideRepository = {
  async findByIdempotencyKey({ passengerPublicId, idempotencyKey }) {
    if (!idempotencyKey || !String(idempotencyKey).trim()) return null;
    const pax = await pgPassengerRepository.findById(passengerPublicId);
    if (!pax) return null;
    const pool = getPgPool({ admin: false });
    const res = await pool.query(
      `SELECT ${RIDE_ENRICHED_COLS} ${RIDE_ENRICHED_FROM} WHERE r.passenger_id = $1 AND r.idempotency_key = $2 LIMIT 1`,
      [pax.id, String(idempotencyKey).trim().slice(0, 128)]
    );
    return formatRideRow(res.rows[0], { includeOtp: false });
  },

  async findById(rideId, { includeOtp = false } = {}) {
    const cond = resolveRideWhere(rideId, 1);
    if (!cond) return null;
    const pool = getPgPool({ admin: false });
    const res = await pool.query(
      `SELECT ${RIDE_ENRICHED_COLS} ${RIDE_ENRICHED_FROM} WHERE ${cond.clause} LIMIT 1`,
      [cond.value]
    );
    return formatRideRow(res.rows[0], { includeOtp });
  },

  async createRideAtomic({
    passengerPublicId,
    pickup,
    destination,
    pickupCoords,
    destinationCoords,
    vehicleType,
    passengerCount = 1,
    fare,
    fareQuoteId = null,
    pricingVersion = null,
    cityCode = null,
    fareBreakdown = null,
    distance,
    duration,
    otp,
    idempotencyKey = null,
  }) {
    const pax = await pgPassengerRepository.findById(passengerPublicId);
    if (!pax) {
      throw new AppError(401, 'Passenger account not found', 'ACCOUNT_NOT_FOUND');
    }

    const cleanKey =
      typeof idempotencyKey === 'string' && idempotencyKey.trim()
        ? idempotencyKey.trim().slice(0, 128)
        : null;

    if (cleanKey) {
      const pool = getPgPool({ admin: false });
      const existing = await pool.query(
        `
        SELECT ${RIDE_ENRICHED_COLS} ${RIDE_ENRICHED_FROM}
        WHERE r.passenger_id = $1 AND r.idempotency_key = $2
        LIMIT 1
        `,
        [pax.id, cleanKey]
      );
      if (existing.rows[0]) {
        return { ride: formatRideRow(existing.rows[0]), isDuplicate: true };
      }
    }

    const newRideId = randomUUID();
    const validPick = pickupCoords && isValidGeoPoint(pickupCoords.lat, pickupCoords.lng);
    const validDest =
      destinationCoords && isValidGeoPoint(destinationCoords.lat, destinationCoords.lng);

    const created = await withPgTransaction(async (client) => {
      // Acquire global passenger active-ride lock on coordinator (blocks cleanly if concurrent TX is in flight)
      const lockRes = await client.query(
        `
        INSERT INTO passenger_active_rides (passenger_id, ride_id)
        VALUES ($1, $2)
        ON CONFLICT (passenger_id) DO NOTHING
        RETURNING ride_id
        `,
        [pax.id, newRideId]
      );

      if (lockRes.rowCount === 0) {
        if (cleanKey) {
          const byKey = await client.query(
            `SELECT ${RIDE_ENRICHED_COLS} ${RIDE_ENRICHED_FROM} WHERE r.passenger_id = $1 AND r.idempotency_key = $2 LIMIT 1`,
            [pax.id, cleanKey]
          );
          if (byKey.rows[0]) {
            return { existingRide: formatRideRow(byKey.rows[0]), isDuplicate: true };
          }
        }
        const activeRes = await client.query(
          `SELECT id, legacy_mongo_id, status FROM rides WHERE passenger_id = $1 AND status IN ('pending','accepted','ongoing') LIMIT 1`,
          [pax.id]
        );
        const act = activeRes.rows[0];
        throw new AppError(
          409,
          'You already have an active ride request or trip in progress',
          'ACTIVE_RIDE_EXISTS',
          act ? { activeRideId: act.legacy_mongo_id || act.id, status: act.status } : {}
        );
      }

      const ins = await client.query(
        `
        INSERT INTO rides (
          id, passenger_id, vehicle_type, passenger_count,
          pickup_address, destination_address,
          pickup_location, destination_location,
          fare_amount, currency, fare_quote_id, pricing_version, city_code, fare_breakdown,
          distance_meters, duration_seconds, status,
          otp_code, otp_hash, idempotency_key
        )
        VALUES (
          $1, $2, $3, $4,
          $5, $6,
          CASE WHEN $7::double precision IS NOT NULL AND $8::double precision IS NOT NULL
            THEN ST_SetSRID(ST_MakePoint($8, $7), 4326)::geography ELSE NULL END,
          CASE WHEN $9::double precision IS NOT NULL AND $10::double precision IS NOT NULL
            THEN ST_SetSRID(ST_MakePoint($10, $9), 4326)::geography ELSE NULL END,
          $11, 'INR', $12, $13, $14, $15::jsonb,
          $16, $17, 'pending',
          $18, $19, $20
        )
        RETURNING id
        `,
        [
          newRideId,
          pax.id,
          vehicleType,
          Math.max(1, Number(passengerCount || 1)),
          pickup.trim(),
          destination.trim(),
          validPick ? pickupCoords.lat : null,
          validPick ? pickupCoords.lng : null,
          validDest ? destinationCoords.lat : null,
          validDest ? destinationCoords.lng : null,
          Number(fare).toFixed(2),
          fareQuoteId || null,
          pricingVersion != null ? Number(pricingVersion) : null,
          cityCode || null,
          fareBreakdown ? JSON.stringify(fareBreakdown) : null,
          distance != null ? Number(distance) : null,
          duration != null ? Number(duration) : null,
          String(otp),
          sha256Hex(otp),
          cleanKey,
        ]
      );

      await client.query(
        `
        INSERT INTO ride_events (ride_id, event_type, actor_role, actor_id, new_status, metadata)
        VALUES ($1, 'RIDE_CREATED', 'user', $2, 'pending', $3::jsonb)
        `,
        [ins.rows[0].id, pax.id, JSON.stringify({ vehicleType, passengerCount, cityCode })]
      );

      return { rideId: ins.rows[0].id, isDuplicate: false };
    });

    if (created.isDuplicate) {
      return { ride: created.existingRide, isDuplicate: true };
    }

    const fullRide = await this.findById(created.rideId);
    return { ride: fullRide, isDuplicate: false };
  },

  async recordWaveOffers({ rideId, offers }) {
    if (!offers?.length) return;
    const cond = resolveRideWhere(rideId, 1);
    if (!cond) return;

    const pool = getPgPool({ admin: false });
    const rideRes = await pool.query(`SELECT id FROM rides r WHERE ${cond.clause} LIMIT 1`, [
      cond.value,
    ]);
    const internalRideId = rideRes.rows[0]?.id;
    if (!internalRideId) return;

    await withPgTransaction(async (client) => {
      for (const off of offers) {
        const cap = await pgCaptainRepository.findById(off.captainId);
        if (!cap) continue;
        await client.query(
          `
          INSERT INTO ride_offers (ride_id, captain_id, offer_status, distance_to_pickup_km, expires_at)
          VALUES ($1, $2, 'PENDING', $3, to_timestamp($4 / 1000.0))
          ON CONFLICT (ride_id, captain_id) DO NOTHING
          `,
          [internalRideId, cap.id, off.distanceKm ?? null, off.expiresAt || Date.now() + 20_000]
        );
      }
    });
  },

  async allocateRideAtomic({ ridePublicId, captainPublicId }) {
    const captain = await pgCaptainRepository.findById(captainPublicId);
    if (!captain) {
      throw new AppError(401, 'Captain account not found', 'ACCOUNT_NOT_FOUND');
    }
    if (captain.status !== 'active') {
      throw new AppError(
        403,
        'You must be online (active) to accept ride requests',
        'CAPTAIN_INACTIVE'
      );
    }

    const cond = resolveRideWhere(ridePublicId, 1);
    if (!cond) {
      throw new AppError(404, 'Ride not found', 'RIDE_NOT_FOUND');
    }

    const pool = getPgPool({ admin: false });
    const [activeLockRes, rideLookup] = await Promise.all([
      pool.query(`SELECT ride_id FROM captain_active_rides WHERE captain_id = $1 LIMIT 1`, [
        captain.id,
      ]),
      pool.query(
        `SELECT id, legacy_mongo_id, status, captain_id, vehicle_type FROM rides r WHERE ${cond.clause} LIMIT 1`,
        [cond.value]
      ),
    ]);

    if (activeLockRes.rowCount > 0) {
      throw new AppError(409, 'You already have an active ride assigned', 'CAPTAIN_ALREADY_ON_RIDE');
    }

    const targetRide = rideLookup.rows[0];
    if (!targetRide) {
      throw new AppError(404, 'Ride not found', 'RIDE_NOT_FOUND');
    }
    if (
      targetRide.vehicle_type &&
      captain.vehicle?.vehicleType &&
      targetRide.vehicle_type !== captain.vehicle.vehicleType
    ) {
      throw new AppError(
        403,
        `This ride requires a ${targetRide.vehicle_type} vehicle`,
        'VEHICLE_TYPE_MISMATCH'
      );
    }

    const internalRideId = targetRide.id;
    const capVehicleType = captain.vehicle?.vehicleType;

    await withPgTransaction(async (client) => {
      // Check if captain already rejected this ride
      const rejCheck = await client.query(
        `SELECT 1 FROM ride_offers WHERE ride_id = $1 AND captain_id = $2 AND offer_status = 'REJECTED' LIMIT 1`,
        [internalRideId, captain.id]
      );
      if (rejCheck.rowCount > 0) {
        throw new AppError(409, 'You already declined this ride request', 'RIDE_REJECTED');
      }

      // Enforce single active ride per captain AND per ride atomically on coordinator
      const capLock = await client.query(
        `
        INSERT INTO captain_active_rides (captain_id, ride_id)
        VALUES ($1, $2)
        ON CONFLICT DO NOTHING
        RETURNING ride_id
        `,
        [captain.id, internalRideId]
      );
      if (capLock.rowCount === 0) {
        const ownBusy = await client.query(
          `SELECT 1 FROM captain_active_rides WHERE captain_id = $1 LIMIT 1`,
          [captain.id]
        );
        if (ownBusy.rowCount > 0) {
          throw new AppError(409, 'You already have an active ride assigned', 'CAPTAIN_ALREADY_ON_RIDE');
        }
        throw new AppError(409, 'Ride accepted by another Captain.', 'RIDE_UNAVAILABLE');
      }

      // Atomic conditional assignment on Citus ride shard
      const upd = await client.query(
        `
        UPDATE rides
        SET status = 'accepted',
            captain_id = $2,
            accepted_at = NOW(),
            updated_at = NOW()
        WHERE id = $1
          AND status = 'pending'
          AND captain_id IS NULL
          AND ($3::varchar IS NULL OR vehicle_type = $3)
        RETURNING id
        `,
        [internalRideId, captain.id, capVehicleType || null]
      );

      if (upd.rowCount === 0) {
        throw new AppError(409, 'Ride accepted by another Captain.', 'RIDE_UNAVAILABLE');
      }

      // Colocated shard updates on same ride_id
      const respondedAt = new Date();
      await client.query(
        `
        INSERT INTO ride_offers (ride_id, captain_id, offer_status, responded_at)
        VALUES ($1, $2, 'ACCEPTED', $3)
        ON CONFLICT (ride_id, captain_id) DO UPDATE
          SET offer_status = EXCLUDED.offer_status, responded_at = EXCLUDED.responded_at
        `,
        [internalRideId, captain.id, respondedAt]
      );

      await client.query(
        `
        UPDATE ride_offers
        SET offer_status = 'LOST_TO_OTHER_CAPTAIN', responded_at = NOW()
        WHERE ride_id = $1 AND captain_id <> $2 AND offer_status = 'PENDING'
        `,
        [internalRideId, captain.id]
      );

      await client.query(
        `
        INSERT INTO ride_events (ride_id, event_type, actor_role, actor_id, previous_status, new_status)
        VALUES ($1, 'RIDE_ACCEPTED', 'captain', $2, 'pending', 'accepted')
        `,
        [internalRideId, captain.id]
      );
    });

    const rideWithOtp = await this.findById(internalRideId, { includeOtp: true });
    return {
      rideWithOtp,
      rideWithoutOtp: await this.findById(internalRideId, { includeOtp: false }),
      captainPublicId: captain._id,
    };
  },

  async rejectOfferAtomic({ rideId, captainPublicId }) {
    const captain = await pgCaptainRepository.findById(captainPublicId);
    if (!captain) {
      throw new AppError(401, 'Captain account not found', 'ACCOUNT_NOT_FOUND');
    }
    const cond = resolveRideWhere(rideId, 1);
    if (!cond) throw new AppError(404, 'Ride not found', 'RIDE_NOT_FOUND');

    const pool = getPgPool({ admin: false });
    const rRes = await pool.query(`SELECT id, status FROM rides r WHERE ${cond.clause} LIMIT 1`, [
      cond.value,
    ]);
    const rideRow = rRes.rows[0];
    if (!rideRow) throw new AppError(404, 'Ride not found', 'RIDE_NOT_FOUND');
    if (rideRow.status !== 'pending') {
      throw new AppError(409, 'Ride can no longer be rejected', 'INVALID_STATE');
    }

    await withPgTransaction(async (client) => {
      const respondedAt = new Date();
      await client.query(
        `
        INSERT INTO ride_offers (ride_id, captain_id, offer_status, responded_at)
        VALUES ($1, $2, 'REJECTED', $3)
        ON CONFLICT (ride_id, captain_id) DO UPDATE
          SET offer_status = EXCLUDED.offer_status, responded_at = EXCLUDED.responded_at
        `,
        [rideRow.id, captain.id, respondedAt]
      );
      await client.query(
        `
        INSERT INTO ride_events (ride_id, event_type, actor_role, actor_id, previous_status, new_status)
        VALUES ($1, 'OFFER_REJECTED', 'captain', $2, 'pending', 'pending')
        `,
        [rideRow.id, captain.id]
      );
    });

    return this.findById(rideRow.id, { includeOtp: false });
  },

  async cancelRideAtomic({ rideId, actorPublicId, actorRole, reason = null }) {
    const cond = resolveRideWhere(rideId, 1);
    if (!cond) throw new AppError(404, 'Ride not found', 'RIDE_NOT_FOUND');

    const actor =
      actorRole === 'user'
        ? await pgPassengerRepository.findById(actorPublicId)
        : await pgCaptainRepository.findById(actorPublicId);
    if (!actor) throw new AppError(401, 'Account not found', 'ACCOUNT_NOT_FOUND');

    const allowedStatuses = actorRole === 'user' ? ['pending', 'accepted'] : ['accepted'];
    const cleanReason = typeof reason === 'string' ? reason.trim().slice(0, 300) : null;

    const result = await withPgTransaction(async (client) => {
      const existingRes = await client.query(
        `SELECT id, passenger_id, captain_id, status FROM rides r WHERE ${cond.clause} LIMIT 1`,
        [cond.value]
      );
      const existing = existingRes.rows[0];
      if (!existing) throw new AppError(404, 'Ride not found', 'RIDE_NOT_FOUND');

      const ownerId = actorRole === 'user' ? existing.passenger_id : existing.captain_id;
      if (!ownerId || ownerId !== actor.id) {
        throw new AppError(403, 'You are not authorized to cancel this ride', 'FORBIDDEN_RIDE');
      }
      if (!allowedStatuses.includes(existing.status)) {
        throw new AppError(
          409,
          `Ride cannot be cancelled while status is ${existing.status}`,
          'INVALID_STATE_TRANSITION'
        );
      }

      const upd = await client.query(
        `
        UPDATE rides
        SET status = 'cancelled',
            cancelled_by = $2,
            cancellation_reason = $3,
            cancelled_at = NOW(),
            updated_at = NOW()
        WHERE id = $1 AND status = ANY($4::varchar[])
        RETURNING id
        `,
        [existing.id, actorRole, cleanReason, allowedStatuses]
      );
      if (upd.rowCount === 0) {
        throw new AppError(409, 'Ride state changed concurrently', 'INVALID_STATE_TRANSITION');
      }

      await client.query(`DELETE FROM passenger_active_rides WHERE ride_id = $1`, [existing.id]);
      await client.query(`DELETE FROM captain_active_rides WHERE ride_id = $1`, [existing.id]);
      await client.query(
        `
        UPDATE ride_offers SET offer_status = 'CANCELLED', responded_at = NOW()
        WHERE ride_id = $1 AND offer_status = 'PENDING'
        `,
        [existing.id]
      );
      await client.query(
        `
        INSERT INTO ride_events (ride_id, event_type, actor_role, actor_id, previous_status, new_status, metadata)
        VALUES ($1, 'RIDE_CANCELLED', $2, $3, $4, 'cancelled', $5::jsonb)
        `,
        [existing.id, actorRole, actor.id, existing.status, JSON.stringify({ reason: cleanReason })]
      );

      return existing.id;
    });

    return this.findById(result, { includeOtp: false });
  },

  async releaseRideToQueueAtomic({ rideId, captainPublicId, reason = null }) {
    const captain = await pgCaptainRepository.findById(captainPublicId);
    if (!captain) throw new AppError(401, 'Captain account not found', 'ACCOUNT_NOT_FOUND');

    const cond = resolveRideWhere(rideId, 1);
    if (!cond) throw new AppError(404, 'Ride not found', 'RIDE_NOT_FOUND');
    const cleanReason = typeof reason === 'string' ? reason.trim().slice(0, 300) : null;

    const releasedId = await withPgTransaction(async (client) => {
      const existingRes = await client.query(
        `SELECT id, passenger_id, captain_id, status FROM rides r WHERE ${cond.clause} LIMIT 1`,
        [cond.value]
      );
      const existing = existingRes.rows[0];
      if (!existing) throw new AppError(404, 'Ride not found', 'RIDE_NOT_FOUND');
      if (!existing.captain_id || existing.captain_id !== captain.id) {
        throw new AppError(403, 'You are not the assigned captain for this ride', 'FORBIDDEN_CAPTAIN');
      }
      if (existing.status !== 'accepted') {
        throw new AppError(
          409,
          `Ride cannot be released while status is ${existing.status}`,
          'INVALID_STATE_TRANSITION'
        );
      }

      const upd = await client.query(
        `
        UPDATE rides
        SET captain_id = NULL,
            status = 'pending',
            accepted_at = NULL,
            arrived_at = NULL,
            updated_at = NOW()
        WHERE id = $1 AND captain_id = $2 AND status = 'accepted'
        RETURNING id
        `,
        [existing.id, captain.id]
      );
      if (upd.rowCount === 0) {
        throw new AppError(409, 'Ride state changed concurrently', 'INVALID_STATE_TRANSITION');
      }

      await client.query(`DELETE FROM captain_active_rides WHERE ride_id = $1`, [existing.id]);
      await client.query(
        `
        INSERT INTO ride_offers (ride_id, captain_id, offer_status, responded_at)
        VALUES ($1, $2, 'REJECTED', $3::timestamptz)
        ON CONFLICT (ride_id, captain_id) DO UPDATE
          SET offer_status = 'REJECTED', responded_at = EXCLUDED.responded_at
        `,
        [existing.id, captain.id, new Date().toISOString()]
      );
      await client.query(
        `
        INSERT INTO ride_events (ride_id, event_type, actor_role, actor_id, previous_status, new_status, metadata)
        VALUES ($1, 'CAPTAIN_RELEASED_RIDE', 'captain', $2, 'accepted', 'pending', $3::jsonb)
        `,
        [existing.id, captain.id, JSON.stringify({ reason: cleanReason })]
      );

      return existing.id;
    });

    return this.findById(releasedId, { includeOtp: false });
  },

  async markArrivedAtomic({ rideId, captainPublicId }) {
    const captain = await pgCaptainRepository.findById(captainPublicId);
    if (!captain) throw new AppError(401, 'Captain account not found', 'ACCOUNT_NOT_FOUND');

    const cond = resolveRideWhere(rideId, 1);
    if (!cond) throw new AppError(404, 'Ride not found', 'RIDE_NOT_FOUND');

    const arrivedId = await withPgTransaction(async (client) => {
      const rRes = await client.query(
        `SELECT id, captain_id, status, arrived_at FROM rides r WHERE ${cond.clause} LIMIT 1`,
        [cond.value]
      );
      const ride = rRes.rows[0];
      if (!ride) throw new AppError(404, 'Ride not found', 'RIDE_NOT_FOUND');
      if (!ride.captain_id || ride.captain_id !== captain.id) {
        throw new AppError(403, 'You are not the assigned captain for this ride', 'FORBIDDEN_CAPTAIN');
      }
      if (ride.status !== 'accepted') {
        throw new AppError(
          409,
          `Cannot mark arrival when ride is ${ride.status}`,
          'INVALID_STATE_TRANSITION'
        );
      }

      if (!ride.arrived_at) {
        await client.query(
          `UPDATE rides SET arrived_at = NOW(), updated_at = NOW() WHERE id = $1`,
          [ride.id]
        );
        await client.query(
          `
          INSERT INTO ride_events (ride_id, event_type, actor_role, actor_id, previous_status, new_status)
          VALUES ($1, 'CAPTAIN_ARRIVED', 'captain', $2, 'accepted', 'accepted')
          `,
          [ride.id, captain.id]
        );
      }
      return ride.id;
    });

    return this.findById(arrivedId, { includeOtp: false });
  },

  async startRideAtomic({ rideId, otp, captainPublicId, maxOtpAttempts = 5, otpLockMs = 300_000 }) {
    const cleanOtp = String(otp || '').trim();
    if (!/^\d{4}$/.test(cleanOtp)) {
      throw new AppError(400, 'OTP must be a 4-digit numeric PIN', 'INVALID_OTP_FORMAT');
    }

    const captain = await pgCaptainRepository.findById(captainPublicId);
    if (!captain) throw new AppError(401, 'Captain account not found', 'ACCOUNT_NOT_FOUND');

    const cond = resolveRideWhere(rideId, 1);
    if (!cond) throw new AppError(404, 'Ride not found', 'RIDE_NOT_FOUND');

    const startedId = await withPgTransaction(async (client) => {
      const rRes = await client.query(
        `SELECT id, captain_id, status, otp_code, otp_hash, otp_attempts, otp_locked_until FROM rides r WHERE ${cond.clause} LIMIT 1`,
        [cond.value]
      );
      const ride = rRes.rows[0];
      if (!ride) throw new AppError(404, 'Ride not found', 'RIDE_NOT_FOUND');

      if (!ride.captain_id || ride.captain_id !== captain.id) {
        throw new AppError(403, 'You are not the assigned captain for this ride', 'FORBIDDEN_CAPTAIN');
      }
      if (ride.status !== 'accepted') {
        throw new AppError(
          409,
          `Cannot start ride when status is ${ride.status}`,
          'INVALID_STATE_TRANSITION'
        );
      }
      if (ride.otp_locked_until && new Date(ride.otp_locked_until) > new Date()) {
        throw new AppError(
          429,
          'Too many incorrect OTP attempts. Please wait 5 minutes before retrying.',
          'OTP_LOCKED'
        );
      }

      if (ride.otp_hash !== sha256Hex(cleanOtp)) {
        const nextAttempts = Number(ride.otp_attempts || 0) + 1;
        const lockedUntil = nextAttempts >= maxOtpAttempts ? new Date(Date.now() + otpLockMs) : null;
        await client.query(
          `
          UPDATE rides
          SET otp_attempts = $2,
              otp_locked_until = COALESCE($3, otp_locked_until),
              updated_at = NOW()
          WHERE id = $1
          `,
          [ride.id, nextAttempts, lockedUntil]
        );
        // Commit OTP failure counter cleanly BEFORE throwing!
        return { errorType: lockedUntil ? 'OTP_LOCKED' : 'INVALID_OTP' };
      }

      const upd = await client.query(
        `
        UPDATE rides
        SET status = 'ongoing',
            started_at = NOW(),
            otp_attempts = 0,
            otp_locked_until = NULL,
            updated_at = NOW()
        WHERE id = $1 AND captain_id = $2 AND status = 'accepted' AND otp_hash = $3
        RETURNING id
        `,
        [ride.id, captain.id, sha256Hex(cleanOtp)]
      );

      if (upd.rowCount === 0) {
        throw new AppError(409, 'Ride could not be started due to concurrent state change', 'CONFLICT');
      }

      await client.query(
        `
        INSERT INTO ride_events (ride_id, event_type, actor_role, actor_id, previous_status, new_status)
        VALUES ($1, 'RIDE_STARTED', 'captain', $2, 'accepted', 'ongoing')
        `,
        [ride.id, captain.id]
      );

      return { startedRideId: ride.id };
    });

    if (startedId.errorType === 'OTP_LOCKED') {
      throw new AppError(
        429,
        'Maximum OTP attempts exceeded. Verification temporarily locked.',
        'OTP_LOCKED'
      );
    }
    if (startedId.errorType === 'INVALID_OTP') {
      throw new AppError(401, 'Invalid OTP', 'INVALID_OTP');
    }

    return this.findById(startedId.startedRideId, { includeOtp: false });
  },

  async endRideAtomic({ rideId, captainPublicId }) {
    const captain = await pgCaptainRepository.findById(captainPublicId);
    if (!captain) throw new AppError(401, 'Captain account not found', 'ACCOUNT_NOT_FOUND');

    const cond = resolveRideWhere(rideId, 1);
    if (!cond) throw new AppError(404, 'Ride not found', 'RIDE_NOT_FOUND');

    const endedId = await withPgTransaction(async (client) => {
      const rRes = await client.query(
        `SELECT id, passenger_id, captain_id, status, fare_amount, currency FROM rides r WHERE ${cond.clause} LIMIT 1`,
        [cond.value]
      );
      const ride = rRes.rows[0];
      if (!ride) throw new AppError(404, 'Ride not found', 'RIDE_NOT_FOUND');

      if (!ride.captain_id || ride.captain_id !== captain.id) {
        throw new AppError(403, 'You are not the assigned captain for this ride', 'FORBIDDEN_CAPTAIN');
      }
      if (ride.status !== 'ongoing') {
        throw new AppError(
          409,
          `Cannot complete ride when status is ${ride.status}`,
          'INVALID_STATE_TRANSITION'
        );
      }

      const upd = await client.query(
        `
        UPDATE rides
        SET status = 'completed',
            completed_at = NOW(),
            updated_at = NOW()
        WHERE id = $1 AND captain_id = $2 AND status = 'ongoing'
        RETURNING id
        `,
        [ride.id, captain.id]
      );
      if (upd.rowCount === 0) {
        throw new AppError(409, 'Ride state changed concurrently', 'CONFLICT');
      }

      await client.query(`DELETE FROM passenger_active_rides WHERE ride_id = $1`, [ride.id]);
      await client.query(`DELETE FROM captain_active_rides WHERE ride_id = $1`, [ride.id]);

      await client.query(
        `
        INSERT INTO payments (ride_id, passenger_id, amount, currency, payment_method, payment_status)
        VALUES ($1, $2, $3, $4, 'cash', 'pending')
        ON CONFLICT (ride_id) DO NOTHING
        `,
        [ride.id, ride.passenger_id, ride.fare_amount, ride.currency || 'INR']
      );

      await client.query(
        `
        INSERT INTO ride_events (ride_id, event_type, actor_role, actor_id, previous_status, new_status)
        VALUES ($1, 'RIDE_COMPLETED', 'captain', $2, 'ongoing', 'completed')
        `,
        [ride.id, captain.id]
      );

      return ride.id;
    });

    return this.findById(endedId, { includeOtp: false });
  },

  async finalizeNoCaptainAtomic(rideId) {
    const cond = resolveRideWhere(rideId, 1);
    if (!cond) return null;

    const updatedId = await withPgTransaction(async (client) => {
      const rRes = await client.query(
        `SELECT id, status FROM rides r WHERE ${cond.clause} LIMIT 1`,
        [cond.value]
      );
      const ride = rRes.rows[0];
      if (!ride || ride.status !== 'pending') return null;

      const upd = await client.query(
        `
        UPDATE rides
        SET status = 'no_captain_found', updated_at = NOW()
        WHERE id = $1 AND status = 'pending'
        RETURNING id
        `,
        [ride.id]
      );
      if (upd.rowCount === 0) return null;

      await client.query(`DELETE FROM passenger_active_rides WHERE ride_id = $1`, [ride.id]);
      await client.query(
        `
        UPDATE ride_offers SET offer_status = 'EXPIRED', responded_at = NOW()
        WHERE ride_id = $1 AND offer_status = 'PENDING'
        `,
        [ride.id]
      );
      await client.query(
        `
        INSERT INTO ride_events (ride_id, event_type, actor_role, previous_status, new_status)
        VALUES ($1, 'NO_CAPTAIN_FOUND', 'system', 'pending', 'no_captain_found')
        `,
        [ride.id]
      );
      return ride.id;
    });

    return updatedId ? this.findById(updatedId, { includeOtp: false }) : null;
  },

  async getActiveRideForActor({ actorId, role }) {
    const pool = getPgPool({ admin: false });
    const actor =
      role === 'user'
        ? await pgPassengerRepository.findById(actorId)
        : await pgCaptainRepository.findById(actorId);
    if (!actor) return null;

    const filterCol = role === 'user' ? 'r.passenger_id' : 'r.captain_id';
    const statuses = role === 'user' ? ['pending', 'accepted', 'ongoing'] : ['accepted', 'ongoing'];

    const res = await pool.query(
      `
      SELECT ${RIDE_ENRICHED_COLS} ${RIDE_ENRICHED_FROM}
      WHERE ${filterCol} = $1 AND r.status = ANY($2::varchar[])
      ORDER BY r.created_at DESC
      LIMIT 1
      `,
      [actor.id, statuses]
    );
    const row = res.rows[0];
    if (!row) return null;
    const includeOtp = role === 'user' && row.status === 'accepted';
    return formatRideRow(row, { includeOtp });
  },

  async getRideHistoryForActor({ actorId, role, page = 1, limit = 10 }) {
    const safePage = Math.max(1, Number.parseInt(page, 10) || 1);
    const safeLimit = Math.min(50, Math.max(1, Number.parseInt(limit, 10) || 10));
    const offset = (safePage - 1) * safeLimit;

    const actor =
      role === 'user'
        ? await pgPassengerRepository.findById(actorId)
        : await pgCaptainRepository.findById(actorId);
    if (!actor) {
      return { rides: [], pagination: { page: safePage, limit: safeLimit, total: 0, pages: 0 } };
    }

    const filterCol = role === 'user' ? 'r.passenger_id' : 'r.captain_id';
    const pool = getPgPool({ admin: false });

    const [rowsRes, countRes] = await Promise.all([
      pool.query(
        `
        SELECT ${RIDE_ENRICHED_COLS} ${RIDE_ENRICHED_FROM}
        WHERE ${filterCol} = $1
        ORDER BY r.created_at DESC
        LIMIT $2 OFFSET $3
        `,
        [actor.id, safeLimit, offset]
      ),
      pool.query(`SELECT count(*)::int AS total FROM rides r WHERE ${filterCol} = $1`, [actor.id]),
    ]);

    const total = Number(countRes.rows[0]?.total || 0);
    return {
      rides: rowsRes.rows.map((r) => formatRideRow(r, { includeOtp: false })),
      pagination: {
        page: safePage,
        limit: safeLimit,
        total,
        totalPages: Math.ceil(total / safeLimit),
      },
    };
  },

  async getRejectedCaptainPublicIds(rideId) {
    const cond = resolveRideWhere(rideId, 1);
    if (!cond) return [];
    const pool = getPgPool({ admin: false });
    const res = await pool.query(
      `
      SELECT COALESCE(c.legacy_mongo_id, c.id::text) AS public_id
      FROM ride_offers ro
      JOIN rides r ON r.id = ro.ride_id
      JOIN captains c ON c.id = ro.captain_id
      WHERE ${cond.clause} AND ro.offer_status = 'REJECTED'
      `,
      [cond.value]
    );
    return res.rows.map((r) => r.public_id);
  },

  async hasActiveRideForCaptain(captainPublicId) {
    const cap = await pgCaptainRepository.findById(captainPublicId);
    if (!cap) return null;
    const pool = getPgPool({ admin: false });
    const res = await pool.query(
      `SELECT ride_id FROM captain_active_rides WHERE captain_id = $1 LIMIT 1`,
      [cap.id]
    );
    return res.rows[0]?.ride_id || null;
  },
};

export const pgAuthSecurityRepository = {
  async findAccountWithPasswordById({ id, accountType }) {
    const table = accountType === 'captain' ? 'captains' : 'passengers';
    const cond = resolveEntityWhere('e.id', 'e.legacy_mongo_id', id, 1);
    if (!cond) return null;
    const pool = getPgPool({ admin: false });
    const res = await pool.query(
      `
      SELECT
        e.id AS entity_id,
        e.legacy_mongo_id,
        u.id AS user_id,
        u.first_name,
        u.last_name,
        u.email,
        u.password_hash,
        u.role,
        u.account_status,
        u.token_version
      FROM ${table} e
      JOIN users u ON u.id = e.user_id
      WHERE ${cond.clause} AND u.deleted_at IS NULL
      LIMIT 1
      `,
      [cond.value]
    );
    return res.rows[0] || null;
  },

  async updatePasswordAndBumpTokenVersionByUserId({ userId, passwordHash }) {
    return withPgTransaction(async (client) => {
      const res = await client.query(
        `
        UPDATE users
        SET password_hash = $2,
            token_version = token_version + 1,
            updated_at = NOW()
        WHERE id = $1 AND deleted_at IS NULL
        RETURNING id, email, first_name, role, account_status, token_version
        `,
        [userId, passwordHash]
      );
      return res.rows[0] || null;
    });
  },

  async changePasswordAtomic({ userId, expectedTokenVersion, verifyCurrentPassword, newPasswordHash }) {
    return withPgTransaction(async (client) => {
      const res = await client.query(
        `
        SELECT id, email, first_name, password_hash, role, account_status, token_version
        FROM users
        WHERE id = $1 AND deleted_at IS NULL
        FOR UPDATE
        `,
        [userId]
      );
      const row = res.rows[0];
      if (!row) {
        return { error: new AppError(401, 'Account not found or no longer active', 'ACCOUNT_NOT_FOUND') };
      }
      if (row.account_status === 'suspended') {
        return { error: new AppError(403, 'Account has been suspended', 'ACCOUNT_SUSPENDED') };
      }
      if (Number(row.token_version) !== Number(expectedTokenVersion)) {
        return {
          error: new AppError(401, 'Session expired or superseded by another password change', 'SESSION_REVOKED'),
        };
      }
      const valid = await verifyCurrentPassword(row.password_hash);
      if (!valid) {
        return { error: new AppError(401, 'Current password is incorrect.', 'INVALID_CURRENT_PASSWORD') };
      }
      const updated = await client.query(
        `
        UPDATE users
        SET password_hash = $2,
            token_version = token_version + 1,
            updated_at = NOW()
        WHERE id = $1
        RETURNING id, email, first_name, role, account_status, token_version
        `,
        [userId, newPasswordHash]
      );
      return { user: updated.rows[0] };
    });
  },
};
