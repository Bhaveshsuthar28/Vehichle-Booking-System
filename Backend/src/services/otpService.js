import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { getPgPool, withPgTransaction } from '../config/database.pg.js';
import { getStorageClient } from '../database/health/db-health.service.js';
import {
  pgCaptainRepository,
  pgPassengerRepository,
} from '../database/repositories/pg.repositories.js';
import { getCanonicalVehicleCapacity } from '../config/vehicle.config.js';
import {
  assertValidIndianPlateOrThrow,
  verifyWithOfficialVehicleProvider,
} from './vehicleValidation.service.js';
import { CaptainModel } from '../Models/captain.model.js';
import { EmailOtpVerificationModel } from '../Models/EmailOtpVerification.model.js';
import { userModel } from '../Models/user.model.js';
import { VehicleVerificationAuditModel } from '../Models/VehicleVerificationAudit.model.js';
import { AppError } from '../utils/AppError.js';
import { logger } from '../utils/logger.js';
import { sendVerificationOtpEmail } from './emailService.js';

export const OTP_EXPIRY_MINUTES = Math.max(1, Number(process.env.OTP_EXPIRY_MINUTES || 5));
export const OTP_LENGTH = Math.max(4, Math.min(8, Number(process.env.OTP_LENGTH || 6)));
export const RESEND_COOLDOWN_SECONDS = 60;
export const MAX_OTP_ATTEMPTS = 5;
export const MAX_SENDS_PER_HOUR = 5;
const ONE_HOUR_MS = 60 * 60 * 1000;

export const normalizeEmail = (email) => String(email || '').trim().toLowerCase();

export const maskEmailAddress = (email) => {
  const clean = normalizeEmail(email);
  const atIdx = clean.indexOf('@');
  if (atIdx <= 0) return '***';
  const local = clean.slice(0, atIdx);
  const domain = clean.slice(atIdx + 1);
  if (local.length === 1) return `*@${domain}`;
  const maskedLen = Math.min(8, Math.max(3, local.length - 1));
  return `${local[0]}${'*'.repeat(maskedLen)}@${domain}`;
};

export const generateNumericOtp = (length = OTP_LENGTH) => {
  const max = 10 ** length;
  return randomInt(0, max).toString().padStart(length, '0');
};

const getHmacSecret = () => {
  const secret = process.env.OTP_HMAC_SECRET || process.env.JWT_SECRET;
  if (!secret) {
    throw new AppError(500, 'Server authentication configuration error', 'MISSING_SECRET');
  }
  return secret;
};

export const computeOtpHash = ({ otp, email, accountType }) => {
  return createHmac('sha256', getHmacSecret())
    .update(`${accountType}:${normalizeEmail(email)}:${String(otp)}`)
    .digest('hex');
};

const safeOtpEqual = (hexA, hexB) => {
  if (typeof hexA !== 'string' || typeof hexB !== 'string') return false;
  const bufA = Buffer.from(hexA, 'hex');
  const bufB = Buffer.from(hexB, 'hex');
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
};

export const createPendingVerificationToken = ({ email, accountType }) => {
  return jwt.sign(
    {
      purpose: 'email_otp_pending',
      email: normalizeEmail(email),
      accountType,
    },
    getHmacSecret(),
    { expiresIn: '60m' }
  );
};

export const decodePendingVerificationToken = (pendingToken) => {
  if (!pendingToken || typeof pendingToken !== 'string') {
    throw new AppError(
      401,
      'Verification session is missing or expired. Please start registration again.',
      'MISSING_PENDING_TOKEN'
    );
  }
  let decoded;
  try {
    decoded = jwt.verify(pendingToken, getHmacSecret());
  } catch {
    throw new AppError(
      401,
      'Verification session has expired. Please start registration again.',
      'INVALID_PENDING_TOKEN'
    );
  }
  if (
    decoded?.purpose !== 'email_otp_pending' ||
    !decoded?.email ||
    !['user', 'captain'].includes(decoded?.accountType)
  ) {
    throw new AppError(401, 'Invalid verification session', 'INVALID_PENDING_TOKEN');
  }
  return {
    email: normalizeEmail(decoded.email),
    accountType: decoded.accountType,
  };
};

