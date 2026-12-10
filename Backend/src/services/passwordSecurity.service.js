import { createHmac, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { withPgTransaction, getPgPool } from '../config/database.pg.js';
import { getStorageClient } from '../database/health/db-health.service.js';
import {
  pgAuthSecurityRepository,
  pgCaptainRepository,
  pgPassengerRepository,
  pgTokenRepository,
  sha256Hex,
} from '../database/repositories/pg.repositories.js';
import { blackListToken } from '../Models/blackListToken.model.js';
import { CaptainModel } from '../Models/captain.model.js';
import { PasswordResetOtpModel } from '../Models/PasswordResetOtp.model.js';
import { userModel } from '../Models/user.model.js';
import {
  sendPasswordChangedNotificationEmail,
  sendPasswordResetOtpEmail,
} from './emailService.js';
import { incrementMetric } from './metrics.service.js';
import { normalizeEmail } from './otpService.js';
import { AppError } from '../utils/AppError.js';
import { logger } from '../utils/logger.js';

const RESET_OTP_EXPIRY_MINUTES = Math.max(1, Number(process.env.OTP_EXPIRY_MINUTES || 5));
const RESET_OTP_LENGTH = Math.max(4, Math.min(8, Number(process.env.OTP_LENGTH || 6)));
const RESET_COOLDOWN_SECONDS = 60;
const RESET_MAX_ATTEMPTS = 5;
const RESET_MAX_SENDS_PER_HOUR = 5;
const ONE_HOUR_MS = 60 * 60 * 1000;

const GENERIC_FORGOT_RESPONSE = {
  status: 'ok',
  message: 'If an active account matches that email, a password reset verification code has been sent.',
};

const getResetSecret = () => {
  const secret = process.env.OTP_HMAC_SECRET || process.env.JWT_SECRET;
  if (!secret) {
    throw new AppError(500, 'Server authentication configuration error', 'MISSING_SECRET');
  }
  return secret;
};

const computeResetOtpHash = ({ otp, email, accountType }) =>
  createHmac('sha256', getResetSecret())
    .update(`reset:${accountType}:${normalizeEmail(email)}:${String(otp)}`)
    .digest('hex');

const safeHexEqual = (a, b) => {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'hex');
  const bufB = Buffer.from(b, 'hex');
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
};

const generateNumericOtp = (length = RESET_OTP_LENGTH) =>
  randomInt(0, 10 ** length).toString().padStart(length, '0');

const findActiveAccountForReset = async ({ email, accountType }) => {
  const cleanEmail = normalizeEmail(email);
  const usePg = getStorageClient() === 'postgres';

  if (usePg) {
    const account =
      accountType === 'captain'
        ? await pgCaptainRepository.findByEmail(cleanEmail, { includePassword: true })
        : await pgPassengerRepository.findByEmail(cleanEmail, { includePassword: true });
    if (!account || account.accountStatus !== 'active') return null;
    return {
      userId: account.userId,
      entityId: account._id,
      email: cleanEmail,
      firstname: account.fullname?.firstname || 'Rider',
      passwordHash: account.password,
    };
  }

  const Model = accountType === 'captain' ? CaptainModel : userModel;
  const doc = await Model.findOne({ email: cleanEmail }).select('+password').lean();
  if (!doc || doc.accountStatus === 'suspended' || doc.accountStatus === 'deleted') {
    return null;
  }
  return {
    userId: doc._id.toString(),
    entityId: doc._id.toString(),
    email: cleanEmail,
    firstname: doc.fullname?.firstname || 'Rider',
    passwordHash: doc.password,
  };
};

