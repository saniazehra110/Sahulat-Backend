import { Router } from 'express';
import { providerAvailabilityController } from '../controllers/providerAvailabilityController.js';
import { requireAuth, requireProvider } from '../middleware/auth.js';
import { requireCsrfProtection } from '../middleware/csrf.js';

export function createProviderAvailabilityRouter({
  controller = providerAvailabilityController,
  authMiddleware = requireAuth,
  providerMiddleware = requireProvider,
  csrfMiddleware = requireCsrfProtection,
} = {}) {
  const router = Router();
  router.use(authMiddleware, providerMiddleware);
  router.get('/', controller.getMine);
  router.put('/', csrfMiddleware, controller.replaceMine);
  return router;
}

export const providerAvailabilityRouter = createProviderAvailabilityRouter();

export function createPublicProviderAvailabilityRouter({
  controller = providerAvailabilityController,
} = {}) {
  const router = Router();
  router.get('/:providerId/availability', controller.listPublicSlots);
  return router;
}

export const publicProviderAvailabilityRouter =
  createPublicProviderAvailabilityRouter();
