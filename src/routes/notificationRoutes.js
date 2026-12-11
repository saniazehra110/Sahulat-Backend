import { Router } from 'express';
import { notificationController } from '../controllers/notificationController.js';
import { requireAuth } from '../middleware/auth.js';
import { requireCsrfProtection } from '../middleware/csrf.js';

export function createNotificationRouter({
  controller = notificationController,
  authMiddleware = requireAuth,
  csrfMiddleware = requireCsrfProtection,
} = {}) {
  const router = Router();
  router.use(authMiddleware);
  router.get('/', controller.listMine);
  router.patch('/:notificationId/read', csrfMiddleware, controller.markRead);
  router.patch('/read-all', csrfMiddleware, controller.markAllRead);
  return router;
}

export const notificationRouter = createNotificationRouter();