const checkExistingAccountConflict = async ({ email, phone = null }) => {
  const cleanEmail = normalizeEmail(email);
  const cleanPhone = typeof phone === 'string' && phone.trim() ? phone.trim() : null;

  if (getStorageClient() === 'postgres') {
    const pool = getPgPool({ admin: false });
    const dupRes = await pool.query(
      `
      SELECT
        lower(email) = $1 AS email_match,
        ($2::text IS NOT NULL AND phone = $2) AS phone_match
      FROM users
      WHERE (lower(email) = $1 OR ($2::text IS NOT NULL AND phone = $2))
        AND deleted_at IS NULL
      LIMIT 1
      `,
      [cleanEmail, cleanPhone]
    );
    if (dupRes.rowCount > 0) {
      if (dupRes.rows[0].phone_match && !dupRes.rows[0].email_match) {
        throw new AppError(409, 'Phone number is already registered', 'PHONE_EXISTS');
      }
      throw new AppError(409, 'An account with this email already exists', 'EMAIL_EXISTS');
    }
    return;
  }

  const [existingUser, existingCaptain] = await Promise.all([
    userModel.findOne({ email: cleanEmail }).select('_id').lean(),
    CaptainModel.findOne({ email: cleanEmail }).select('_id').lean(),
  ]);
  if (existingUser || existingCaptain) {
    throw new AppError(409, 'An account with this email already exists', 'EMAIL_EXISTS');
  }

  if (cleanPhone) {
    const [phoneUser, phoneCaptain] = await Promise.all([
      userModel.findOne({ phone: cleanPhone }).select('_id').lean(),
      CaptainModel.findOne({ phone: cleanPhone }).select('_id').lean(),
    ]);
    if (phoneUser || phoneCaptain) {
      throw new AppError(409, 'Phone number is already registered', 'PHONE_EXISTS');
    }
  }
};

const sanitizeAccount = (doc) => {
  const obj = typeof doc?.toObject === 'function' ? doc.toObject() : { ...doc };
  delete obj.password;
  return obj;
};

const signAuthToken = (account, role) =>
  jwt.sign(
    { _id: account._id, role, tokenVersion: Number(account?.tokenVersion || 0) },
    process.env.JWT_SECRET,
    { expiresIn: '24h' }
  );

