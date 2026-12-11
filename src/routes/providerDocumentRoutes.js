import { Router } from 'express';
import multer from 'multer';
import { providerDocumentController } from '../controllers/providerDocumentController.js';
import { requireAdmin, requireAuth, requireProvider } from '../middleware/auth.js';
import { requireCsrfProtection } from '../middleware/csrf.js';
import { AppError } from '../utils/errors.js';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 2, fields: 2 },
});

function uploadFields(req, res, next) {
  upload.fields([
    { name: 'cnicFront', maxCount: 1 },
    { name: 'cnicBack', maxCount: 1 },
  ])(req, res, (error) => {
    if (!error) return next();
    if (error.code === 'LIMIT_FILE_SIZE') {
      return next(new AppError('Each CNIC document must be 5 MB or smaller', 400, 'DOCUMENT_TOO_LARGE'));
    }
    return next(new AppError('Invalid CNIC document upload', 400, 'DOCUMENT_UPLOAD_INVALID'));
  });
}

export function createProviderDocumentRouter({
  controller = providerDocumentController,
  authMiddleware = requireAuth,
  providerMiddleware = requireProvider,
  adminMiddleware = requireAdmin,
  csrfMiddleware = requireCsrfProtection,
} = {}) {
  const router = Router();
  router.use(authMiddleware);
  router.get('/documents', providerMiddleware, controller.listMine);
  router.post('/documents', providerMiddleware, csrfMiddleware, uploadFields, controller.upload);
  return router;
}

export function createAdminDocumentRouter({
  controller = providerDocumentController,
  authMiddleware = requireAuth,
  adminMiddleware = requireAdmin,
  csrfMiddleware = requireCsrfProtection,
} = {}) {
  const router = Router();
  router.use(authMiddleware, adminMiddleware);
  router.get('/providers/:providerId/documents', controller.listForAdmin);
  router.get('/providers/:providerId/documents/:documentId/content', controller.streamForAdmin);
  router.patch('/providers/:providerId/documents/:documentId/review', csrfMiddleware, controller.review);
  return router;
}

export const providerDocumentRouter = createProviderDocumentRouter();
export const adminDocumentRouter = createAdminDocumentRouter();
