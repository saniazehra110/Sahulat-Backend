import { Router } from 'express';
import { walletController } from '../controllers/walletController.js';
import { requireAuth } from '../middleware/auth.js';

export function createWalletRouter({
  controller = walletController,
  authMiddleware = requireAuth,
} = {}) {
  const router = Router();
  router.use(authMiddleware);
  router.get('/', controller.getMine);
  router.get('/transactions', controller.listMine);
  return router;
}

export const walletRouter = createWalletRouter();
