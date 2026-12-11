import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import request from 'supertest';
import { createBookingController } from '../src/controllers/bookingController.js';
import { createBookingRouter } from '../src/routes/bookingRoutes.js';
import { requireCustomer, requireProvider } from '../src/middleware/auth.js';

const customerId = '507f1f77bcf86cd799439011';
const providerId = '507f1f77bcf86cd799439012';
const serviceId = '507f1f77bcf86cd799439013';
const bookingId = '507f1f77bcf86cd799439014';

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

function futureSlot() {
  const slotMs = 15 * 60 * 1000;
  return new Date((Math.floor(Date.now() / slotMs) + 4) * slotMs);
}

function createStore(overrides = {}) {
  return {
    runTx: (work) => work({}),
    findBookingByKey: async () => null,
    findBookableService: async () => ({
      _id: serviceId,
      providerId,
      title: 'Pipe repair',
      pricePKR: 1500,
      pricingType: 'fixed',
      durationMinutes: 60,
    }),
    findVerifiedProfile: async () => true,
    findAvailability: async () => ({
      weeklyWindows: [{ dayOfWeek: futureSlot().getUTCDay(), startMinute: 0, endMinute: 1440 }],
    }),
    createBooking: async (data) => ({ _id: bookingId, ...data }),
    createSlots: async () => [],
    createNotification: async (data) => ({ _id: '507f1f77bcf86cd799439015', ...data }),
    findBooking: async () => null,
    updateBooking: async () => null,
    deleteSlots: async () => {},
    listForUser: async () => [],
    findTransaction: async () => null,
    adjustBalance: async () => null,
    createTransaction: async () => {},
    ...overrides,
  };
}

test('booking creation reserves 15-minute slots and snapshots price', async () => {
  let savedSlots;
  let savedNotification;
  let savedBooking;
  const startAt = futureSlot();
  const requestStartedAt = Date.now();
  const controller = createBookingController(
    createStore({
      findAvailability: async () => ({
        weeklyWindows: [{ dayOfWeek: startAt.getUTCDay(), startMinute: 0, endMinute: 1440 }],
      }),
      createSlots: async (slots) => {
        savedSlots = slots;
      },
      createNotification: async (data) => {
        savedNotification = data;
        return { _id: '507f1f77bcf86cd799439015', ...data };
      },
      createBooking: async (data) => {
        savedBooking = data;
        return { _id: bookingId, ...data };
      },
    })
  );
  const { res, error } = await invoke(controller.create, {
    user: { _id: customerId, role: 'customer' },
    body: { serviceId, startAt: startAt.toISOString() },
    get: (name) => name === 'Idempotency-Key' ? 'booking-key-0001' : undefined,
  });

  assert.equal(error, undefined);
  assert.equal(res.statusCode, 201);
  assert.equal(res.body.booking.amountPKR, 1500);
  assert.equal(res.body.booking.status, 'requested');
  assert.ok(savedBooking.expiresAt.getTime() >= requestStartedAt + 15 * 60 * 1000);
  assert.ok(savedBooking.expiresAt.getTime() <= Date.now() + 15 * 60 * 1000);
  assert.equal(savedSlots.length, 4);
  assert.equal(savedNotification.type, 'booking_requested');
  assert.equal(savedNotification.userId, providerId);
});

test('unverified providers cannot receive new booking requests', async () => {
  let created = false;
  const startAt = futureSlot();
  const controller = createBookingController(
    createStore({
      findVerifiedProfile: async () => null,
      createBooking: async () => {
        created = true;
      },
    })
  );
  const { error } = await invoke(controller.create, {
    user: { _id: customerId, role: 'customer' },
    body: { serviceId, startAt: startAt.toISOString() },
    get: () => 'booking-key-0002',
  });

  assert.equal(error?.statusCode, 403);
  assert.equal(error?.code, 'PROVIDER_NOT_VERIFIED');
  assert.equal(created, false);
});

test('duplicate slot reservation fails with a conflict', async () => {
  const startAt = futureSlot();
  const controller = createBookingController(
    createStore({
      createSlots: async () => {
        const error = new Error('duplicate slot');
        error.code = 11000;
        throw error;
      },
    })
  );
  const { error } = await invoke(controller.create, {
    user: { _id: customerId, role: 'customer' },
    body: { serviceId, startAt: startAt.toISOString() },
    get: () => 'booking-key-0003',
  });

  assert.equal(error?.statusCode, 409);
  assert.equal(error?.code, 'SLOT_UNAVAILABLE');
});

