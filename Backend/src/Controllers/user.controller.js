import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { validationResult } from 'express-validator';
import { getStorageClient } from '../database/health/db-health.service.js';
import {
  pgPassengerRepository,
  pgTokenRepository,
} from '../database/repositories/pg.repositories.js';
import { userModel } from '../Models/user.model.js';
import { blackListToken } from '../Models/blackListToken.model.js';
import { registerPassengerOtp } from './auth.otp.controller.js';
import { extractBearerOrCookieToken } from '../middlewares/auth.middleware.js';
import { incrementMetric } from '../services/metrics.service.js';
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

const signUserToken = (account) =>
  jwt.sign(
    { _id: account._id, role: 'user', tokenVersion: Number(account?.tokenVersion || 0) },
    process.env.JWT_SECRET,
    { expiresIn: '24h' }
  );

const UserRegister = async (req, res, next) => {
  // Enforce mandatory email OTP verification on all registration paths (no unverified bypass)
  return registerPassengerOtp(req, res, next);
};

const UserLogin = async (req, res, next) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ status: 'error', errors: errors.array() });
    }

    const { email, password } = req.body;
    const normalizedEmail = email.trim().toLowerCase();
    const usePg = getStorageClient() === 'postgres';

    if (usePg) {
      const user = await pgPassengerRepository.findByEmail(normalizedEmail, {
        includePassword: true,
      });
      if (!user) {
        incrementMetric('auth_failures').catch(() => {});
        logger.warn('Passenger login failed: user not found', { requestId: req.requestId });
        return next(new AppError(401, 'Invalid email or password', 'INVALID_CREDENTIALS'));
      }
      if (user.accountStatus === 'suspended') {
        incrementMetric('auth_failures').catch(() => {});
        return next(new AppError(403, 'Your account has been suspended', 'ACCOUNT_SUSPENDED'));
      }
      if (user.emailVerified === false) {
        incrementMetric('auth_failures').catch(() => {});
        return next(new AppError(403, 'Please verify your email address before logging in', 'EMAIL_NOT_VERIFIED'));
      }
      const isMatch = await bcrypt.compare(password, user.password);
      if (!isMatch) {
        incrementMetric('auth_failures').catch(() => {});
        logger.warn('Passenger login failed: invalid password', {
          requestId: req.requestId,
          userId: String(user._id),
        });
        return next(new AppError(401, 'Invalid email or password', 'INVALID_CREDENTIALS'));
      }
      const token = signUserToken(user);
      res.cookie('token', token, getCookieOptions());
      logger.info('Passenger logged in', { requestId: req.requestId, userId: String(user._id) });
      return res.status(200).json({ token, user: sanitizeAccount(user) });
    }

    const user = await userModel.findOne({ email: normalizedEmail }).select('+password');
    if (!user || user.accountStatus === 'deleted') {
      incrementMetric('auth_failures').catch(() => {});
      logger.warn('Passenger login failed: user not found', { requestId: req.requestId });
      return next(new AppError(401, 'Invalid email or password', 'INVALID_CREDENTIALS'));
    }
    if (user.accountStatus === 'suspended') {
      incrementMetric('auth_failures').catch(() => {});
      return next(new AppError(403, 'Your account has been suspended', 'ACCOUNT_SUSPENDED'));
    }
    if (user.emailVerified === false) {
      incrementMetric('auth_failures').catch(() => {});
      return next(new AppError(403, 'Please verify your email address before logging in', 'EMAIL_NOT_VERIFIED'));
    }

    const isMatch = await user.comparePassword(password);
    if (!isMatch) {
      incrementMetric('auth_failures').catch(() => {});
      logger.warn('Passenger login failed: invalid password', {
        requestId: req.requestId,
        userId: user._id.toString(),
      });
      return next(new AppError(401, 'Invalid email or password', 'INVALID_CREDENTIALS'));
    }

    const token = user.generateAuthToken();
    res.cookie('token', token, getCookieOptions());

    logger.info('Passenger logged in', { requestId: req.requestId, userId: user._id.toString() });
    return res.status(200).json({ token, user: sanitizeAccount(user) });
  } catch (error) {
    return next(error);
  }
};

const getUserProfile = async (req, res, next) => {
  try {
    return res.status(200).json(sanitizeAccount(req.user));
  } catch (error) {
    return next(error);
  }
};

const logout = async (req, res, next) => {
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

    res.clearCookie('token', {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
    });

    logger.info('Passenger logged out', {
      requestId: req.requestId,
      userId: req.user?._id?.toString(),
    });
    return res.status(200).json({ message: 'Logout successfully' });
  } catch (error) {
    return next(error);
  }
};

export { UserRegister, UserLogin, getUserProfile, logout };
