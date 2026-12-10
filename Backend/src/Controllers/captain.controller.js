import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { validationResult } from 'express-validator';
import { getStorageClient } from '../database/health/db-health.service.js';
import {
  pgCaptainRepository,
  pgTokenRepository,
} from '../database/repositories/pg.repositories.js';
import { CaptainModel } from '../Models/captain.model.js';
import { blackListToken } from '../Models/blackListToken.model.js';
import { registerCaptainOtp } from './auth.otp.controller.js';
import { getOperationalMetrics, incrementMetric } from '../services/metrics.service.js';
import { goOffline, goOnline, heartbeatPresence } from '../services/presence.service.js';
import { extractBearerOrCookieToken } from '../middlewares/auth.middleware.js';
import { getPgPoolStats } from '../config/database.pg.js';
import { AppError } from '../utils/AppError.js';
import { logger } from '../utils/logger.js';

const getCookieOptions = () => ({
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'lax',
  path: '/',
  maxAge: 24 * 60 * 60 * 1000,
});

const sanitizeAccount = (doc) => {
  const obj = typeof doc?.toObject === 'function' ? doc.toObject() : { ...doc };
  delete obj.password;
  return obj;
};

const signCaptainToken = (account) =>
  jwt.sign(
    { _id: account._id, role: 'captain', tokenVersion: Number(account?.tokenVersion || 0) },
    process.env.JWT_SECRET,
    { expiresIn: '24h' }
  );

const CaptainRegister = async (req, res, next) => {
  // Enforce mandatory email OTP verification on all captain registration paths (no unverified bypass)
  return registerCaptainOtp(req, res, next);
};

const CaptainLogin = async (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ status: 'error', errors: errors.array() });
  }

  try {
    const { email, password } = req.body;
    const normalizedEmail = email.trim().toLowerCase();
    const usePg = getStorageClient() === 'postgres';

    if (usePg) {
      const captain = await pgCaptainRepository.findByEmail(normalizedEmail, {
        includePassword: true,
      });
      if (!captain) {
        incrementMetric('auth_failures').catch(() => {});
        logger.warn('Captain login failed: account not found', { requestId: req.requestId });
        return next(new AppError(401, 'Invalid email or password', 'INVALID_CREDENTIALS'));
      }
      if (captain.accountStatus === 'suspended') {
        incrementMetric('auth_failures').catch(() => {});
        return next(new AppError(403, 'Your account has been suspended', 'ACCOUNT_SUSPENDED'));
      }
      if (captain.emailVerified === false) {
        incrementMetric('auth_failures').catch(() => {});
        return next(new AppError(403, 'Please verify your email address before logging in', 'EMAIL_NOT_VERIFIED'));
      }
      const isPassword = await bcrypt.compare(password, captain.password);
      if (!isPassword) {
        incrementMetric('auth_failures').catch(() => {});
        logger.warn('Captain login failed: invalid password', {
          requestId: req.requestId,
          captainId: String(captain._id),
        });
        return next(new AppError(401, 'Invalid email or password', 'INVALID_CREDENTIALS'));
      }
      const token = signCaptainToken(captain);
      res.cookie('token', token, getCookieOptions());
      logger.info('Captain logged in', {
        requestId: req.requestId,
        captainId: String(captain._id),
      });
      return res.status(200).json({ token, captain: sanitizeAccount(captain) });
    }

    const captain = await CaptainModel.findOne({ email: normalizedEmail }).select('+password');
    if (!captain || captain.accountStatus === 'deleted') {
      incrementMetric('auth_failures').catch(() => {});
      logger.warn('Captain login failed: account not found', { requestId: req.requestId });
      return next(new AppError(401, 'Invalid email or password', 'INVALID_CREDENTIALS'));
    }
    if (captain.accountStatus === 'suspended') {
      incrementMetric('auth_failures').catch(() => {});
      return next(new AppError(403, 'Your account has been suspended', 'ACCOUNT_SUSPENDED'));
    }
    if (captain.emailVerified === false) {
      incrementMetric('auth_failures').catch(() => {});
      return next(new AppError(403, 'Please verify your email address before logging in', 'EMAIL_NOT_VERIFIED'));
    }

    const isPassword = await captain.comparePassword(password);
    if (!isPassword) {
      incrementMetric('auth_failures').catch(() => {});
      logger.warn('Captain login failed: invalid password', {
        requestId: req.requestId,
        captainId: captain._id.toString(),
      });
      return next(new AppError(401, 'Invalid email or password', 'INVALID_CREDENTIALS'));
    }

    const token = captain.generateAuthToken();
    res.cookie('token', token, getCookieOptions());

    logger.info('Captain logged in', {
      requestId: req.requestId,
      captainId: captain._id.toString(),
    });
    return res.status(200).json({ token, captain: sanitizeAccount(captain) });
  } catch (error) {
    return next(error);
  }
};

const GetCaptainProfile = async (req, res, next) => {
  try {
    return res.status(200).json(sanitizeAccount(req.captain));
  } catch (error) {
    return next(error);
  }
};

const updateCaptainStatus = async (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ status: 'error', errors: errors.array() });
  }

  try {
    const { status, location } = req.body;
    const usePg = getStorageClient() === 'postgres';
    const result =
      status === 'active'
        ? await goOnline({ captainId: req.captain._id, location: location || null })
        : await goOffline({ captainId: req.captain._id });

    const updated = usePg
      ? await pgCaptainRepository.findById(req.captain._id)
      : await CaptainModel.findById(req.captain._id);
    if (!updated) {
      return next(new AppError(404, 'Captain account not found', 'ACCOUNT_NOT_FOUND'));
    }

    return res.status(200).json({
      captain: sanitizeAccount(updated),
      presenceState: result.presenceState,
      geoRegistered: Boolean(result.geoRegistered),
      activeRidePreserved: Boolean(result.activeRidePreserved),
    });
  } catch (error) {
    return next(error);
  }
};

const captainHeartbeat = async (req, res, next) => {
  try {
    const result = await heartbeatPresence({ captainId: req.captain._id });
    return res.status(200).json(result);
  } catch (error) {
    return next(error);
  }
};

const getCaptainOpsMetrics = async (req, res, next) => {
  try {
    const metrics = await getOperationalMetrics();
    return res.status(200).json({
      ...metrics,
      ...(getStorageClient() === 'postgres' ? { pgPool: getPgPoolStats().app } : {}),
    });
  } catch (error) {
    return next(error);
  }
};

const Captainlogout = async (req, res, next) => {
  try {
    const token = req.token || extractBearerOrCookieToken(req);
    const usePg = getStorageClient() === 'postgres';

    if (token) {
      if (usePg) {
        await pgTokenRepository.blacklistToken(token);
      } else {
        await blackListToken.findOneAndUpdate(
          { token },
          { $setOnInsert: { token, createdAt: new Date() } },
          { upsert: true, new: true }
        );
      }
    }

    await goOffline({ captainId: req.captain._id });
    if (usePg) {
      await pgCaptainRepository.updateSocketId(req.captain._id, null);
    } else {
      await CaptainModel.findByIdAndUpdate(req.captain._id, {
        $set: { socketId: null },
      });
    }

    res.clearCookie('token', {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
    });

    logger.info('Captain logged out', {
      requestId: req.requestId,
      captainId: req.captain?._id?.toString(),
    });
    return res.status(200).json({ message: 'Logout successfully' });
  } catch (error) {
    return next(error);
  }
};

export {
  CaptainRegister,
  CaptainLogin,
  GetCaptainProfile,
  updateCaptainStatus,
  captainHeartbeat,
  getCaptainOpsMetrics,
  Captainlogout,
};
