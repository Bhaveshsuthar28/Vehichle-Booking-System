import jwt from 'jsonwebtoken';
import { getStorageClient } from '../database/health/db-health.service.js';
import {
  pgCaptainRepository,
  pgPassengerRepository,
  pgTokenRepository,
} from '../database/repositories/pg.repositories.js';
import { blackListToken } from '../Models/blackListToken.model.js';
import { CaptainModel } from '../Models/captain.model.js';
import { userModel } from '../Models/user.model.js';
import { incrementMetric } from '../services/metrics.service.js';
import { AppError } from '../utils/AppError.js';

export const extractBearerOrCookieToken = (req) => {
  const authHeader = req.headers?.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token) return token;
  }
  const cookieToken = req.cookies?.token;
  if (typeof cookieToken === 'string' && cookieToken.trim()) {
    return cookieToken.trim();
  }
  return null;
};

export const verifyTokenAndLoadAccount = async (token, expectedRole = null) => {
  if (!token || typeof token !== 'string') {
    throw new AppError(401, 'Authentication token is required', 'MISSING_TOKEN');
  }

  const usePg = getStorageClient() === 'postgres';
  const isBlackListed = usePg
    ? await pgTokenRepository.isTokenBlacklisted(token)
    : Boolean(await blackListToken.findOne({ token }).lean());

  if (isBlackListed) {
    throw new AppError(401, 'Token has been revoked', 'TOKEN_REVOKED');
  }

  let decoded;
  try {
    decoded = jwt.verify(token, process.env.JWT_SECRET);
  } catch {
    throw new AppError(401, 'Invalid or expired authentication token', 'INVALID_TOKEN');
  }

  if (!decoded?._id) {
    throw new AppError(401, 'Malformed authentication token', 'MALFORMED_TOKEN');
  }

  if (expectedRole && decoded.role && decoded.role !== expectedRole) {
    throw new AppError(403, 'Forbidden: insufficient role permissions', 'FORBIDDEN_ROLE');
  }

  const assertAccountActive = (account) => {
    if (!account) {
      throw new AppError(401, 'Account not found or no longer active', 'ACCOUNT_NOT_FOUND');
    }
    if (account.accountStatus === 'suspended') {
      throw new AppError(403, 'Account has been suspended', 'ACCOUNT_SUSPENDED');
    }
    if (account.accountStatus === 'deleted') {
      throw new AppError(401, 'Account not found or no longer active', 'ACCOUNT_NOT_FOUND');
    }
    const accountTokenVersion = Number(account.tokenVersion || 0);
    const jwtTokenVersion = Number(decoded.tokenVersion ?? 0);
    if (jwtTokenVersion !== accountTokenVersion) {
      throw new AppError(
        401,
        'Session expired or revoked due to security update',
        'SESSION_REVOKED'
      );
    }
  };

  const resolvedRole = expectedRole || decoded.role;

  if (resolvedRole === 'user') {
    const user = usePg
      ? await pgPassengerRepository.findById(decoded._id)
      : await userModel.findById(decoded._id);
    assertAccountActive(user);
    return { account: user, role: 'user', decoded };
  }

  if (resolvedRole === 'captain') {
    const captain = usePg
      ? await pgCaptainRepository.findById(decoded._id)
      : await CaptainModel.findById(decoded._id);
    assertAccountActive(captain);
    return { account: captain, role: 'captain', decoded };
  }

  // Fallback for legacy tokens without role claim during socket handshake
  const user = usePg
    ? await pgPassengerRepository.findById(decoded._id)
    : await userModel.findById(decoded._id);
  if (user) {
    assertAccountActive(user);
    return { account: user, role: 'user', decoded };
  }

  const captain = usePg
    ? await pgCaptainRepository.findById(decoded._id)
    : await CaptainModel.findById(decoded._id);
  if (captain) {
    assertAccountActive(captain);
    return { account: captain, role: 'captain', decoded };
  }

  throw new AppError(401, 'Account not found or no longer active', 'ACCOUNT_NOT_FOUND');
};

const createRoleAuthMiddleware = (role, attachKey) => async (req, res, next) => {
  try {
    const token = extractBearerOrCookieToken(req);
    const { account } = await verifyTokenAndLoadAccount(token, role);
    req[attachKey] = account;
    req.token = token;
    req.authRole = role;
    return next();
  } catch (error) {
    incrementMetric('auth_failures').catch(() => {});
    return next(error);
  }
};

const authAnyAccount = async (req, res, next) => {
  try {
    const token = extractBearerOrCookieToken(req);
    const { account, role } = await verifyTokenAndLoadAccount(token, null);
    req.authAccount = account;
    req.authRole = role;
    req.token = token;
    if (role === 'user') req.user = account;
    if (role === 'captain') req.captain = account;
    return next();
  } catch (error) {
    incrementMetric('auth_failures').catch(() => {});
    return next(error);
  }
};

const authUser = createRoleAuthMiddleware('user', 'user');
const authCaptain = createRoleAuthMiddleware('captain', 'captain');
const authCapatain = authCaptain;

export { authUser, authCaptain, authCapatain, authAnyAccount };
