import { Router } from 'express';
import { adminProviderController } from '../controllers/adminProviderController.js';
import { adminDashboardController } from '../controllers/adminDashboardController.js';
import { walletController } from '../controllers/walletController.js';
import { requireAdmin, requireAuth } from '../middleware/auth.js';
import { requireCsrfProtection } from '../middleware/csrf.js';

export function createAdminRouter({
  controller = adminProviderController,
  dashboard = adminDashboardController,
  wallet = walletController,
  authMiddleware = requireAuth,
  adminMiddleware = requireAdmin,
  csrfMiddleware = requireCsrfProtection,
} = {}) {
  const router = Router();

  router.use(authMiddleware, adminMiddleware);
  router.get('/providers', controller.listByStatus);
  router.get('/providers/pending', controller.listPending);
  router.get('/providers/:providerId', controller.getDetails);
  router.get('/dashboard/stats', dashboard.stats);
  router.get('/bookings', dashboard.listBookings);
 // router.patch('/providers/:providerId/approve', controller.approve);
 // router.patch('/providers/:providerId/reject', controller.reject);
 router.patch('/providers/:providerId/approve', csrfMiddleware, controller.approve);
router.patch('/providers/:providerId/reject', csrfMiddleware, controller.reject);
  router.post('/wallets/:userId/credits', csrfMiddleware, wallet.addDemoCredit);

  return router;
}

export const adminRouter = createAdminRouter();
