import http from 'http';
import { Server as SocketIOServer } from 'socket.io';
import { createApp } from './app.js';
import { configureCloudinary } from './config/cloudinary.js';
import { corsOptions } from './config/cors.js';
import { connectDatabase, ensureModelIndexes } from './config/db.js';
import { env } from './config/env.js';
import { ALL_MODELS } from './models/index.js';

async function bootstrap() {
  const db = await connectDatabase();
  if (db.connected) {
    await ensureModelIndexes(ALL_MODELS);
  }
  configureCloudinary();

  const app = createApp();
  const httpServer = http.createServer(app);

  const io = new SocketIOServer(httpServer, {
    cors: corsOptions,
  });

  io.on('connection', (socket) => {
    socket.on('disconnect', () => {
      // Room cleanup handled automatically by Socket.IO
    });
  });

  app.set('io', io);

  httpServer.listen(env.port, () => {
    console.log(`[Sahulat Backend] Express + Socket.IO listening on http://localhost:${env.port}`);
  });
}

bootstrap().catch((err) => {
  console.error('[Sahulat Backend] Fatal startup error:', err);
  process.exit(1);
});
