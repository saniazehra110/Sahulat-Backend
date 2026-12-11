import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import { corsOptions } from './config/cors.js';
import { connectDatabase, getDatabaseStatus } from './config/db.js';
import { env } from './config/env.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { adminRouter } from './routes/adminRoutes.js';
import { bookingRouter } from './routes/bookingRoutes.js';
import {
  providerAvailabilityRouter,
  publicProviderAvailabilityRouter,
} from './routes/availabilityRoutes.js';
import { authRouter } from './routes/authRoutes.js';
import { notificationRouter } from './routes/notificationRoutes.js';
import { walletRouter } from './routes/walletRoutes.js';
import {
  adminDocumentRouter,
  providerDocumentRouter,
} from './routes/providerDocumentRoutes.js';
import { providerDocumentController } from './controllers/providerDocumentController.js';
import { sanitizeBodyMiddleware } from './utils/sanitize.js';
import {
  adminCategoryRouter,
  providerServiceRouter,
  publicCategoryRouter,
  publicServiceRouter,
} from './routes/serviceRoutes.js';

export function createApp({
  authRoutes = authRouter,
  bookingRoutes = bookingRouter,
  walletRoutes = walletRouter,
  availabilityRoutes = providerAvailabilityRouter,
  publicAvailabilityRoutes = publicProviderAvailabilityRouter,
  notificationRoutes = notificationRouter,
  adminRoutes = adminRouter,
  providerRoutes = providerDocumentRouter,
  adminDocumentRoutes = adminDocumentRouter,
  documentController = providerDocumentController,
  categoryRoutes = publicCategoryRouter,
  adminCategoryRoutes = adminCategoryRouter,
  serviceRoutes = publicServiceRouter,
  providerServiceRoutes = providerServiceRouter,
} = {}) {
  const app = express();

  app.set('trust proxy', 1);
  app.use(cors(corsOptions));
  app.use(cookieParser());
  app.use(express.json({ limit: '2mb' }));
  app.use(express.urlencoded({ extended: true }));
  app.use(sanitizeBodyMiddleware);

  app.get('/api/health', (_req, res) => {
    const db = getDatabaseStatus();
    res.status(200).json({
      service: 'sahulat-backend',
      status: 'ok',
      environment: env.nodeEnv,
      port: env.port,
      database: db.state,
      replicaSetSupported: db.replicaSetSupported,
      timestamp: new Date().toISOString(),
    });
  });

  app.use(async (_req, _res, next) => {
    try {
      await connectDatabase();
      next();
    } catch (error) {
      next(error);
    }
  });

  app.use('/api/auth', authRoutes);
  app.use('/api/provider/availability', availabilityRoutes);
  app.use('/api/bookings', bookingRoutes);
  app.use('/api/wallet', walletRoutes);
  app.use('/api/notifications', notificationRoutes);
  app.use('/api/categories', categoryRoutes);
  app.use('/api/services', serviceRoutes);
  app.use('/api/provider/services', providerServiceRoutes);
  app.use('/api/provider', providerRoutes);
  app.get('/api/providers/verified-summary', documentController.verifiedSummary);
  app.use('/api/providers', publicAvailabilityRoutes);
  app.use('/api/admin/categories', adminCategoryRoutes);
  app.use('/api/admin', adminRoutes);
  app.use('/api/admin', adminDocumentRoutes);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

export const app = createApp();
export default app;
