import { corsOptions } from '../config/cors.js';
import { ForbiddenError } from '../utils/errors.js';

const REQUIRED_REQUESTED_WITH = 'SahulatWeb';
const allowedOrigins = corsOptions.origin.filter(Boolean);

export function requireCsrfProtection(req, _res, next) {
  const requestedWith = req.get('X-Requested-With');
  const origin = req.get('Origin');

  if (
    requestedWith !== REQUIRED_REQUESTED_WITH ||
    (origin && !allowedOrigins.includes(origin))
  ) {
    return next(new ForbiddenError('CSRF protection rejected the request'));
  }

  return next();
}