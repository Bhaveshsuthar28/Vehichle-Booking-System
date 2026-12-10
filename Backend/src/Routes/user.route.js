import express from 'express';
import { body } from 'express-validator';
import {
  getUserProfile,
  logout,
  UserLogin,
  UserRegister,
} from '../Controllers/user.controller.js';
import { authUser } from '../middlewares/auth.middleware.js';
import { createRateLimiter } from '../middlewares/rateLimit.middleware.js';

const UserRouter = express.Router();

const authRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 25,
  keyPrefix: 'user-auth',
  message: 'Too many authentication attempts. Please wait a few minutes.',
});

UserRouter.post(
  '/register',
  authRateLimiter,
  [
    body('email').trim().isEmail().toLowerCase().withMessage('Invalid email'),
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
    body('phone')
      .optional({ values: 'falsy' })
      .isString()
      .trim()
      .matches(/^[+\d\s()-]{7,20}$/)
      .withMessage('Enter a valid phone number'),
    body('password')
      .isString()
      .isLength({ min: 6 })
      .withMessage('Password must contain at least 6 characters'),
    body('confirmPassword')
      .optional({ values: 'falsy' })
      .custom((val, { req }) => {
        if (val !== req.body?.password) throw new Error('Passwords do not match');
        return true;
      }),
  ],
  UserRegister
);

UserRouter.post(
  '/login',
  authRateLimiter,
  [
    body('email').trim().isEmail().toLowerCase().withMessage('Invalid email'),
    body('password')
      .isString()
      .isLength({ min: 6 })
      .withMessage('Password must contain at least 6 characters'),
  ],
  UserLogin
);

UserRouter.get('/profile', authUser, getUserProfile);
UserRouter.get('/logout', authUser, logout);

export { UserRouter };
