import { env } from '../config/env.js';
import { parseDurationMs } from './jwt.js';

const REFRESH_COOKIE_NAME = 'sahulat_refresh';
const REFRESH_COOKIE_PATH = '/api/auth';

function refreshCookieOptions() {
  const isProduction = env.nodeEnv === 'production';
  return {
    httpOnly: true,
    secure: isProduction,
    sameSite: isProduction ? 'none' : 'lax',
    path: REFRESH_COOKIE_PATH,
  };
}

export function setRefreshCookie(res, _req, token) {
  res.cookie(REFRESH_COOKIE_NAME, token, {
    ...refreshCookieOptions(),
    maxAge: parseDurationMs(env.jwtRefreshExpires),
  });
}

export function clearRefreshCookie(res, _req) {
  res.clearCookie(REFRESH_COOKIE_NAME, refreshCookieOptions());
}