export const initiateRegistrationOtp = async ({
  accountType,
  fullname,
  email,
  phone = null,
  password,
  vehicle = null,
}) => {
  if (!['user', 'captain'].includes(accountType)) {
    throw new AppError(400, 'Unsupported registration account type', 'INVALID_ACCOUNT_TYPE');
  }

  const cleanEmail = normalizeEmail(email);
  await checkExistingAccountConflict({ email: cleanEmail, phone });

  let captainVehiclePayload = null;
  if (accountType === 'captain' && vehicle) {
    const cleanType = String(vehicle.vehicleType || '').trim().toLowerCase();
    const canonicalCapacity = getCanonicalVehicleCapacity(cleanType);
    if (!canonicalCapacity) {
      throw new AppError(400, 'Invalid vehicle type', 'INVALID_VEHICLE_TYPE');
    }
    if (
      vehicle.capacity !== undefined &&
      vehicle.capacity !== null &&
      vehicle.capacity !== '' &&
      Number(vehicle.capacity) !== canonicalCapacity
    ) {
      throw new AppError(
        400,
        `${cleanType.toUpperCase()} capacity is fixed at ${canonicalCapacity} passenger${canonicalCapacity === 1 ? '' : 's'}`,
        'INVALID_VEHICLE_CAPACITY'
      );
    }

    const plateValidation = assertValidIndianPlateOrThrow(vehicle.plate);
    const usePgCheck = getStorageClient() === 'postgres';
    const plateExists = usePgCheck
      ? await pgCaptainRepository.checkNormalizedPlateExists(plateValidation.normalizedPlate)
      : Boolean(
          await CaptainModel.findOne({
            $or: [
              { 'vehicle.normalizedPlate': plateValidation.normalizedPlate },
              { 'vehicle.plate': plateValidation.normalizedPlate },
            ],
          })
            .select('_id')
            .lean()
        );
    if (plateExists) {
      throw new AppError(409, 'Vehicle registration number is already registered', 'PLATE_EXISTS');
    }

    const officialResult = await verifyWithOfficialVehicleProvider({
      normalizedPlate: plateValidation.normalizedPlate,
    });

    captainVehiclePayload = {
      color: vehicle.color.trim(),
      plate: plateValidation.normalizedPlate,
      capacity: canonicalCapacity,
      vehicleType: cleanType,
      validationResult: plateValidation,
      officialResult,
    };
  }

  const passwordHash = await bcrypt.hash(password, 10);
  const pendingPayload = {
    firstname: fullname.firstname.trim(),
    lastname: fullname.lastname ? fullname.lastname.trim() : null,
    phone: typeof phone === 'string' && phone.trim() ? phone.trim() : null,
    passwordHash,
    ...(captainVehiclePayload ? { vehicle: captainVehiclePayload } : {}),
  };

  const otp = generateNumericOtp(OTP_LENGTH);
  const otpHash = computeOtpHash({ otp, email: cleanEmail, accountType });
  const now = new Date();
  const expiresAt = new Date(now.getTime() + OTP_EXPIRY_MINUTES * 60_000);
  const usePg = getStorageClient() === 'postgres';

  let priorSnapshot = null;

  if (usePg) {
    await withPgTransaction(async (client) => {
      const existingRes = await client.query(
        `SELECT * FROM email_otp_verifications WHERE email = $1 FOR UPDATE`,
        [cleanEmail]
      );
      const prev = existingRes.rows[0];
      let nextWindowCount = 1;
      let nextWindowStart = now;

      if (prev) {
        priorSnapshot = prev;
        const withinHour = now.getTime() - new Date(prev.send_window_started_at).getTime() < ONE_HOUR_MS;
        if (withinHour) {
          if (Number(prev.send_window_count) >= MAX_SENDS_PER_HOUR) {
            throw new AppError(
              429,
              'Maximum hourly verification emails reached for this address. Please try again later.',
              'OTP_RATE_LIMIT_EXCEEDED'
            );
          }
          nextWindowCount = Number(prev.send_window_count) + 1;
          nextWindowStart = new Date(prev.send_window_started_at);
        }
      }

      await client.query(
        `
        INSERT INTO email_otp_verifications (
          email, account_type, otp_hash, pending_payload, expires_at,
          attempts, resend_count, send_window_count, send_window_started_at,
          last_sent_at, verified_at, consumed_at, created_at, updated_at
        )
        VALUES ($1, $2, $3, $4::jsonb, $5, 0, 0, $6, $7, $8, NULL, NULL, $8, $8)
        ON CONFLICT (email) DO UPDATE
          SET account_type = EXCLUDED.account_type,
              otp_hash = EXCLUDED.otp_hash,
              pending_payload = EXCLUDED.pending_payload,
              expires_at = EXCLUDED.expires_at,
              attempts = 0,
              resend_count = 0,
              send_window_count = EXCLUDED.send_window_count,
              send_window_started_at = EXCLUDED.send_window_started_at,
              last_sent_at = EXCLUDED.last_sent_at,
              verified_at = NULL,
              consumed_at = NULL,
              updated_at = EXCLUDED.updated_at
        `,
        [
          cleanEmail,
          accountType,
          otpHash,
          JSON.stringify(pendingPayload),
          expiresAt,
          nextWindowCount,
          nextWindowStart,
          now,
        ]
      );
    });
  } else {
    const prev = await EmailOtpVerificationModel.findOne({ email: cleanEmail }).lean();
    let nextWindowCount = 1;
    let nextWindowStart = now;
    if (prev) {
      priorSnapshot = prev;
      const withinHour = now.getTime() - new Date(prev.send_window_started_at).getTime() < ONE_HOUR_MS;
      if (withinHour) {
        if (Number(prev.send_window_count) >= MAX_SENDS_PER_HOUR) {
          throw new AppError(
            429,
            'Maximum hourly verification emails reached for this address. Please try again later.',
            'OTP_RATE_LIMIT_EXCEEDED'
          );
        }
        nextWindowCount = Number(prev.send_window_count) + 1;
        nextWindowStart = new Date(prev.send_window_started_at);
      }
    }

    await EmailOtpVerificationModel.findOneAndUpdate(
      { email: cleanEmail },
      {
        $set: {
          account_type: accountType,
          otp_hash: otpHash,
          pending_payload: pendingPayload,
          expires_at: expiresAt,
          attempts: 0,
          resend_count: 0,
          send_window_count: nextWindowCount,
          send_window_started_at: nextWindowStart,
          last_sent_at: now,
          verified_at: null,
          consumed_at: null,
        },
      },
      { upsert: true, new: true }
    );
  }

  try {
    await sendVerificationOtpEmail({
      toEmail: cleanEmail,
      recipientName: pendingPayload.firstname,
      otp,
      expiryMinutes: OTP_EXPIRY_MINUTES,
      accountType,
    });
  } catch (err) {
    // Do not leave a newly-minted undelivered OTP active if email failed to send
    try {
      if (usePg) {
        const pool = getPgPool({ admin: false });
        if (priorSnapshot) {
          await pool.query(
            `
            UPDATE email_otp_verifications
            SET send_window_count = $2, otp_hash = $3, expires_at = $4, updated_at = NOW()
            WHERE email = $1
            `,
            [
              cleanEmail,
              priorSnapshot.send_window_count,
              priorSnapshot.otp_hash,
              priorSnapshot.expires_at,
            ]
          );
        } else {
          await pool.query(`DELETE FROM email_otp_verifications WHERE email = $1`, [cleanEmail]);
        }
      } else if (!priorSnapshot) {
        await EmailOtpVerificationModel.deleteOne({ email: cleanEmail });
      }
    } catch (cleanupErr) {
      logger.warn('Failed to roll back unsent OTP state', { message: cleanupErr?.message });
    }
    throw err;
  }

  const pendingToken = createPendingVerificationToken({ email: cleanEmail, accountType });

  return {
    status: 'otp_sent',
    message: 'Verification OTP sent to your email address.',
    pendingToken,
    maskedEmail: maskEmailAddress(cleanEmail),
    accountType,
    expiresInSeconds: OTP_EXPIRY_MINUTES * 60,
    expiresAt: expiresAt.toISOString(),
    resendCooldownSeconds: RESEND_COOLDOWN_SECONDS,
  };
};