test('booking outside provider availability is rejected without creating a booking', async () => {
  let created = false;
  const startAt = futureSlot();
  const controller = createBookingController(
    createStore({
      findAvailability: async () => ({ weeklyWindows: [] }),
      createBooking: async () => {
        created = true;
      },
    })
  );
  const { error } = await invoke(controller.create, {
    user: { _id: customerId, role: 'customer' },
    body: { serviceId, startAt: startAt.toISOString() },
    get: (name) => name === 'Idempotency-Key' ? 'booking-key-unavailable' : undefined,
  });

  assert.equal(error?.statusCode, 409);
  assert.equal(error?.code, 'SLOT_UNAVAILABLE');
  assert.equal(created, false);
});

test('booking routes restrict creation and provider decisions by role', async () => {
  const actions = [];
  const controller = Object.fromEntries(
    ['listMine', 'getMine', 'create', 'pay', 'accept', 'reject', 'cancel', 'complete'].map((name) => [
      name,
      (_req, res) => {
        actions.push(name);
        return res.status(200).json({ action: name });
      },
    ])
  );
  const router = createBookingRouter({
    controller,
    authMiddleware(req, _res, next) {
      req.user = { _id: customerId, role: req.get('x-test-role') };
      return next();
    },
    customerMiddleware: requireCustomer,
    providerMiddleware: requireProvider,
    csrfMiddleware(_req, _res, next) {
      return next();
    },
    expirySweep: async () => {},
  });
  const app = express();
  app.use(express.json());
  app.use('/bookings', router);
  app.use((error, _req, res, _next) => {
    res.status(error.statusCode || 500).json({ error: error.message });
  });

  await request(app)
    .post('/bookings')
    .set('x-test-role', 'provider')
    .send({})
    .expect(403);
  await request(app)
    .patch(`/bookings/${bookingId}/accept`)
    .set('x-test-role', 'customer')
    .expect(403);
  await request(app)
    .post('/bookings')
    .set('x-test-role', 'customer')
    .send({})
    .expect(200);
  await request(app)
    .patch(`/bookings/${bookingId}/accept`)
    .set('x-test-role', 'provider')
    .expect(200);

  assert.deepEqual(actions, ['create', 'accept']);
});

test('provider cannot reject an expired booking request', async () => {
  const expiresAt = new Date(Date.now() - 1);
  let status = 'requested';
  let releasedSlots = 0;
  const controller = createBookingController(
    createStore({
      findBooking: async () => ({
        _id: bookingId,
        customerId,
        providerId,
        status,
        expiresAt,
        createdAt: new Date(expiresAt.getTime() - 15 * 60 * 1000),
      }),
      rejectPendingBooking: async (_id, now) => {
        if (status !== 'requested' || expiresAt <= now) return null;
        status = 'rejected';
        return { _id: bookingId, status };
      },
      expireRequestedBooking: async (_id, now) => {
        if (status !== 'requested' || expiresAt > now) return null;
        status = 'expired';
        return { _id: bookingId, status };
      },
      deleteSlots: async () => {
        releasedSlots += 1;
      },
    })
  );

  const { error } = await invoke(controller.reject, {
    user: { _id: providerId, role: 'provider' },
    params: { bookingId },
    body: {},
  });

  assert.equal(error?.statusCode, 409);
  assert.equal(error?.code, 'BOOKING_EXPIRED');
  assert.equal(status, 'expired');
  assert.equal(releasedSlots, 1);
});

test('customers cannot pay before provider acceptance', async () => {
  let debited = false;
  const controller = createBookingController(
    createStore({
      findBooking: async () => ({
        _id: bookingId,
        customerId,
        providerId,
        status: 'requested',
        paymentStatus: 'unpaid',
      }),
      adjustBalance: async () => {
        debited = true;
      },
    })
  );
  const { error } = await invoke(controller.pay, {
    user: { _id: customerId, role: 'customer' },
    params: { bookingId },
    body: {},
  });

  assert.equal(error?.statusCode, 409);
  assert.equal(error?.code, 'BOOKING_NOT_PAYABLE');
  assert.equal(debited, false);
});

