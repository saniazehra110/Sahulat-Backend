import assert from 'node:assert/strict';
import test from 'node:test';
import { createProviderAvailabilityController } from '../src/controllers/providerAvailabilityController.js';

const providerId = '507f1f77bcf86cd799439011';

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

test('verified provider availability is stored as UTC weekly windows', async () => {
  let saved;
  const controller = createProviderAvailabilityController({
    findVerifiedProfile: async () => true,
    replaceAvailability: async (_id, windows) => {
      saved = windows;
      return { weeklyWindows: windows };
    },
  });
  const { res, error } = await invoke(controller.replaceMine, {
    user: { _id: providerId },
    body: {
      weeklyWindows: [{ dayOfWeek: 1, startTime: '09:00', endTime: '17:00' }],
    },
  });

  assert.equal(error, undefined);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(saved, [{ dayOfWeek: 1, startMinute: 540, endMinute: 1020 }]);
  assert.equal(res.body.availability.timezone, 'UTC');
});

test('overlapping weekly availability windows are rejected', async () => {
  let saved = false;
  const controller = createProviderAvailabilityController({
    findVerifiedProfile: async () => true,
    replaceAvailability: async () => {
      saved = true;
    },
  });
  const { error } = await invoke(controller.replaceMine, {
    user: { _id: providerId },
    body: {
      weeklyWindows: [
        { dayOfWeek: 1, startTime: '09:00', endTime: '12:00' },
        { dayOfWeek: 1, startTime: '11:45', endTime: '13:00' },
      ],
    },
  });

  assert.equal(error?.statusCode, 400);
  assert.equal(error?.code, 'VALIDATION_ERROR');
  assert.equal(saved, false);
});

test('unverified providers cannot edit availability', async () => {
  let saved = false;
  const controller = createProviderAvailabilityController({
    findVerifiedProfile: async () => false,
    replaceAvailability: async () => {
      saved = true;
    },
  });
  const { error } = await invoke(controller.replaceMine, {
    user: { _id: providerId },
    body: { weeklyWindows: [] },
  });

  assert.equal(error?.statusCode, 403);
  assert.equal(saved, false);
});

test('public availability omits reserved slot starts', async () => {
  const slotStart = new Date((Math.floor(Date.now() / (15 * 60 * 1000)) + 4) * 15 * 60 * 1000);
  const controller = createProviderAvailabilityController({
    findVerifiedProfile: async () => true,
    findBookableService: async () => ({
      durationMinutes: 15,
      providerId,
    }),
    findAvailability: async () => ({
      weeklyWindows: [{
        dayOfWeek: slotStart.getUTCDay(),
        startMinute: 0,
        endMinute: 1440,
      }],
    }),
    listReservedSlots: async () => [{ slotStart }],
  });
  const res = response();
  let error;

  await controller.listPublicSlots(
    {
      params: { providerId },
      query: {
        serviceId: '507f1f77bcf86cd799439012',
        from: slotStart.toISOString(),
        to: new Date(slotStart.getTime() + 30 * 60 * 1000).toISOString(),
      },
    },
    res,
    (nextError) => {
      error = nextError;
    }
  );

  assert.equal(error, undefined);
  assert.equal(res.body.timezone, 'UTC');
  assert.deepEqual(
    res.body.slots.map((slot) => new Date(slot.startAt).getTime()),
    [slotStart.getTime() + 15 * 60 * 1000]
  );
});
