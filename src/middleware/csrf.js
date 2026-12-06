import { corsOptions } from '../config/cors.js';
import { ForbiddenError } from '../utils/errors.js';

const REQUIRED_REQUESTED_WITH = 'SahulatWeb';

export function requireCsrfProtection(req, _res, next) {
  const requestedWith = req.get('X-Requested-With');
  const origin = req.get('Origin');
  const allowedOrigin = corsOptions.origin;

  if (
    requestedWith !== REQUIRED_REQUESTED_WITH ||
    (origin && origin !== allowedOrigin)
  ) {
    return next(new ForbiddenError('CSRF protection rejected the request'));
  }

  return next();
}
