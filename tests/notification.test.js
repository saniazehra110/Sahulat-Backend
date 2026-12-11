import assert from 'node:assert/strict';
import test from 'node:test';
import { createNotificationController } from '../src/controllers/notificationController.js';

const userId = '507f1f77bcf86cd799439011';
const notificationId = '507f1f77bcf86cd799439012';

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

test('notification reads are scoped to the authenticated user', async () => {
  let requestedUserId;
  const controller = createNotificationController({
    markRead: async (id, ownerId) => {
      assert.equal(id, notificationId);
      requestedUserId = ownerId;
      return {
        _id: notificationId,
        userId: ownerId,
        type: 'booking_accepted',
        title: 'Booking accepted',
        message: 'A booking was accepted.',
        entityType: 'booking',
        entityId: notificationId,
        readAt: new Date(),
        createdAt: new Date(),
      };
    },
  });
  const res = response();
  let error;

  await controller.markRead(
    { params: { notificationId }, user: { _id: userId } },
    res,
    (nextError) => {
      error = nextError;
    }
  );

  assert.equal(error, undefined);
  assert.equal(requestedUserId, userId);
  assert.equal(res.statusCode, 200);
});

test('notification listing returns only the controller-provided private records', async () => {
  const controller = createNotificationController({
    listForUser: async (ownerId, limit) => {
      assert.equal(ownerId, userId);
      assert.equal(limit, 5);
      return [{
        _id: notificationId,
        userId,
        type: 'booking_accepted',
        title: 'Booking accepted',
        message: 'A booking was accepted.',
        entityType: 'booking',
        entityId: notificationId,
        readAt: null,
        createdAt: new Date(),
      }];
    },
  });
  const res = response();
  let error;

  await controller.listMine(
    { query: { limit: '5' }, user: { _id: userId } },
    res,
    (nextError) => {
      error = nextError;
    }
  );

  assert.equal(error, undefined);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.notifications.length, 1);
});
