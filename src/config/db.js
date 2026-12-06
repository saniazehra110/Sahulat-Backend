import mongoose from 'mongoose';
import dns from 'node:dns';
dns.setServers(['8.8.8.8', '1.1.1.1']);
import { AppError } from '../utils/errors.js';
import { env } from './env.js';

const dbStatus = {
  connected: false,
  state: 'disconnected',
  replicaSetSupported: false,
  replicaSetName: null,
  message: 'MongoDB is not connected',
};

const connectionCache =
  globalThis.__sahulatMongoConnection ||
  (globalThis.__sahulatMongoConnection = { promise: null, info: null });

function updateStatus(info) {
  dbStatus.connected = true;
  dbStatus.state = 'connected';
  dbStatus.replicaSetSupported = info.replicaSetSupported;
  dbStatus.replicaSetName = info.replicaSetName;
  dbStatus.message = info.replicaSetSupported
    ? `Connected to MongoDB Replica Set (${info.replicaSetName || 'sharded'})`
    : 'Connected to standalone MongoDB; multi-document ACID transactions require a Replica Set.';
}

async function inspectConnection() {
  const adminDb = mongoose.connection.db?.admin();
  const helloResult = adminDb ? await adminDb.command({ hello: 1 }) : null;
  const replicaSetName = helloResult?.setName ? String(helloResult.setName) : null;

  return {
    replicaSetName,
    replicaSetSupported: Boolean(replicaSetName || helloResult?.msg === 'isdbgrid'),
  };
}

export function getDatabaseStatus() {
  return { ...dbStatus };
}

export async function connectDatabase() {
  if (!env.mongoUri) {
    dbStatus.connected = false;
    dbStatus.state = 'unconfigured';
    dbStatus.replicaSetSupported = false;
    dbStatus.replicaSetName = null;
    dbStatus.message = 'Missing env: MONGODB_URI';
    throw new AppError(dbStatus.message, 503, 'MONGODB_URI_MISSING');
  }

  if (mongoose.connection.readyState === 1 && connectionCache.info) {
    updateStatus(connectionCache.info);
    return getDatabaseStatus();
  }

  if (mongoose.connection.readyState === 0 && connectionCache.info) {
    connectionCache.promise = null;
    connectionCache.info = null;
  }

  if (!connectionCache.promise) {
    connectionCache.promise = mongoose
      .connect(env.mongoUri, { serverSelectionTimeoutMS: 8000 })
      .then(inspectConnection)
      .then((info) => {
        connectionCache.info = info;
        return info;
      })
      .catch((error) => {
        connectionCache.promise = null;
        connectionCache.info = null;
        dbStatus.connected = false;
        dbStatus.state = 'error';
        dbStatus.replicaSetSupported = false;
        dbStatus.replicaSetName = null;
        dbStatus.message = 'MongoDB connection failed';
       
        console.error(
          '[Sahulat DB] MongoDB connection failed:',
          error?.name || 'Error',
          error?.code || 'unknown',
          '-',
          error?.message
        );
     
        throw new AppError('MongoDB connection failed', 503, 'DB_CONNECTION_FAILED');
      });
  }

  const info = await connectionCache.promise;
  updateStatus(info);
  return getDatabaseStatus();
}

export async function ensureModelIndexes(models) {
  if (mongoose.connection.readyState !== 1) {
    return;
  }
  await Promise.all(models.map((Model) => Model.createIndexes()));
}

export async function runInTransaction(work) {
  if (mongoose.connection.readyState !== 1) {
    throw new AppError('Database is not connected', 503, 'DB_UNAVAILABLE');
  }
  if (!dbStatus.replicaSetSupported) {
    throw new AppError(
      'MongoDB Replica Set is required for multi-document ACID transactions',
      503,
      'REPLICA_SET_REQUIRED'
    );
  }

  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      result = await work(session);
    });
    return result;
  } finally {
    await session.endSession();
  }
}

export async function disconnectDatabase() {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
  connectionCache.promise = null;
  connectionCache.info = null;
  dbStatus.connected = false;
  dbStatus.state = 'disconnected';
  dbStatus.replicaSetSupported = false;
  dbStatus.replicaSetName = null;
  dbStatus.message = 'MongoDB is not connected';
}
