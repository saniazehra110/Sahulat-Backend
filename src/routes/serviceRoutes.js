import { Router } from 'express';
import { requireAdmin, requireAuth, requireProvider } from '../middleware/auth.js';
import { requireCsrfProtection } from '../middleware/csrf.js';
import { serviceCategoryController } from '../controllers/serviceCategoryController.js';
import { serviceController } from '../controllers/serviceController.js';

export function createPublicCategoryRouter({ controller = serviceCategoryController } = {}) {
  const router = Router();
  router.get('/', controller.listPublic);
  return router;
}

export function createAdminCategoryRouter({
  controller = serviceCategoryController,
  authMiddleware = requireAuth,
  adminMiddleware = requireAdmin,
  csrfMiddleware = requireCsrfProtection,
} = {}) {
  const router = Router();
  router.use(authMiddleware, adminMiddleware);
  router.get('/', controller.listAdmin);
  router.post('/', csrfMiddleware, controller.create);
  router.patch('/:categoryId', csrfMiddleware, controller.update);
  return router;
}

export function createPublicServiceRouter({ controller = serviceController } = {}) {
  const router = Router();
  router.get('/', controller.listPublic);
  router.get('/:serviceId', controller.getPublic);
  return router;
}

export function createProviderServiceRouter({
  controller = serviceController,
  authMiddleware = requireAuth,
  providerMiddleware = requireProvider,
  csrfMiddleware = requireCsrfProtection,
} = {}) {
  const router = Router();
  router.use(authMiddleware, providerMiddleware);
  router.get('/', controller.listMine);
  router.post('/', csrfMiddleware, controller.create);
  router.patch('/:serviceId', csrfMiddleware, controller.update);
  router.patch('/:serviceId/status', csrfMiddleware, controller.updateStatus);
  return router;
}

export const publicCategoryRouter = createPublicCategoryRouter();
export const adminCategoryRouter = createAdminCategoryRouter();
export const publicServiceRouter = createPublicServiceRouter();
export const providerServiceRouter = createProviderServiceRouter();