export const initiatePasswordResetOtp = async ({ email, accountType = 'user' }) => {
  const cleanEmail = normalizeEmail(email);
  if (accountType !== 'user' && accountType !== 'captain') {
    throw new AppError(400, 'Invalid account type', 'INVALID_ACCOUNT_TYPE');
  }

  const account = await findActiveAccountForReset({ email: cleanEmail, accountType });
  if (!account) {
    // Anti-enumeration: identical external response & status
    return { ...GENERIC_FORGOT_RESPONSE };
  }

  const otp = generateNumericOtp();
  const otpHash = computeResetOtpHash({ otp, email: cleanEmail, accountType });
  const now = new Date();
  const expiresAt = new Date(now.getTime() + RESET_OTP_EXPIRY_MINUTES * 60 * 1000);
  const usePg = getStorageClient() === 'postgres';

  if (usePg) {
    await withPgTransaction(async (client) => {
      const existing = await client.query(
        `SELECT * FROM password_reset_otps WHERE email = $1 AND account_type = $2 FOR UPDATE`,
        [cleanEmail, accountType]
      );
      const row = existing.rows[0];
      if (row) {
        const elapsed = Math.floor((now.getTime() - new Date(row.last_sent_at).getTime()) / 1000);
        if (!row.consumed_at && elapsed < RESET_COOLDOWN_SECONDS) {
          const retryAfter = RESET_COOLDOWN_SECONDS - elapsed;
          throw new AppError(
            429,
            `Please wait ${retryAfter}s before requesting another reset code.`,
            'RESET_COOLDOWN_ACTIVE',
            { retryAfterSeconds: retryAfter }
          );
        }
        const withinHour =
          now.getTime() - new Date(row.send_window_started_at).getTime() < ONE_HOUR_MS;
        let nextCount = 1;
        let nextStart = now;
        if (withinHour) {
          if (Number(row.send_window_count) >= RESET_MAX_SENDS_PER_HOUR) {
            throw new AppError(
              429,
              'Maximum password reset code requests reached for this hour.',
              'RESET_RATE_LIMIT_EXCEEDED'
            );
          }
          nextCount = Number(row.send_window_count) + 1;
          nextStart = new Date(row.send_window_started_at);
        }

        await client.query(
          `
          UPDATE password_reset_otps
          SET otp_hash = $3,
              reset_token_hash = NULL,
              expires_at = $4,
              reset_expires_at = NULL,
              attempts = 0,
              send_window_count = $5,
              send_window_started_at = $6,
              last_sent_at = $7,
              verified_at = NULL,
              consumed_at = NULL,
              updated_at = $7
          WHERE email = $1 AND account_type = $2
          `,
          [cleanEmail, accountType, otpHash, expiresAt, nextCount, nextStart, now]
        );
      } else {
        await client.query(
          `
          INSERT INTO password_reset_otps (
            email, account_type, otp_hash, expires_at, attempts,
            send_window_count, send_window_started_at, last_sent_at
          ) VALUES ($1, $2, $3, $4, 0, 1, $5, $5)
          `,
          [cleanEmail, accountType, otpHash, expiresAt, now]
        );
      }
    });
  } else {
    const existing = await PasswordResetOtpModel.findOne({ email: cleanEmail, account_type: accountType }).lean();
    if (existing) {
      const elapsed = Math.floor((now.getTime() - new Date(existing.last_sent_at).getTime()) / 1000);
      if (!existing.consumed_at && elapsed < RESET_COOLDOWN_SECONDS) {
        const retryAfter = RESET_COOLDOWN_SECONDS - elapsed;
        throw new AppError(
          429,
          `Please wait ${retryAfter}s before requesting another reset code.`,
          'RESET_COOLDOWN_ACTIVE',
          { retryAfterSeconds: retryAfter }
        );
      }
      const withinHour =
        now.getTime() - new Date(existing.send_window_started_at).getTime() < ONE_HOUR_MS;
      let nextCount = 1;
      let nextStart = now;
      if (withinHour) {
        if (Number(existing.send_window_count) >= RESET_MAX_SENDS_PER_HOUR) {
          throw new AppError(
            429,
            'Maximum password reset code requests reached for this hour.',
            'RESET_RATE_LIMIT_EXCEEDED'
          );
        }
        nextCount = Number(existing.send_window_count) + 1;
        nextStart = new Date(existing.send_window_started_at);
      }
      await PasswordResetOtpModel.updateOne(
        { email: cleanEmail, account_type: accountType },
        {
          $set: {
            otp_hash: otpHash,
            reset_token_hash: null,
            expires_at: expiresAt,
            reset_expires_at: null,
            attempts: 0,
            send_window_count: nextCount,
            send_window_started_at: nextStart,
            last_sent_at: now,
            verified_at: null,
            consumed_at: null,
          },
        }
      );
    } else {
      await PasswordResetOtpModel.create({
        email: cleanEmail,
        account_type: accountType,
        otp_hash: otpHash,
        expires_at: expiresAt,
        attempts: 0,
        send_window_count: 1,
        send_window_started_at: now,
        last_sent_at: now,
      });
    }
  }

  try {
    await sendPasswordResetOtpEmail({
      toEmail: cleanEmail,
      recipientName: account.firstname,
      otp,
      expiryMinutes: RESET_OTP_EXPIRY_MINUTES,
      accountType,
    });
  } catch (mailError) {
    // Clean unsent OTP so user isn't locked out after SMTP failure
    if (usePg) {
      await getPgPool({ admin: false })
        .query(`DELETE FROM password_reset_otps WHERE email = $1 AND account_type = $2`, [
          cleanEmail,
          accountType,
        ])
        .catch(() => {});
    } else {
      await PasswordResetOtpModel.deleteOne({ email: cleanEmail, account_type: accountType }).catch(
        () => {}
      );
    }
    throw mailError;
  }

  return { ...GENERIC_FORGOT_RESPONSE };
};