test('accepted booking payment is debited once and held', async () => {
  const startAt = new Date(futureSlot().getTime() + 60 * 60 * 1000);
  const booking = {
    _id: bookingId,
    customerId,
    providerId,
    serviceId,
    serviceTitle: 'Pipe repair',
    startAt,
    endAt: new Date(startAt.getTime() + 60 * 60 * 1000),
    durationMinutes: 60,
    amountPaise: 150000,
    status: 'accepted',
    paymentStatus: 'unpaid',
  };
  let updated;
  let debitCount = 0;
  let transaction;
  const controller = createBookingController(
    createStore({
      findBooking: async () => booking,
      findTransaction: async () => transaction || null,
      adjustBalance: async (_userId, _role, direction, amountPaise) => {
        assert.equal(direction, 'debit');
        assert.equal(amountPaise, booking.amountPaise);
        debitCount += 1;
        return { balancePaise: 0 };
      },
      createTransaction: async (data) => {
        transaction = { _id: '507f1f77bcf86cd799439016', ...data };
        return transaction;
      },
      updateBooking: async (_id, _status, data) => {
        updated = { ...booking, ...data };
        return updated;
      },
      createNotification: async (data) => ({ _id: '507f1f77bcf86cd799439017', ...data }),
    })
  );
  const { res, error } = await invoke(controller.pay, {
    user: { _id: customerId, role: 'customer' },
    params: { bookingId },
    body: {},
  });

  assert.equal(error, undefined);
  assert.equal(res.statusCode, 201);
  assert.equal(updated.paymentStatus, 'held');
  assert.equal(debitCount, 1);
});

test('cancelling a paid booking before start refunds exactly once', async () => {
  const startAt = new Date(futureSlot().getTime() + 60 * 60 * 1000);
  const booking = {
    _id: bookingId,
    customerId,
    providerId,
    serviceId,
    serviceTitle: 'Pipe repair',
    startAt,
    endAt: new Date(startAt.getTime() + 60 * 60 * 1000),
    durationMinutes: 60,
    amountPaise: 150000,
    status: 'accepted',
    paymentStatus: 'held',
  };
  let transaction;
  let updated;
  let creditCount = 0;
  const controller = createBookingController(
    createStore({
      findBooking: async () => booking,
      findTransaction: async (key) => key.startsWith('booking-refund:') ? transaction || null : null,
      adjustBalance: async (_userId, _role, direction, amountPaise) => {
        assert.equal(direction, 'credit');
        assert.equal(amountPaise, booking.amountPaise);
        creditCount += 1;
        return { balancePaise: amountPaise };
      },
      createTransaction: async (data) => {
        transaction = { _id: '507f1f77bcf86cd799439018', ...data };
        return transaction;
      },
      updateBooking: async (_id, _status, data) => {
        updated = { ...booking, ...data };
        return updated;
      },
    })
  );
  const { res, error } = await invoke(controller.cancel, {
    user: { _id: customerId, role: 'customer' },
    params: { bookingId },
    body: {},
  });

  assert.equal(error, undefined);
  assert.equal(res.statusCode, 200);
  assert.equal(updated.status, 'cancelled');
  assert.equal(updated.paymentStatus, 'refunded');
  assert.equal(creditCount, 1);
});

test('provider settlement requires a paid booking after scheduled end', async () => {
  const endAt = new Date(Date.now() - 60 * 60 * 1000);
  const booking = {
    _id: bookingId,
    customerId,
    providerId,
    serviceId,
    serviceTitle: 'Pipe repair',
    startAt: new Date(endAt.getTime() - 60 * 60 * 1000),
    endAt,
    durationMinutes: 60,
    amountPaise: 150000,
    status: 'accepted',
    paymentStatus: 'held',
  };
  let updated;
  let transaction;
  const controller = createBookingController(
    createStore({
      findBooking: async () => booking,
      findVerifiedProfile: async () => true,
      findTransaction: async () => transaction || null,
      adjustBalance: async (_userId, _role, direction, amountPaise) => {
        assert.equal(direction, 'credit');
        return { balancePaise: amountPaise };
      },
      createTransaction: async (data) => {
        transaction = { _id: '507f1f77bcf86cd799439019', ...data };
        return transaction;
      },
      updateBooking: async (_id, _status, data) => {
        updated = { ...booking, ...data };
        return updated;
      },
    })
  );
  const { res, error } = await invoke(controller.complete, {
    user: { _id: providerId, role: 'provider' },
    params: { bookingId },
    body: {},
  });

  assert.equal(error, undefined);
  assert.equal(res.statusCode, 200);
  assert.equal(updated.status, 'completed');
  assert.equal(updated.paymentStatus, 'settled');
});
