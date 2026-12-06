import mongoose from 'mongoose';
import { User } from '../models/User.js';
import { ForbiddenError, UnauthorizedError } from '../utils/errors.js';
import { verifyAccessToken } from '../utils/jwt.js';

export async function requireAuth(req, _res, next) {
  const authorization = req.get('authorization') || '';
  const match = /^Bearer\s+(\S+)$/i.exec(authorization);
  if (!match) {
    return next(new UnauthorizedError('Authentication is required'));
  }

  try {
    const payload = verifyAccessToken(match[1]);
    if (!mongoose.isValidObjectId(payload.sub)) {
      throw new UnauthorizedError('Invalid access token');
    }

    const user = await User.findById(payload.sub);
    if (!user) {
      throw new UnauthorizedError('Authentication account is unavailable');
    }
    if (!user.isActive) {
      throw new ForbiddenError('Account has been deactivated');
    }

    req.user = user;
    return next();
  } catch (error) {
    return next(error);
  }
}

export function sanitizeProviderProfileForViewer(profile, viewerRole) {
  if (!profile || viewerRole !== 'provider') {
    return null;
  }

  const plain = typeof profile.toObject === 'function' ? profile.toObject() : profile;
  const sanitized = {};

  if (Array.isArray(plain.serviceCities)) {
    sanitized.serviceCities = plain.serviceCities.filter((city) => typeof city === 'string');
  }
  if (typeof plain.verificationStatus === 'string') {
    sanitized.verificationStatus = plain.verificationStatus;
  }

  return sanitized;
}