export const resendRegistrationOtp = async ({ pendingToken }) => {
  const { email, accountType } = decodePendingVerificationToken(pendingToken);
  await checkExistingAccountConflict({ email });

  const now = new Date();
  const expiresAt = new Date(now.getTime() + OTP_EXPIRY_MINUTES * 60_000);
  const newOtp = generateNumericOtp(OTP_LENGTH);
  const newOtpHash = computeOtpHash({ otp: newOtp, email, accountType });
  const usePg = getStorageClient() === 'postgres';

  let recipientName = 'Rider';
  let prevState = null;

  if (usePg) {
    await withPgTransaction(async (client) => {
      const res = await client.query(
        `SELECT * FROM email_otp_verifications WHERE email = $1 FOR UPDATE`,
        [email]
      );
      const record = res.rows[0];
      if (!record || record.consumed_at) {
        throw new AppError(
          404,
          'No active pending registration found. Please register again.',
          'PENDING_NOT_FOUND'
        );
      }
      if (record.account_type !== accountType) {
        throw new AppError(403, 'Account type mismatch for pending verification.', 'ROLE_MISMATCH');
      }

      const elapsedSec = Math.floor((now.getTime() - new Date(record.last_sent_at).getTime()) / 1000);
      if (elapsedSec < RESEND_COOLDOWN_SECONDS) {
        const retryAfter = RESEND_COOLDOWN_SECONDS - elapsedSec;
        throw new AppError(
          429,
          `Please wait ${retryAfter}s before requesting a new verification code.`,
          'OTP_COOLDOWN_ACTIVE',
          { retryAfterSeconds: retryAfter }
        );
      }

      const withinHour = now.getTime() - new Date(record.send_window_started_at).getTime() < ONE_HOUR_MS;
      let nextWindowCount = 1;
      let nextWindowStart = now;
      if (withinHour) {
        if (Number(record.send_window_count) >= MAX_SENDS_PER_HOUR) {
          throw new AppError(
            429,
            'Maximum OTP send limit reached for this email in the last hour.',
            'OTP_RATE_LIMIT_EXCEEDED'
          );
        }
        nextWindowCount = Number(record.send_window_count) + 1;
        nextWindowStart = new Date(record.send_window_started_at);
      }

      prevState = record;
      recipientName = record.pending_payload?.firstname || 'Rider';

      await client.query(
        `
        UPDATE email_otp_verifications
        SET otp_hash = $2,
            expires_at = $3,
            attempts = 0,
            resend_count = resend_count + 1,
            send_window_count = $4,
            send_window_started_at = $5,
            last_sent_at = $6,
            updated_at = $6
        WHERE email = $1
        `,
        [email, newOtpHash, expiresAt, nextWindowCount, nextWindowStart, now]
      );
    });
  } else {
    const record = await EmailOtpVerificationModel.findOne({ email }).lean();
    if (!record || record.consumed_at) {
      throw new AppError(
        404,
        'No active pending registration found. Please register again.',
        'PENDING_NOT_FOUND'
      );
    }
    if (record.account_type !== accountType) {
      throw new AppError(403, 'Account type mismatch for pending verification.', 'ROLE_MISMATCH');
    }

    const elapsedSec = Math.floor((now.getTime() - new Date(record.last_sent_at).getTime()) / 1000);
    if (elapsedSec < RESEND_COOLDOWN_SECONDS) {
      const retryAfter = RESEND_COOLDOWN_SECONDS - elapsedSec;
      throw new AppError(
        429,
        `Please wait ${retryAfter}s before requesting a new verification code.`,
        'OTP_COOLDOWN_ACTIVE',
        { retryAfterSeconds: retryAfter }
      );
    }

    const withinHour = now.getTime() - new Date(record.send_window_started_at).getTime() < ONE_HOUR_MS;
    let nextWindowCount = 1;
    let nextWindowStart = now;
    if (withinHour) {
      if (Number(record.send_window_count) >= MAX_SENDS_PER_HOUR) {
        throw new AppError(
          429,
          'Maximum OTP send limit reached for this email in the last hour.',
          'OTP_RATE_LIMIT_EXCEEDED'
        );
      }
      nextWindowCount = Number(record.send_window_count) + 1;
      nextWindowStart = new Date(record.send_window_started_at);
    }

    prevState = record;
    recipientName = record.pending_payload?.firstname || 'Rider';

    await EmailOtpVerificationModel.updateOne(
      { email },
      {
        $set: {
          otp_hash: newOtpHash,
          expires_at: expiresAt,
          attempts: 0,
          send_window_count: nextWindowCount,
          send_window_started_at: nextWindowStart,
          last_sent_at: now,
        },
        $inc: { resend_count: 1 },
      }
    );
  }

  try {
    await sendVerificationOtpEmail({
      toEmail: email,
      recipientName,
      otp: newOtp,
      expiryMinutes: OTP_EXPIRY_MINUTES,
      accountType,
    });
  } catch (err) {
    // Restore previous state if SMTP delivery failed so user isn't penalized
    try {
      if (usePg && prevState) {
        await getPgPool({ admin: false }).query(
          `
          UPDATE email_otp_verifications
          SET otp_hash = $2, expires_at = $3, resend_count = $4, send_window_count = $5, last_sent_at = $6, updated_at = NOW()
          WHERE email = $1
          `,
          [
            email,
            prevState.otp_hash,
            prevState.expires_at,
            prevState.resend_count,
            prevState.send_window_count,
            prevState.last_sent_at,
          ]
        );
      }
    } catch {
      // Best-effort restore
    }
    throw err;
  }

  return {
    status: 'otp_resent',
    message: 'A new verification code has been sent to your email.',
    maskedEmail: maskEmailAddress(email),
    accountType,
    expiresInSeconds: OTP_EXPIRY_MINUTES * 60,
    expiresAt: expiresAt.toISOString(),
    resendCooldownSeconds: RESEND_COOLDOWN_SECONDS,
  };
};

