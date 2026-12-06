import { AppError } from '../utils/errors.js';

const buckets = new Map();
const cleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= now) buckets.delete(key);
  }
}, 60_000);
cleanupTimer.unref();

export function createRateLimiter({ windowMs, max, keyPrefix, message }) {
  if (
    !Number.isInteger(windowMs) ||
    windowMs <= 0 ||
    !Number.isInteger(max) ||
    max <= 0 ||
    typeof keyPrefix !== 'string' ||
    keyPrefix.length === 0 ||
    typeof message !== 'string' ||
    message.length === 0
  ) {
    throw new AppError('Invalid rate limit configuration', 500, 'RATE_LIMIT_CONFIG_INVALID');
  }

  return function rateLimitMiddleware(req, res, next) {
    const now = Date.now();
    const clientIp = req.ip || req.socket?.remoteAddress || 'unknown';
    const key = `${keyPrefix}:${clientIp}`;
    let bucket = buckets.get(key);

    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + windowMs };
    }
    bucket.count += 1;
    buckets.set(key, bucket);

    const remaining = Math.max(0, max - bucket.count);
    const resetInSeconds = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
    res.set('RateLimit-Limit', String(max));
    res.set('RateLimit-Remaining', String(remaining));
    res.set('RateLimit-Reset', String(resetInSeconds));

    if (bucket.count > max) {
      res.set('Retry-After', String(resetInSeconds));
      return res.status(429).json({
        error: message,
        code: 'RATE_LIMITED',
      });
    }

    return next();
  };
}