export const verifyPasswordResetOtp = async ({ email, accountType = 'user', otp }) => {
  const cleanEmail = normalizeEmail(email);
  if (accountType !== 'user' && accountType !== 'captain') {
    throw new AppError(400, 'Invalid account type', 'INVALID_ACCOUNT_TYPE');
  }

  const cleanOtp = String(otp || '').trim();
  const expectedHash = computeResetOtpHash({ otp: cleanOtp, email: cleanEmail, accountType });
  const now = new Date();
  const resetId = randomUUID();
  const resetTokenHash = sha256Hex(resetId);
  const resetExpiresAt = new Date(now.getTime() + 10 * 60 * 1000);
  const usePg = getStorageClient() === 'postgres';

  const evaluateResult = async () => {
    if (usePg) {
      return withPgTransaction(async (client) => {
        const res = await client.query(
          `SELECT * FROM password_reset_otps WHERE email = $1 AND account_type = $2 FOR UPDATE`,
          [cleanEmail, accountType]
        );
        const rec = res.rows[0];
        if (!rec) {
          return {
            error: new AppError(400, 'Invalid or expired reset code.', 'RESET_OTP_INVALID'),
          };
        }
        if (rec.consumed_at || rec.verified_at) {
          return {
            error: new AppError(409, 'This reset code has already been used.', 'RESET_OTP_ALREADY_USED'),
          };
        }
        if (new Date(rec.expires_at).getTime() <= now.getTime()) {
          return {
            error: new AppError(400, 'Password reset code has expired.', 'RESET_OTP_EXPIRED'),
          };
        }
        if (Number(rec.attempts) >= RESET_MAX_ATTEMPTS) {
          return {
            error: new AppError(429, 'Maximum reset code attempts exceeded.', 'RESET_OTP_MAX_ATTEMPTS'),
          };
        }

        if (!safeHexEqual(rec.otp_hash, expectedHash)) {
          const nextAttempts = Number(rec.attempts) + 1;
          await client.query(
            `UPDATE password_reset_otps SET attempts = $3, updated_at = NOW() WHERE email = $1 AND account_type = $2`,
            [cleanEmail, accountType, nextAttempts]
          );
          const remaining = Math.max(0, RESET_MAX_ATTEMPTS - nextAttempts);
          if (remaining === 0) {
            return {
              error: new AppError(
                429,
                'Maximum reset code attempts exceeded.',
                'RESET_OTP_MAX_ATTEMPTS',
                { attemptsRemaining: 0 }
              ),
            };
          }
          return {
            error: new AppError(401, 'Incorrect reset code.', 'RESET_OTP_INVALID', {
              attemptsRemaining: remaining,
            }),
          };
        }

        await client.query(
          `
          UPDATE password_reset_otps
          SET verified_at = $3, reset_token_hash = $4, reset_expires_at = $5, updated_at = $3
          WHERE email = $1 AND account_type = $2
          `,
          [cleanEmail, accountType, now, resetTokenHash, resetExpiresAt]
        );
        return { ok: true };
      });
    }

    const rec = await PasswordResetOtpModel.findOne({
      email: cleanEmail,
      account_type: accountType,
    }).lean();
    if (!rec) {
      return { error: new AppError(400, 'Invalid or expired reset code.', 'RESET_OTP_INVALID') };
    }
    if (rec.consumed_at || rec.verified_at) {
      return {
        error: new AppError(409, 'This reset code has already been used.', 'RESET_OTP_ALREADY_USED'),
      };
    }
    if (new Date(rec.expires_at).getTime() <= now.getTime()) {
      return { error: new AppError(400, 'Password reset code has expired.', 'RESET_OTP_EXPIRED') };
    }
    if (Number(rec.attempts) >= RESET_MAX_ATTEMPTS) {
      return {
        error: new AppError(429, 'Maximum reset code attempts exceeded.', 'RESET_OTP_MAX_ATTEMPTS'),
      };
    }
    if (!safeHexEqual(rec.otp_hash, expectedHash)) {
      const updated = await PasswordResetOtpModel.findOneAndUpdate(
        { email: cleanEmail, account_type: accountType, consumed_at: null },
        { $inc: { attempts: 1 } },
        { new: true }
      ).lean();
      const remaining = Math.max(0, RESET_MAX_ATTEMPTS - Number(updated?.attempts || RESET_MAX_ATTEMPTS));
      if (remaining === 0) {
        return {
          error: new AppError(429, 'Maximum reset code attempts exceeded.', 'RESET_OTP_MAX_ATTEMPTS', {
            attemptsRemaining: 0,
          }),
        };
      }
      return {
        error: new AppError(401, 'Incorrect reset code.', 'RESET_OTP_INVALID', {
          attemptsRemaining: remaining,
        }),
      };
    }

    const locked = await PasswordResetOtpModel.findOneAndUpdate(
      {
        email: cleanEmail,
        account_type: accountType,
        consumed_at: null,
        verified_at: null,
        expires_at: { $gt: now },
        attempts: { $lt: RESET_MAX_ATTEMPTS },
      },
      { $set: { verified_at: now, reset_token_hash: resetTokenHash, reset_expires_at: resetExpiresAt } },
      { new: true }
    ).lean();
    if (!locked) {
      return {
        error: new AppError(409, 'This reset code has already been used.', 'RESET_OTP_ALREADY_USED'),
      };
    }
    return { ok: true };
  };

  const outcome = await evaluateResult();
  if (outcome.error) {
    incrementMetric('auth_failures').catch(() => {});
    throw outcome.error;
  }

  const resetAuthorizationToken = jwt.sign(
    {
      purpose: 'password_reset_authorized',
      email: cleanEmail,
      accountType,
      resetId,
    },
    getResetSecret(),
    { expiresIn: '10m' }
  );

  return {
    status: 'ok',
    resetAuthorizationToken,
    expiresInSeconds: 600,
  };
};

