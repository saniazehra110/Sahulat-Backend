import assert from 'node:assert/strict';
import test from 'node:test';
import { createAdminDashboardController } from '../src/controllers/adminDashboardController.js';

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

test('admin dashboard returns database-backed statistics', async () => {
  const stats = { users: { total: 4 }, bookings: { completed: 2 } };
  const controller = createAdminDashboardController({
    getStats: async () => stats,
  });
  const res = response();
  let error;

  await controller.stats({}, res, (nextError) => {
    error = nextError;
  });

  assert.equal(error, undefined);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { stats });
});

test('admin booking search validates filters and pagination before querying', async () => {
  let filters;
  const controller = createAdminDashboardController({
    findBookingPage: async (filter, search, skip, limit) => {
      filters = { filter, search, skip, limit };
      return { bookings: [], total: 0 };
    },
  });
  const res = response();
  let error;

  await controller.listBookings(
    {
      query: {
        status: 'accepted',
        paymentStatus: 'held',
        search: 'Plumbing',
        page: '2',
        limit: '10',
      },
    },
    res,
    (nextError) => {
      error = nextError;
    }
  );

  assert.equal(error, undefined);
  assert.deepEqual(filters, {
    filter: { status: 'accepted', paymentStatus: 'held' },
    search: 'Plumbing',
    skip: 10,
    limit: 10,
  });
  assert.equal(res.body.pagination.total, 0);
});
