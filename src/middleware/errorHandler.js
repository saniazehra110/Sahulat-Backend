import { env } from '../config/env.js';

export function notFoundHandler(_req, res) {
  res.status(404).json({
    error: 'API route not found',
    code: 'ROUTE_NOT_FOUND',
  });
}

export function errorHandler(err, _req, res, _next) {
  if (err?.code === 11000) {
    return res.status(409).json({
      error: 'Duplicate record conflict',
      code: 'DUPLICATE_KEY',
      fields: err.keyPattern ? Object.keys(err.keyPattern) : undefined,
    });
  }

  if (err?.name === 'ValidationError' && err?.errors) {
    return res.status(400).json({
      error: 'Database validation failed',
      code: 'MONGOOSE_VALIDATION_ERROR',
      details: Object.values(err.errors).map((e) => e.message),
    });
  }

  if (err?.name === 'CastError') {
    return res.status(400).json({
      error: `Invalid identifier format for ${err.path || 'field'}`,
      code: 'INVALID_ID',
    });
  }

  if (err?.message?.startsWith('CORS blocked')) {
    return res.status(403).json({
      error: err.message,
      code: 'CORS_FORBIDDEN',
    });
  }

  const statusCode = err?.statusCode || 500;
  const code = err?.code || 'INTERNAL_ERROR';
  const message = statusCode >= 500 && env.nodeEnv === 'production'
    ? 'Internal server error'
    : (err?.message || 'Internal server error');

  if (statusCode >= 500 && env.nodeEnv !== 'test') {
    console.error('[Sahulat Error]', err);
  }

  return res.status(statusCode).json({
    error: message,
    code,
    ...(err?.details !== undefined ? { details: err.details } : {}),
  });
}
