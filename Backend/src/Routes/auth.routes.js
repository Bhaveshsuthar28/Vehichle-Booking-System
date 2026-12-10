import express from 'express';
import { body } from 'express-validator';
import {
  changePasswordController,
  forgotPasswordOtpController,
  getEmailVerificationStatusController,
  registerCaptainOtp,
  registerPassengerOtp,
  resendEmailOtpController,
  resetPasswordController,
  verifyEmailOtpController,
  verifyResetOtpController,
} from '../Controllers/auth.otp.controller.js';
import { authAnyAccount } from '../middlewares/auth.middleware.js';
import { createRateLimiter } from '../middlewares/rateLimit.middleware.js';
import { getCanonicalVehicleCapacity } from '../config/vehicle.config.js';
import { assertValidIndianPlateOrThrow } from '../services/vehicleValidation.service.js';
import { OTP_LENGTH } from '../services/otpService.js';

export const AuthOtpRouter = express.Router();

const otpIpLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 25,
  keyPrefix: 'otp-ip',
  message: 'Too many verification requests from this network. Please wait a few minutes.',
});

const otpEmailLimiter = createRateLimiter({
  windowMs: 60 * 60 * 1000,
  max: 12,
  keyPrefix: 'otp-email',
  keyGenerator: (req) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    return `${req.ip || 'unknown'}:${email || 'anon'}`;
  },
  message: 'Too many OTP requests for this email address. Please wait before trying again.',
});

const otpVerifyLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 20,
  keyPrefix: 'otp-verify',
  message: 'Too many verification attempts. Please try again later.',
});

const phoneValidator = body('phone')
  .optional({ values: 'falsy' })
  .isString()
  .trim()
  .matches(/^[+\d\s()-]{7,20}$/)
  .withMessage('Enter a valid phone number');

const confirmPasswordValidator = body('confirmPassword')
  .optional({ values: 'falsy' })
  .custom((val, { req }) => {
    if (val !== req.body?.password) {
      throw new Error('Passwords do not match');
    }
    return true;
  });

const commonRegistrationValidators = [
  body('email').trim().isEmail().toLowerCase().withMessage('Invalid email address'),
  body('fullname.firstname')
    .isString()
    .trim()
    .isLength({ min: 3 })
    .withMessage('First name must be at least 3 characters long'),
  body('fullname.lastname')
    .optional({ values: 'falsy' })
    .isString()
    .trim()
    .isLength({ min: 3 })
    .withMessage('Last name must be at least 3 characters long'),
  phoneValidator,
  body('password')
    .isString()
    .isLength({ min: 6 })
    .withMessage('Password must contain at least 6 characters'),
  confirmPasswordValidator,
];

AuthOtpRouter.post(
  '/register/passenger',
  otpIpLimiter,
  otpEmailLimiter,
  commonRegistrationValidators,
  registerPassengerOtp
);

AuthOtpRouter.post(
  '/register/captain',
  otpIpLimiter,
  otpEmailLimiter,
  [
    ...commonRegistrationValidators,
    body('vehicle.color')
      .isString()
      .trim()
      .isLength({ min: 3 })
      .withMessage('Color must be at least 3 characters long'),
    body('vehicle.plate')
      .isString()
      .trim()
      .custom((val) => {
        assertValidIndianPlateOrThrow(val);
        return true;
      }),
    body('vehicle.vehicleType')
      .isString()
      .trim()
      .toLowerCase()
      .isIn(['car', 'bike', 'auto'])
      .withMessage('Invalid vehicle type'),
    body('vehicle.capacity')
      .optional({ values: 'falsy' })
      .isInt({ min: 1, max: 4 })
      .custom((val, { req }) => {
        const expected = getCanonicalVehicleCapacity(req.body?.vehicle?.vehicleType);
        if (expected && Number(val) !== expected) {
          throw new Error(`Capacity must be ${expected} for ${req.body.vehicle.vehicleType}`);
        }
        return true;
      }),
  ],
  registerCaptainOtp
);

AuthOtpRouter.post(
  '/verify-email-otp',
  otpVerifyLimiter,
  [
    body('pendingToken')
      .optional()
      .isString()
      .notEmpty()
      .withMessage('Pending verification session is required'),
    body('otp')
      .isString()
      .trim()
      .matches(new RegExp(`^\\d{${OTP_LENGTH}}$`))
      .withMessage(`Enter a valid ${OTP_LENGTH}-digit verification code`),
  ],
  verifyEmailOtpController
);

AuthOtpRouter.post(
  '/resend-email-otp',
  otpIpLimiter,
  [
    body('pendingToken')
      .optional()
      .isString()
      .notEmpty()
      .withMessage('Pending verification session is required'),
  ],
  resendEmailOtpController
);

AuthOtpRouter.get('/email-verification-status', getEmailVerificationStatusController);

AuthOtpRouter.post(
  '/forgot-password',
  otpIpLimiter,
  otpEmailLimiter,
  [
    body('email').trim().isEmail().toLowerCase().withMessage('Invalid email address'),
    body('accountType')
      .optional()
      .isString()
      .trim()
      .toLowerCase()
      .isIn(['user', 'captain'])
      .withMessage('Invalid account type'),
  ],
  forgotPasswordOtpController
);

AuthOtpRouter.post(
  '/verify-reset-otp',
  otpVerifyLimiter,
  [
    body('email').trim().isEmail().toLowerCase().withMessage('Invalid email address'),
    body('accountType')
      .optional()
      .isString()
      .trim()
      .toLowerCase()
      .isIn(['user', 'captain'])
      .withMessage('Invalid account type'),
    body('otp')
      .isString()
      .trim()
      .matches(new RegExp(`^\\d{${OTP_LENGTH}}$`))
      .withMessage(`Enter a valid ${OTP_LENGTH}-digit verification code`),
  ],
  verifyResetOtpController
);

AuthOtpRouter.post(
  '/reset-password',
  otpVerifyLimiter,
  [
    body('resetAuthorizationToken')
      .isString()
      .notEmpty()
      .withMessage('Reset authorization token is required'),
    body('newPassword')
      .isString()
      .isLength({ min: 6 })
      .withMessage('New password must contain at least 6 characters'),
    body('confirmPassword')
      .isString()
      .custom((val, { req }) => {
        if (val !== req.body?.newPassword) {
          throw new Error('Passwords do not match');
        }
        return true;
      }),
  ],
  resetPasswordController
);

AuthOtpRouter.post(
  '/change-password',
  authAnyAccount,
  otpVerifyLimiter,
  [
    body('currentPassword')
      .isString()
      .notEmpty()
      .withMessage('Current password is required'),
    body('newPassword')
      .isString()
      .isLength({ min: 6 })
      .withMessage('New password must contain at least 6 characters'),
    body('confirmPassword')
      .isString()
      .custom((val, { req }) => {
        if (val !== req.body?.newPassword) {
          throw new Error('Passwords do not match');
        }
        return true;
      }),
  ],
  changePasswordController
);
