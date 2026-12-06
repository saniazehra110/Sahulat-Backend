import { Router } from 'express';
import { authController } from '../controllers/authController.js';
import { requireAuth } from '../middleware/auth.js';
import { requireCsrfProtection } from '../middleware/csrf.js';
import { createRateLimiter } from '../middleware/rateLimit.js';

export function createAuthRouter({
  controller = authController,
  authMiddleware = requireAuth,
  csrfMiddleware = requireCsrfProtection,
} = {}) {
  const router = Router();

  const loginLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 15,
    keyPrefix: 'auth_login',
    message: 'Too many login attempts. Please try again in 15 minutes.',
  });

  const signupLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 10,
    keyPrefix: 'auth_signup',
    message: 'Too many signup attempts. Please try again later.',
  });

  const adminSignupLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 5,
    keyPrefix: 'auth_admin_signup',
    message: 'Too many admin registration attempts. Please try again later.',
  });

  const sessionLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 120,
    keyPrefix: 'auth_session',
    message: 'Too many session check requests.',
  });

  const refreshLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 40,
    keyPrefix: 'auth_refresh',
    message: 'Too many token refresh requests.',
  });

  router.post('/signup', signupLimiter, controller.signup);
  router.post('/admin-signup', adminSignupLimiter, controller.adminSignup);
  router.post('/login', loginLimiter, controller.login);
  router.get('/session', sessionLimiter, controller.session);
  router.post('/refresh', refreshLimiter, csrfMiddleware, controller.refresh);
  router.post('/logout', csrfMiddleware, controller.logout);
  router.post('/logout-all', authMiddleware, csrfMiddleware, controller.logoutAll);
  router.get('/me', authMiddleware, controller.me);

  return router;
}

export const authRouter = createAuthRouter();
