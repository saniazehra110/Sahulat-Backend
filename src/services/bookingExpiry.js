import { Booking } from '../models/Booking.js';
import { BookingSlot } from '../models/BookingSlot.js';
import { runInTransaction } from '../config/db.js';

export const PENDING_BOOKING_EXPIRY_MS = 15 * 60 * 1000;
const DEFAULT_BATCH_SIZE = 100;
const SWEEP_INTERVAL_MS = 10 * 1000;

let workerTimer = null;
let sweepRunning = false;

export function expiredPendingBookingFilter(now) {
  const legacyCutoff = new Date(now.getTime() - PENDING_BOOKING_EXPIRY_MS);
  return {
    status: 'requested',
    $or: [
      { expiresAt: { $lte: now } },
      {
        expiresAt: { $exists: false },
        createdAt: { $lte: legacyCutoff },
      },
    ],
  };
}

export function acceptablePendingBookingFilter(now) {
  const legacyCutoff = new Date(now.getTime() - PENDING_BOOKING_EXPIRY_MS);
  return {
    status: 'requested',
    $or: [
      { expiresAt: { $gt: now } },
      {
        expiresAt: { $exists: false },
        createdAt: { $gt: legacyCutoff },
      },
    ],
  };
}

const defaultStore = {
  findExpiredBookings: (now, limit) =>
    Booking.find(expiredPendingBookingFilter(now))
      .select('_id')
      .sort({ expiresAt: 1, createdAt: 1 })
      .limit(limit)
      .lean(),
  expireRequestedBooking: (bookingId, now, session) =>
    Booking.findOneAndUpdate(
      { _id: bookingId, ...expiredPendingBookingFilter(now) },
      { $set: { status: 'expired', expiredAt: now } },
      { new: true, session, runValidators: true }
    ),
  releaseBookingSlots: (bookingId, session) =>
    BookingSlot.deleteMany({ bookingId }, { session }),
  runTx: (work) => runInTransaction(work),
};

export async function expirePendingBookings({
  now = new Date(),
  batchSize = DEFAULT_BATCH_SIZE,
  store = defaultStore,
} = {}) {
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
    throw new TypeError('Expiry sweep requires a valid timestamp');
  }
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 1000) {
    throw new TypeError('Expiry batch size must be an integer between 1 and 1000');
  }

  const candidates = await store.findExpiredBookings(now, batchSize);
  if (candidates.length === 0) return 0;

  return store.runTx(async (session) => {
    let expiredCount = 0;
    for (const candidate of candidates) {
      const booking = await store.expireRequestedBooking(candidate._id, now, session);
      if (!booking) continue;
      await store.releaseBookingSlots(booking._id, session);
      expiredCount += 1;
    }
    return expiredCount;
  });
}

export function startBookingExpiryWorker() {
  if (workerTimer) return workerTimer;

  const runSweep = () => {
    if (sweepRunning) return;
    sweepRunning = true;
    expirePendingBookings()
      .catch((error) => {
        console.error('[Booking Expiry] Sweep failed:', error?.message || error);
      })
      .finally(() => {
        sweepRunning = false;
      });
  };

  workerTimer = setInterval(runSweep, SWEEP_INTERVAL_MS);
  workerTimer.unref();
  runSweep();
  return workerTimer;
}
