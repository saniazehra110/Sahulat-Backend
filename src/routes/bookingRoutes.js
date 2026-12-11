import { Router } from 'express';
import { bookingController } from '../controllers/bookingController.js';
import { requireAuth, requireCustomer, requireProvider } from '../middleware/auth.js';
import { requireCsrfProtection } from '../middleware/csrf.js';
import { expirePendingBookings } from '../services/bookingExpiry.js';

export function createBookingRouter({
  controller = bookingController,
  authMiddleware = requireAuth,
  customerMiddleware = requireCustomer,
  providerMiddleware = requireProvider,
  csrfMiddleware = requireCsrfProtection,
  expirySweep = expirePendingBookings,
} = {}) {
  const router = Router();
  router.use(authMiddleware);
  router.use(async (_req, _res, next) => {
    try {
      await expirySweep();
      next();
    } catch (error) {
      next(error);
    }
  });
  router.get('/', controller.listMine);
  router.get('/:bookingId', controller.getMine);
  router.post('/', customerMiddleware, csrfMiddleware, controller.create);
  router.post('/:bookingId/pay', customerMiddleware, csrfMiddleware, controller.pay);
  router.patch('/:bookingId/accept', providerMiddleware, csrfMiddleware, controller.accept);
  router.patch('/:bookingId/reject', providerMiddleware, csrfMiddleware, controller.reject);
  router.patch('/:bookingId/cancel', csrfMiddleware, controller.cancel);
  router.patch('/:bookingId/complete', providerMiddleware, csrfMiddleware, controller.complete);
  return router;
}

export const bookingRouter = createBookingRouter();