export const verifyRegistrationOtpAndActivate = async ({ pendingToken, otp }) => {
  const { email, accountType } = decodePendingVerificationToken(pendingToken);
  const cleanOtp = String(otp || '').trim();
  const otpPattern = new RegExp(`^\\d{${OTP_LENGTH}}$`);
  if (!otpPattern.test(cleanOtp)) {
    throw new AppError(400, `OTP must be a ${OTP_LENGTH}-digit numeric code`, 'INVALID_OTP_FORMAT');
  }

  const expectedHash = computeOtpHash({ otp: cleanOtp, email, accountType });
  const now = new Date();
  const usePg = getStorageClient() === 'postgres';

  if (usePg) {
    const outcome = await withPgTransaction(async (client) => {
      const res = await client.query(
        `SELECT * FROM email_otp_verifications WHERE email = $1 FOR UPDATE`,
        [email]
      );
      const record = res.rows[0];
      if (!record) {
        return {
          error: new AppError(
            400,
            'No pending verification found or session expired. Please register again.',
            'OTP_NOT_FOUND'
          ),
        };
      }
      if (record.account_type !== accountType) {
        return {
          error: new AppError(
            403,
            'Verification token does not match requested registration role.',
            'ROLE_MISMATCH'
          ),
        };
      }
      if (record.consumed_at || record.verified_at) {
        return {
          error: new AppError(409, 'This verification OTP has already been used.', 'OTP_ALREADY_USED'),
        };
      }
      if (new Date(record.expires_at).getTime() <= now.getTime()) {
        return {
          error: new AppError(
            400,
            'Verification code has expired. Please request a new OTP.',
            'OTP_EXPIRED'
          ),
        };
      }
      if (Number(record.attempts) >= MAX_OTP_ATTEMPTS) {
        return {
          error: new AppError(
            429,
            'Maximum verification attempts exceeded. Please request a new OTP.',
            'OTP_MAX_ATTEMPTS'
          ),
        };
      }

      if (!safeOtpEqual(record.otp_hash, expectedHash)) {
        const nextAttempts = Number(record.attempts) + 1;
        await client.query(
          `UPDATE email_otp_verifications SET attempts = $2, updated_at = $3 WHERE email = $1`,
          [email, nextAttempts, now]
        );
        const remaining = Math.max(0, MAX_OTP_ATTEMPTS - nextAttempts);
        if (remaining === 0) {
          return {
            error: new AppError(
              429,
              'Maximum verification attempts exceeded. Please request a new OTP.',
              'OTP_MAX_ATTEMPTS',
              { attemptsRemaining: 0 }
            ),
          };
        }
        return {
          error: new AppError(401, 'Incorrect verification OTP.', 'INVALID_OTP', {
            attemptsRemaining: remaining,
          }),
        };
      }

      // Atomically mark OTP verified & consumed and strip pending passwordHash
      const consRes = await client.query(
        `
        UPDATE email_otp_verifications
        SET verified_at = $2,
            consumed_at = $2,
            pending_payload = pending_payload - 'passwordHash',
            updated_at = $2
        WHERE email = $1 AND consumed_at IS NULL AND verified_at IS NULL
        RETURNING id
        `,
        [email, now]
      );
      if (consRes.rowCount === 0) {
        return {
          error: new AppError(409, 'This verification OTP has already been used.', 'OTP_ALREADY_USED'),
        };
      }

      return { payload: record.pending_payload };
    });

    if (outcome.error) {
      throw outcome.error;
    }

    const p = outcome.payload;
    if (accountType === 'user') {
      const user = await pgPassengerRepository.create({
        firstname: p.firstname,
        lastname: p.lastname,
        email,
        phone: p.phone || null,
        passwordHash: p.passwordHash,
      });
      const token = signAuthToken(user, 'user');
      return { accountType, token, user: sanitizeAccount(user) };
    }

    const captain = await pgCaptainRepository.create({
      firstname: p.firstname,
      lastname: p.lastname,
      email,
      phone: p.phone || null,
      passwordHash: p.passwordHash,
      color: p.vehicle.color,
      plate: p.vehicle.plate,
      vehicleType: p.vehicle.vehicleType,
      validationResult: p.vehicle.validationResult || null,
      officialResult: p.vehicle.officialResult || null,
    });
    const token = signAuthToken(captain, 'captain');
    return { accountType, token, captain: sanitizeAccount(captain) };
  }

  // MongoDB atomic verification path
  const record = await EmailOtpVerificationModel.findOne({ email }).lean();
  if (!record) {
    throw new AppError(
      400,
      'No pending verification found or session expired. Please register again.',
      'OTP_NOT_FOUND'
    );
  }
  if (record.account_type !== accountType) {
    throw new AppError(403, 'Verification token does not match requested registration role.', 'ROLE_MISMATCH');
  }
  if (record.consumed_at || record.verified_at) {
    throw new AppError(409, 'This verification OTP has already been used.', 'OTP_ALREADY_USED');
  }
  if (new Date(record.expires_at).getTime() <= now.getTime()) {
    throw new AppError(400, 'Verification code has expired. Please request a new OTP.', 'OTP_EXPIRED');
  }
  if (Number(record.attempts) >= MAX_OTP_ATTEMPTS) {
    throw new AppError(
      429,
      'Maximum verification attempts exceeded. Please request a new OTP.',
      'OTP_MAX_ATTEMPTS'
    );
  }

  if (!safeOtpEqual(record.otp_hash, expectedHash)) {
    const updated = await EmailOtpVerificationModel.findOneAndUpdate(
      { email, consumed_at: null },
      { $inc: { attempts: 1 } },
      { new: true }
    ).lean();
    const remaining = Math.max(0, MAX_OTP_ATTEMPTS - Number(updated?.attempts || MAX_OTP_ATTEMPTS));
    if (remaining === 0) {
      throw new AppError(
        429,
        'Maximum verification attempts exceeded. Please request a new OTP.',
        'OTP_MAX_ATTEMPTS',
        { attemptsRemaining: 0 }
      );
    }
    throw new AppError(401, 'Incorrect verification OTP.', 'INVALID_OTP', {
      attemptsRemaining: remaining,
    });
  }

  const consumed = await EmailOtpVerificationModel.findOneAndUpdate(
    {
      email,
      account_type: accountType,
      consumed_at: null,
      verified_at: null,
      expires_at: { $gt: now },
      attempts: { $lt: MAX_OTP_ATTEMPTS },
    },
    {
      $set: { verified_at: now, consumed_at: now },
      $unset: { 'pending_payload.passwordHash': '' },
    },
    { new: false }
  ).lean();

  if (!consumed) {
    throw new AppError(409, 'This verification OTP has already been used.', 'OTP_ALREADY_USED');
  }

  const p = consumed.pending_payload;
  if (accountType === 'user') {
    const user = await userModel.create({
      fullname: { firstname: p.firstname, ...(p.lastname ? { lastname: p.lastname } : {}) },
      email,
      ...(p.phone ? { phone: p.phone } : {}),
      password: p.passwordHash,
      emailVerified: true,
      emailVerifiedAt: now,
    });
    const token = user.generateAuthToken();
    return { accountType, token, user: sanitizeAccount(user) };
  }

  const vInfo = p.vehicle?.validationResult || assertValidIndianPlateOrThrow(p.vehicle?.plate);
  const oInfo = p.vehicle?.officialResult || null;
  const canonicalCap = getCanonicalVehicleCapacity(p.vehicle.vehicleType) || Number(p.vehicle.capacity);

  let captain;
  try {
    captain = await CaptainModel.create({
      fullname: { firstname: p.firstname, ...(p.lastname ? { lastname: p.lastname } : {}) },
      email,
      ...(p.phone ? { phone: p.phone } : {}),
      password: p.passwordHash,
      vehicle: {
        color: p.vehicle.color,
        plate: vInfo.normalizedPlate,
        normalizedPlate: vInfo.normalizedPlate,
        registrationFormat: vInfo.registrationFormat,
        stateCode: vInfo.stateCode || null,
        rtoCode: vInfo.rtoCode || null,
        validationLevel: oInfo?.validationLevel || vInfo.validationLevel,
        officialVerificationStatus: oInfo?.officialVerificationStatus || vInfo.officialVerificationStatus,
        externalVerificationRef: oInfo?.externalRef || null,
        verifiedAt: oInfo?.verified ? now : null,
        capacity: canonicalCap,
        vehicleType: p.vehicle.vehicleType,
      },
      emailVerified: true,
      emailVerifiedAt: now,
      identityVerificationStatus: 'pending',
    });
  } catch (err) {
    if (err?.code === 11000 && String(err?.message || '').includes('normalizedPlate')) {
      throw new AppError(409, 'Vehicle registration number is already registered', 'PLATE_EXISTS');
    }
    throw err;
  }

  await VehicleVerificationAuditModel.create({
    captain_id: captain._id,
    previous_plate: null,
    new_plate: vInfo.normalizedPlate,
    registration_format: vInfo.registrationFormat,
    validation_level: captain.vehicle.validationLevel,
    official_verification_status: captain.vehicle.officialVerificationStatus,
    provider: oInfo?.provider || null,
    external_ref: oInfo?.externalRef || null,
    actor_role: 'captain',
    notes: oInfo?.message || vInfo.statusMessage || 'Initial vehicle registration',
  });

  const token = captain.generateAuthToken();
  return { accountType, token, captain: sanitizeAccount(captain) };
};

