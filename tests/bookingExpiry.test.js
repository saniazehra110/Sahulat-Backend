import assert from 'node:assert/strict';
import test from 'node:test';
import { createBookingController } from '../src/controllers/bookingController.js';
import { expirePendingBookings, PENDING_BOOKING_EXPIRY_MS } from '../src/services/bookingExpiry.js';

const bookingId = '507f1f77bcf86cd799439014';
const providerId = '507f1f77bcf86cd799439012';
const customerId = '507f1f77bcf86cd799439011';

function response() {
  return {
    statusCode: null,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

function invoke(method, req) {
  const res = response();
  let error;
  return Promise.resolve(method(req, res, (nextError) => {
    error = nextError;
  })).then(() => ({ res, error }));
}

function expiryStore(state) {
  return {
    findExpiredBookings: async (now) =>
      state.status === 'requested' && state.expiresAt <= now ? [{ _id: bookingId }] : [],
    expireRequestedBooking: async (_id, now) => {
      if (state.status !== 'requested' || state.expiresAt > now) return null;
      state.status = 'expired';
      state.expiredAt = now;
      state.transitionCount = (state.transitionCount || 0) + 1;
      return { _id: bookingId };
    },
    releaseBookingSlots: async () => {
      state.slotReleases += 1;
    },
    runTx: async (work) => work({}),
  };
}

test('pending booking expires after 15 minutes and releases its reserved slot', async () => {
  const now = new Date();
  const state = {
    status: 'requested',
    expiresAt: new Date(now.getTime() - PENDING_BOOKING_EXPIRY_MS),
    slotReleases: 0,
  };

  const expiredCount = await expirePendingBookings({
    now,
    store: expiryStore(state),
  });

  assert.equal(expiredCount, 1);
  assert.equal(state.status, 'expired');
  assert.equal(state.expiredAt, now);
  assert.equal(state.slotReleases, 1);
});

test('accepted, rejected, and cancelled bookings are not expired or released', async (t) => {
  for (const status of ['accepted', 'rejected', 'cancelled']) {
    await t.test(status, async () => {
      const state = {
        status,
        expiresAt: new Date(Date.now() - PENDING_BOOKING_EXPIRY_MS),
        slotReleases: 0,
      };

      const expiredCount = await expirePendingBookings({
        store: expiryStore(state),
      });

      assert.equal(expiredCount, 0);
      assert.equal(state.status, status);
      assert.equal(state.slotReleases, 0);
    });
  }
});

test('expiry and provider acceptance race has a single winning transition', async () => {
  const state = {
    status: 'requested',
    expiresAt: new Date(Date.now() - 1),
    startAt: new Date(Date.now() + 60 * 60 * 1000),
    slotReleases: 0,
    expiredAt: null,
    transitionCount: 0,
  };
  const expiryStoreForRace = expiryStore(state);
  const controller = createBookingController({
    runTx: async (work) => work({}),
    findVerifiedProfile: async () => true,
    findBooking: async () => ({
      _id: bookingId,
      customerId,
      providerId,
      status: state.status,
      startAt: state.startAt,
      expiresAt: state.expiresAt,
      createdAt: new Date(state.expiresAt.getTime() - PENDING_BOOKING_EXPIRY_MS),
    }),
    acceptPendingBooking: async (_id, now) => {
      if (state.status !== 'requested' || state.expiresAt <= now) return null;
      state.status = 'accepted';
      state.transitionCount += 1;
      return { _id: bookingId, status: state.status };
    },
    expireRequestedBooking: expiryStoreForRace.expireRequestedBooking,
    deleteSlots: async () => {
      state.slotReleases += 1;
    },
    createNotification: async (notification) => notification,
  });

  const [acceptResult, expiredCount] = await Promise.all([
    invoke(controller.accept, {
      user: { _id: providerId, role: 'provider' },
      params: { bookingId },
      body: {},
    }),
    expirePendingBookings({ store: expiryStoreForRace }),
  ]);

  assert.equal(state.status, 'expired');
  assert.equal(state.transitionCount, 1);
  assert.equal(state.slotReleases, 1);
  assert.equal(acceptResult.error?.statusCode, 409);
  assert.ok(['BOOKING_EXPIRED', 'BOOKING_STATE_CONFLICT'].includes(acceptResult.error?.code));
  assert.ok(expiredCount === 0 || expiredCount === 1);
  assert.notEqual(state.status, 'accepted');
});

test('a provider acceptance that wins before expiry is not later expired', async () => {
  const state = {
    status: 'requested',
    expiresAt: new Date(Date.now() + PENDING_BOOKING_EXPIRY_MS),
    startAt: new Date(Date.now() + 60 * 60 * 1000),
    slotReleases: 0,
    transitionCount: 0,
  };
  const controller = createBookingController({
    runTx: async (work) => work({}),
    findVerifiedProfile: async () => true,
    findBooking: async () => ({
      _id: bookingId,
      customerId,
      providerId,
      status: state.status,
      startAt: state.startAt,
      expiresAt: state.expiresAt,
    }),
    acceptPendingBooking: async (_id, now) => {
      if (state.status !== 'requested' || state.expiresAt <= now) return null;
      state.status = 'accepted';
      state.transitionCount += 1;
      return {
        _id: bookingId,
        customerId,
        providerId,
        serviceTitle: 'Pipe repair',
        status: state.status,
      };
    },
    expireRequestedBooking: expiryStore(state).expireRequestedBooking,
    deleteSlots: async () => {
      state.slotReleases += 1;
    },
    createNotification: async (notification) => notification,
  });

  const { res, error } = await invoke(controller.accept, {
    user: { _id: providerId, role: 'provider' },
    params: { bookingId },
    body: {},
  });
  const laterSweep = await expirePendingBookings({
    now: new Date(state.expiresAt.getTime() + 1),
    store: expiryStore(state),
  });

  assert.equal(error, undefined);
  assert.equal(res.statusCode, 200);
  assert.equal(state.status, 'accepted');
  assert.equal(state.transitionCount, 1);
  assert.equal(state.slotReleases, 0);
  assert.equal(laterSweep, 0);
});
