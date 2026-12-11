import 'dotenv/config';
import dns from 'node:dns';
dns.setServers(['8.8.8.8', '1.1.1.1']);
import http from 'http';
import { Server as SocketIOServer } from 'socket.io';
import app from './app.js';
import { corsOptions } from './config/cors.js';
import { connectDatabase, ensureModelIndexes } from './config/db.js';
import { env } from './config/env.js';
import { ALL_MODELS } from './models/index.js';
import { User } from './models/User.js';
import { startBookingExpiryWorker } from './services/bookingExpiry.js';
import { verifyAccessToken } from './utils/jwt.js';

async function startLocalServer() {
  const db = await connectDatabase();
  await ensureModelIndexes(ALL_MODELS);
  startBookingExpiryWorker();

  const httpServer = http.createServer(app);
  const io = new SocketIOServer(httpServer, {
    cors: corsOptions,
  });

  io.use(async (socket, next) => {
    const token = socket.handshake.auth?.accessToken;
    if (token === undefined) return next();
    if (typeof token !== 'string' || token.length === 0) {
      return next(new Error('Socket authentication failed'));
    }

    try {
      const payload = verifyAccessToken(token);
      const user = await User.findById(payload.sub).select('_id isActive');
      if (!user || !user.isActive) {
        return next(new Error('Socket authentication failed'));
      }
      socket.data.userId = String(user._id);
      return next();
    } catch {
      return next(new Error('Socket authentication failed'));
    }
  });

  io.on('connection', (socket) => {
    if (socket.data.userId) {
      socket.join(`user:${socket.data.userId}`);
    }
    socket.on('disconnect', () => {
      // Room cleanup handled automatically by Socket.IO
    });
  });

  app.set('io', io);

  httpServer.listen(env.port, () => {
    console.log(`[Sahulat Backend] Express + Socket.IO listening on http://localhost:${env.port}`);
    if (!db.replicaSetSupported) {
      console.warn('[Sahulat DB] Multi-document transactions require a MongoDB Replica Set.');
    }
  });
}

startLocalServer().catch((error) => {
  console.error(
    '[Sahulat Backend] Startup failed:',
    error?.message || 'Unknown startup error'
  );
  process.exitCode = 1;
});
