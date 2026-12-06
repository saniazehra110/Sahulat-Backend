import mongoose from 'mongoose';
import { AppError } from '../utils/errors.js';
import { env } from './env.js';

const dbStatus = {
  connected: false,
  state: 'disconnected',
  replicaSetSupported: false,
  replicaSetName: null,
  message: 'MONGODB_URI not configured',
};

export function getDatabaseStatus() {
  return { ...dbStatus };
}

export async function connectDatabase() {
  if (!env.mongoUri) {
    dbStatus.connected = false;
    dbStatus.state = 'unconfigured';
    dbStatus.replicaSetSupported = false;
    dbStatus.message = 'MONGODB_URI is not set in environment variables.';
    console.log(`[Sahulat DB] ${dbStatus.message}`);
    return getDatabaseStatus();
  }

  try {
    await mongoose.connect(env.mongoUri, {
      serverSelectionTimeoutMS: 8000,
    });

    const adminDb = mongoose.connection.db?.admin();
    const helloResult = adminDb ? await adminDb.command({ hello: 1 }) : null;
    const replicaSetName = helloResult?.setName ? String(helloResult.setName) : null;
    const replicaSetSupported = Boolean(replicaSetName || helloResult?.msg === 'isdbgrid');

    dbStatus.connected = true;
    dbStatus.state = 'connected';
    dbStatus.replicaSetSupported = replicaSetSupported;
    dbStatus.replicaSetName = replicaSetName;
    dbStatus.message = replicaSetSupported
      ? `Connected to MongoDB Replica Set (${replicaSetName || 'sharded'})`
      : 'Connected to standalone MongoDB; multi-document ACID transactions require a Replica Set.';

    if (!replicaSetSupported) {
      console.warn(`[Sahulat DB] WARNING: ${dbStatus.message}`);
    } else {
      console.log(`[Sahulat DB] ${dbStatus.message}`);
    }
  } catch (error) {
    const errMsg = error instanceof Error ? error.message : 'Unknown connection error';
    dbStatus.connected = false;
    dbStatus.state = 'error';
    dbStatus.replicaSetSupported = false;
    dbStatus.message = errMsg;
    console.error(`[Sahulat DB] Connection failed: ${errMsg}`);
  }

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
    dbStatus.connected = false;
    dbStatus.state = 'disconnected';
    dbStatus.replicaSetSupported = false;
    dbStatus.replicaSetName = null;
  }
}
