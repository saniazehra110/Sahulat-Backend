import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { AppError, UnauthorizedError } from './errors.js';

const JWT_ALGORITHM = 'HS256';
const ACCESS_TOKEN_USE = 'access';
const REFRESH_TOKEN_USE = 'refresh';

function requireSecret(secret, name) {
  if (!secret) {
    throw new AppError(`${name} is not configured`, 500, 'JWT_CONFIGURATION_ERROR');
  }
  return secret;
}

function requireString(value, name) {
  const stringValue = value?.toString();
  if (!stringValue) {
    throw new AppError(`${name} is required`, 500, 'JWT_CONFIGURATION_ERROR');
  }
  return stringValue;
}

function signToken(payload, secret, expiresIn, subject, tokenUse, jwtid) {
  return jwt.sign(
    { ...payload, tokenUse },
    requireSecret(secret, tokenUse === ACCESS_TOKEN_USE ? 'JWT_SECRET' : 'JWT_REFRESH_SECRET'),
    {
      algorithm: JWT_ALGORITHM,
      expiresIn,
      subject,
      ...(jwtid ? { jwtid } : {}),
    }
  );
}

function verifyToken(token, secret, expectedUse, secretName) {
  const verified = jwt.verify(
    token,
    requireSecret(secret, secretName),
    { algorithms: [JWT_ALGORITHM] }
  );

  if (
    !verified ||
    typeof verified !== 'object' ||
    typeof verified.sub !== 'string' ||
    verified.tokenUse !== expectedUse
  ) {
    throw new UnauthorizedError('Invalid authentication token');
  }

  return verified;
}

export function signAccessToken(user) {
  const subject = requireString(user?._id, 'User ID');
  return signToken(
    { role: user.role },
    env.jwtSecret,
    env.jwtAccessExpires,
    subject,
    ACCESS_TOKEN_USE
  );
}

export function verifyAccessToken(token) {
  try {
    return verifyToken(token, env.jwtSecret, ACCESS_TOKEN_USE, 'JWT_SECRET');
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }
    throw new UnauthorizedError('Invalid or expired access token');
  }
}

export function signRefreshToken({ userId, familyId, jti }) {
  const subject = requireString(userId, 'User ID');
  const refreshFamilyId = requireString(familyId, 'Refresh token family ID');
  const tokenId = requireString(jti, 'Refresh token ID');

  return signToken(
    { familyId: refreshFamilyId },
    env.jwtRefreshSecret,
    env.jwtRefreshExpires,
    subject,
    REFRESH_TOKEN_USE,
    tokenId
  );
}

export function verifyRefreshToken(token) {
  try {
    const payload = verifyToken(
      token,
      env.jwtRefreshSecret,
      REFRESH_TOKEN_USE,
      'JWT_REFRESH_SECRET'
    );
    if (typeof payload.familyId !== 'string' || typeof payload.jti !== 'string') {
      throw new UnauthorizedError('Invalid refresh token');
    }
    return payload;
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }
    throw new UnauthorizedError('Invalid or expired refresh token');
  }
}

export function hashToken(token) {
  if (typeof token !== 'string' || token.length === 0) {
    throw new AppError('Token is required', 500, 'TOKEN_HASH_INPUT_INVALID');
  }
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

export function parseDurationMs(duration) {
  const match = /^(\d+)(ms|s|m|h|d)$/.exec(String(duration));
  if (!match) {
    throw new AppError('Invalid token duration configuration', 500, 'JWT_CONFIGURATION_ERROR');
  }

  const multipliers = {
    ms: 1,
    s: 1000,
    m: 60 * 1000,
    h: 60 * 60 * 1000,
    d: 24 * 60 * 60 * 1000,
  };
  return Number(match[1]) * multipliers[match[2]];
}

export function timingSafeEqualStrings(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') {
    return false;
  }
  const leftBuffer = Buffer.from(left, 'utf8');
  const rightBuffer = Buffer.from(right, 'utf8');
  return (
    leftBuffer.length === rightBuffer.length &&
    crypto.timingSafeEqual(leftBuffer, rightBuffer)
  );
}
