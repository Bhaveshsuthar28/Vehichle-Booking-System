import { validationResult } from 'express-validator';
import {
  getEmailVerificationStatus,
  initiateRegistrationOtp,
  resendRegistrationOtp,
  verifyRegistrationOtpAndActivate,
} from '../services/otpService.js';
import {
  changeAccountPassword,
  completePasswordReset,
  initiatePasswordResetOtp,
  verifyPasswordResetOtp,
} from '../services/passwordSecurity.service.js';
import { logger } from '../utils/logger.js';

const getCookieOptions = () => ({
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'lax',
  path: '/',
  maxAge: 24 * 60 * 60 * 1000,
});

export const registerPassengerOtp = async (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ status: 'error', errors: errors.array() });
  }

  try {
    const { fullname, email, phone, password } = req.body;
    const result = await initiateRegistrationOtp({
      accountType: 'user',
      fullname,
      email,
      phone: phone || null,
      password,
    });

    logger.info('Passenger email OTP issued', {
      requestId: req.requestId,
      maskedEmail: result.maskedEmail,
    });

    return res.status(202).json(result);
  } catch (error) {
    return next(error);
  }
};

export const registerCaptainOtp = async (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ status: 'error', errors: errors.array() });
  }

  try {
    const { fullname, email, phone, password, vehicle } = req.body;
    const result = await initiateRegistrationOtp({
      accountType: 'captain',
      fullname,
      email,
      phone: phone || null,
      password,
      vehicle,
    });

    logger.info('Captain email OTP issued', {
      requestId: req.requestId,
      maskedEmail: result.maskedEmail,
    });

    return res.status(202).json(result);
  } catch (error) {
    return next(error);
  }
};

export const verifyEmailOtpController = async (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ status: 'error', errors: errors.array() });
  }

  try {
    const pendingToken = req.body.pendingToken || req.headers['x-pending-token'];
    const { otp } = req.body;
    const result = await verifyRegistrationOtpAndActivate({ pendingToken, otp });

    res.cookie('token', result.token, getCookieOptions());

    if (result.accountType === 'user') {
      logger.info('Passenger email verified and account activated', {
        requestId: req.requestId,
        userId: String(result.user._id),
      });
      return res.status(201).json({
        accountType: 'user',
        token: result.token,
        user: result.user,
      });
    }

    logger.info('Captain email verified and account activated', {
      requestId: req.requestId,
      captainId: String(result.captain._id),
    });
    return res.status(201).json({
      accountType: 'captain',
      token: result.token,
      captain: result.captain,
    });
  } catch (error) {
    return next(error);
  }
};

export const resendEmailOtpController = async (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ status: 'error', errors: errors.array() });
  }

  try {
    const pendingToken = req.body.pendingToken || req.headers['x-pending-token'];
    const result = await resendRegistrationOtp({ pendingToken });

    logger.info('Email OTP resent', {
      requestId: req.requestId,
      maskedEmail: result.maskedEmail,
      accountType: result.accountType,
    });

    return res.status(200).json(result);
  } catch (error) {
    return next(error);
  }
};

export const getEmailVerificationStatusController = async (req, res, next) => {
  try {
    const pendingToken = req.headers['x-pending-token'] || req.query?.pendingToken;
    const status = await getEmailVerificationStatus({ pendingToken });
    return res.status(200).json(status);
  } catch (error) {
    return next(error);
  }
};

export const forgotPasswordOtpController = async (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ status: 'error', errors: errors.array() });
  }

  try {
    const { email, accountType = 'user' } = req.body;
    const result = await initiatePasswordResetOtp({ email, accountType });
    return res.status(200).json(result);
  } catch (error) {
    return next(error);
  }
};

export const verifyResetOtpController = async (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ status: 'error', errors: errors.array() });
  }

  try {
    const { email, accountType = 'user', otp } = req.body;
    const result = await verifyPasswordResetOtp({ email, accountType, otp });
    return res.status(200).json(result);
  } catch (error) {
    return next(error);
  }
};

export const resetPasswordController = async (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ status: 'error', errors: errors.array() });
  }

  try {
    const { resetAuthorizationToken, newPassword } = req.body;
    const result = await completePasswordReset({ resetAuthorizationToken, newPassword });
    res.clearCookie('token', { ...getCookieOptions(), maxAge: 0 });
    return res.status(200).json(result);
  } catch (error) {
    return next(error);
  }
};

export const changePasswordController = async (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ status: 'error', errors: errors.array() });
  }

  try {
    const { currentPassword, newPassword } = req.body;
    const account = req.authAccount;
    const accountRole = req.authRole;
    const result = await changeAccountPassword({
      accountId: String(account._id),
      accountRole,
      expectedTokenVersion: Number(account.tokenVersion || 0),
      currentToken: req.token,
      currentPassword,
      newPassword,
    });
    res.cookie('token', result.token, getCookieOptions());
    return res.status(200).json(result);
  } catch (error) {
    return next(error);
  }
};