export const completePasswordReset = async ({ resetAuthorizationToken, newPassword }) => {
  if (!resetAuthorizationToken || typeof resetAuthorizationToken !== 'string') {
    throw new AppError(401, 'Reset authorization token is required.', 'MISSING_RESET_TOKEN');
  }

  let decoded;
  try {
    decoded = jwt.verify(resetAuthorizationToken, getResetSecret());
  } catch {
    throw new AppError(401, 'Reset authorization has expired or is invalid.', 'INVALID_RESET_TOKEN');
  }

  if (
    decoded?.purpose !== 'password_reset_authorized' ||
    !decoded?.email ||
    !decoded?.accountType ||
    !decoded?.resetId
  ) {
    throw new AppError(403, 'Invalid password reset authorization.', 'INVALID_RESET_PURPOSE');
  }

  const cleanEmail = normalizeEmail(decoded.email);
  const accountType = decoded.accountType;
  const resetTokenHash = sha256Hex(decoded.resetId);
  const now = new Date();
  const usePg = getStorageClient() === 'postgres';

  const account = await findActiveAccountForReset({ email: cleanEmail, accountType });
  if (!account) {
    throw new AppError(404, 'Account not found or no longer active.', 'ACCOUNT_NOT_FOUND');
  }

  const newHash = await bcrypt.hash(newPassword, 10);

  if (usePg) {
    const consumed = await withPgTransaction(async (client) => {
      const recRes = await client.query(
        `SELECT * FROM password_reset_otps WHERE email = $1 AND account_type = $2 FOR UPDATE`,
        [cleanEmail, accountType]
      );
      const rec = recRes.rows[0];
      if (!rec) {
        return { error: new AppError(401, 'Reset authorization is invalid.', 'INVALID_RESET_TOKEN') };
      }
      if (rec.consumed_at) {
        return {
          error: new AppError(409, 'This password reset authorization has already been used.', 'RESET_ALREADY_USED'),
        };
      }
      if (!rec.reset_token_hash) {
        return { error: new AppError(401, 'Reset authorization is invalid.', 'INVALID_RESET_TOKEN') };
      }
      if (!rec.reset_expires_at || new Date(rec.reset_expires_at).getTime() <= now.getTime()) {
        return { error: new AppError(401, 'Reset authorization has expired.', 'RESET_TOKEN_EXPIRED') };
      }
      if (!safeHexEqual(rec.reset_token_hash, resetTokenHash)) {
        return { error: new AppError(401, 'Reset authorization is invalid.', 'INVALID_RESET_TOKEN') };
      }

      await client.query(
        `UPDATE password_reset_otps SET consumed_at = $3, reset_token_hash = NULL, updated_at = $3 WHERE email = $1 AND account_type = $2`,
        [cleanEmail, accountType, now]
      );
      await client.query(
        `UPDATE users SET password_hash = $2, token_version = token_version + 1, updated_at = NOW() WHERE id = $1`,
        [account.userId, newHash]
      );
      return { ok: true };
    });
    if (consumed.error) throw consumed.error;
  } else {
    const rec = await PasswordResetOtpModel.findOneAndUpdate(
      {
        email: cleanEmail,
        account_type: accountType,
        consumed_at: null,
        reset_token_hash: resetTokenHash,
        reset_expires_at: { $gt: now },
      },
      { $set: { consumed_at: now, reset_token_hash: null } },
      { new: false }
    ).lean();

    if (!rec) {
      const any = await PasswordResetOtpModel.findOne({ email: cleanEmail, account_type: accountType }).lean();
      if (any?.consumed_at) {
        throw new AppError(409, 'This password reset authorization has already been used.', 'RESET_ALREADY_USED');
      }
      throw new AppError(401, 'Reset authorization has expired or is invalid.', 'INVALID_RESET_TOKEN');
    }

    const Model = accountType === 'captain' ? CaptainModel : userModel;
    await Model.updateOne(
      { _id: account.entityId },
      { $set: { password: newHash }, $inc: { tokenVersion: 1 } }
    );
  }

  incrementMetric('password_resets').catch(() => {});

  // Best-effort security notification email (never crash committed password reset if SMTP lags)
  sendPasswordChangedNotificationEmail({
    toEmail: cleanEmail,
    recipientName: account.firstname,
    accountType,
  }).catch((err) => {
    logger.warn('Password changed notification email failed', { code: err?.code || 'NOTIFY_FAIL' });
  });

  return {
    status: 'ok',
    message: 'Password reset successful. Please sign in with your new password.',
  };
};