export const getEmailVerificationStatus = async ({ pendingToken }) => {
  const { email, accountType } = decodePendingVerificationToken(pendingToken);
  const now = Date.now();
  const usePg = getStorageClient() === 'postgres';

  const record = usePg
    ? (
        await getPgPool({ admin: false }).query(
          `SELECT email, account_type, expires_at, attempts, last_sent_at, verified_at, consumed_at FROM email_otp_verifications WHERE email = $1 LIMIT 1`,
          [email]
        )
      ).rows[0]
    : await EmailOtpVerificationModel.findOne({ email }).lean();

  if (!record || record.account_type !== accountType) {
    return {
      pending: false,
      verified: false,
      maskedEmail: maskEmailAddress(email),
      accountType,
    };
  }

  const expiresMs = new Date(record.expires_at).getTime();
  const lastSentMs = new Date(record.last_sent_at).getTime();
  const secondsRemaining = Math.max(0, Math.floor((expiresMs - now) / 1000));
  const cooldownRemainingSeconds = Math.max(
    0,
    RESEND_COOLDOWN_SECONDS - Math.floor((now - lastSentMs) / 1000)
  );

  return {
    pending: !record.consumed_at && secondsRemaining > 0,
    expired: !record.consumed_at && secondsRemaining === 0,
    verified: Boolean(record.verified_at),
    maskedEmail: maskEmailAddress(email),
    accountType,
    expiresAt: new Date(record.expires_at).toISOString(),
    secondsRemaining,
    cooldownRemainingSeconds,
    attemptsRemaining: Math.max(0, MAX_OTP_ATTEMPTS - Number(record.attempts || 0)),
  };
};

export const cleanupExpiredPendingRegistrations = async () => {
  const cutoff = new Date(Date.now() - 2 * ONE_HOUR_MS);
  if (getStorageClient() === 'postgres') {
    const res = await getPgPool({ admin: false }).query(
      `DELETE FROM email_otp_verifications WHERE expires_at < $1`,
      [cutoff]
    );
    return { deleted: res.rowCount || 0 };
  }
  const res = await EmailOtpVerificationModel.deleteMany({ expires_at: { $lt: cutoff } });
  return { deleted: res.deletedCount || 0 };
};
