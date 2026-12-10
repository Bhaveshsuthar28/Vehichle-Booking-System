import { AppError } from '../utils/AppError.js';
import { logger } from '../utils/logger.js';

export const notFoundHandler = (req, res) => {
  res.status(404).json({
    status: 'error',
    code: 'ROUTE_NOT_FOUND',
    message: `Route ${req.method} ${req.originalUrl} not found`,
    requestId: req.requestId,
  });
};

export const errorHandler = (err, req, res, _next) => {
  if (res.headersSent) {
    return;
  }

  let statusCode = err?.statusCode || 500;
  let code = err?.code || 'INTERNAL_SERVER_ERROR';
  let message = err?.message || 'Internal server error';
  let details = err?.details || undefined;

  if (err instanceof AppError) {
    statusCode = err.statusCode;
    code = err.code;
    message = err.message;
  } else if (err?.name === 'ValidationError') {
    statusCode = 400;
    code = 'VALIDATION_ERROR';
    message = Object.values(err.errors || {})
      .map((e) => e.message)
      .join(', ') || 'Validation failed';
  } else if (err?.name === 'CastError') {
    statusCode = 400;
    code = 'INVALID_IDENTIFIER';
    message = `Invalid ${err.path || 'identifier'} format`;
  } else if (err?.code === 11000) {
    statusCode = 409;
    code = 'DUPLICATE_RESOURCE';
    const field = Object.keys(err.keyPattern || {})[0] || 'resource';
    message = `${field} already exists`;
  } else if (err?.name === 'JsonWebTokenError' || err?.name === 'TokenExpiredError') {
    statusCode = 401;
    code = 'INVALID_TOKEN';
    message = 'Unauthorized';
  } else if (err?.message?.includes('not allowed by CORS policy')) {
    statusCode = 403;
    code = 'CORS_FORBIDDEN';
  } else if (statusCode >= 500) {
    code = 'INTERNAL_SERVER_ERROR';
    message = 'An unexpected error occurred';
    details = undefined;
  }

  logger.error('HTTP request error', {
    requestId: req.requestId,
    method: req.method,
    path: req.originalUrl,
    statusCode,
    code,
    error: err,
  });

  res.status(statusCode).json({
    status: 'error',
    code,
    message,
    ...(details ? { details } : {}),
    requestId: req.requestId,
  });
};