export const changeAccountPassword = async ({
  accountId,
  accountRole,
  expectedTokenVersion = 0,
  currentToken,
  currentPassword,
  newPassword,
}) => {
  if (currentPassword === newPassword) {
    throw new AppError(400, 'New password must be different from your current password.', 'SAME_PASSWORD');
  }

  const usePg = getStorageClient() === 'postgres';
  let email;
  let firstname;
  let newTokenVersion;
  const newHash = await bcrypt.hash(newPassword, 10);

  if (usePg) {
    const userRow = await pgAuthSecurityRepository.findAccountWithPasswordById({
      id: accountId,
      accountType: accountRole,
    });
    if (!userRow) {
      throw new AppError(401, 'Account not found or no longer active.', 'ACCOUNT_NOT_FOUND');
    }

    const txOutcome = await pgAuthSecurityRepository.changePasswordAtomic({
      userId: userRow.user_id,
      expectedTokenVersion,
      verifyCurrentPassword: (storedHash) => bcrypt.compare(currentPassword, storedHash),
      newPasswordHash: newHash,
    });
    if (txOutcome.error) {
      incrementMetric('auth_failures').catch(() => {});
      throw txOutcome.error;
    }

    if (currentToken) {
      await pgTokenRepository.blacklistToken(currentToken);
    }
    email = txOutcome.user.email;
    firstname = txOutcome.user.first_name;
    newTokenVersion = Number(txOutcome.user.token_version);
  } else {
    const Model = accountRole === 'captain' ? CaptainModel : userModel;
    const doc = await Model.findById(accountId).select('+password');
    if (!doc || doc.accountStatus === 'deleted') {
      throw new AppError(401, 'Account not found or no longer active.', 'ACCOUNT_NOT_FOUND');
    }
    const valid = await doc.comparePassword(currentPassword);
    if (!valid) {
      incrementMetric('auth_failures').catch(() => {});
      throw new AppError(401, 'Current password is incorrect.', 'INVALID_CURRENT_PASSWORD');
    }

    const updated = await Model.findOneAndUpdate(
      { _id: doc._id, tokenVersion: expectedTokenVersion },
      { $set: { password: newHash }, $inc: { tokenVersion: 1 } },
      { new: true }
    );
    if (!updated) {
      incrementMetric('auth_failures').catch(() => {});
      throw new AppError(401, 'Session expired or superseded by another password change', 'SESSION_REVOKED');
    }
    if (currentToken) {
      await blackListToken.findOneAndUpdate(
        { token: currentToken },
        { $setOnInsert: { token: currentToken, createdAt: new Date() } },
        { upsert: true }
      );
    }
    email = updated.email;
    firstname = updated.fullname?.firstname;
    newTokenVersion = Number(updated.tokenVersion);
  }

  const newToken = jwt.sign(
    { _id: accountId, role: accountRole, tokenVersion: newTokenVersion },
    process.env.JWT_SECRET,
    { expiresIn: '24h' }
  );

  incrementMetric('password_resets').catch(() => {});

  sendPasswordChangedNotificationEmail({
    toEmail: email,
    recipientName: firstname || 'Rider',
    accountType: accountRole,
  }).catch((err) => {
    logger.warn('Password changed notification email failed', { code: err?.code || 'NOTIFY_FAIL' });
  });

  return {
    status: 'ok',
    message: 'Password updated and previous sessions signed out.',
    token: newToken,
  };
};
