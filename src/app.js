import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import { corsOptions } from './config/cors.js';
import { connectDatabase, getDatabaseStatus } from './config/db.js';
import { env } from './config/env.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { authRouter } from './routes/authRoutes.js';
import { sanitizeBodyMiddleware } from './utils/sanitize.js';

export function createApp({ authRoutes = authRouter } = {}) {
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

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

export const app = createApp();
export default app;
