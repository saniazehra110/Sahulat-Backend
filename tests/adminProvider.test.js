import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import request from 'supertest';
import { createAdminProviderController } from '../src/controllers/adminProviderController.js';
import { requireAdmin } from '../src/middleware/auth.js';
import { createAdminRouter } from '../src/routes/adminRoutes.js';

const validProviderId = '507f1f77bcf86cd799439011';

function createResponse() {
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

function createProfile(status, userId = validProviderId) {
  return {
    userId: {
      _id: userId,
      fullName: 'Provider Example',
      email: 'provider@example.com',
      phone: '03001234567',
      city: 'Lahore',
    },
    serviceCities: ['Lahore'],
    verificationStatus: status,
  };
}

test('admin decision changes only pending applications to the existing status values', async () => {
  for (const [decision, expectedStatus] of [
    ['approve', 'verified'],
    ['reject', 'rejected'],
  ]) {
    let updateStatus;
    const controller = createAdminProviderController({
      transitionPendingApplication: async (_id, status) => {
        updateStatus = status;
        return createProfile(status);
      },
      findApplicationByUserId: async () => null,
    });
    const req = { params: { providerId: validProviderId }, body: {} };
    const res = createResponse();
    let nextError;

    await controller[decision](req, res, (error) => {
      nextError = error;
    });

    assert.equal(nextError, undefined);
    assert.equal(updateStatus, expectedStatus);
    assert.equal(res.body.application.verificationStatus, expectedStatus);
  }
});

test('decision rejects a provider whose application is no longer pending', async () => {
  const controller = createAdminProviderController({
    transitionPendingApplication: async () => null,
    findApplicationByUserId: async () => createProfile('verified'),
  });
  const res = createResponse();
  let nextError;

  await controller.reject(
    { params: { providerId: validProviderId }, body: {} },
    res,
    (error) => {
      nextError = error;
    }
  );

  assert.equal(nextError?.statusCode, 409);
  assert.equal(nextError?.code, 'PROVIDER_APPLICATION_ALREADY_REVIEWED');
});

test('decision validates provider IDs and rejects status input', async () => {
  const controller = createAdminProviderController({
    transitionPendingApplication: async () => {
      throw new Error('Must not update');
    },
    findApplicationByUserId: async () => null,
  });

  for (const [req, expectedStatus] of [
    [{ params: { providerId: 'not-an-id' }, body: {} }, 400],
    [
      {
        params: { providerId: validProviderId },
        body: { verificationStatus: 'verified' },
      },
      400,
    ],
  ]) {
    let nextError;
    await controller.approve(req, createResponse(), (error) => {
      nextError = error;
    });
    assert.equal(nextError?.statusCode, expectedStatus);
  }
});

test('provider list defaults to pending and returns the providers response shape', async () => {
  let queriedStatus;
  const controller = createAdminProviderController({
    listApplicationsByStatus: async (status) => {
      queriedStatus = status;
      return [createProfile(status)];
    },
  });
  const res = createResponse();

  await controller.listByStatus({ query: {} }, res, (error) => {
    throw error;
  });

  assert.equal(queriedStatus, 'pending');
  assert.deepEqual(Object.keys(res.body), ['providers']);
  assert.equal(res.body.providers[0].verificationStatus, 'pending');
});

test('provider list accepts the existing statuses and rejects invalid values', async () => {
  for (const status of ['pending', 'verified', 'rejected']) {
    let queriedStatus;
    const controller = createAdminProviderController({
      listApplicationsByStatus: async (value) => {
        queriedStatus = value;
        return [createProfile(value)];
      },
    });
    const res = createResponse();

    await controller.listByStatus({ query: { status } }, res, (error) => {
      throw error;
    });

    assert.equal(queriedStatus, status);
    assert.equal(res.body.providers[0].verificationStatus, status);
  }

  let queried = false;
  const controller = createAdminProviderController({
    listApplicationsByStatus: async () => {
      queried = true;
      return [];
    },
  });
  let nextError;

  await controller.listByStatus({ query: { status: 'approved' } }, createResponse(), (error) => {
    nextError = error;
  });

  assert.equal(nextError?.statusCode, 400);
  assert.equal(queried, false);
});

test('admin provider search supports status filtering and pagination', async () => {
  let listArguments;
  let countArguments;
  const controller = createAdminProviderController({
    listApplicationsByStatus: async (...args) => {
      listArguments = args;
      return [createProfile(args[0])];
    },
    countApplicationsByStatus: async (...args) => {
      countArguments = args;
      return 23;
    },
  });
  const res = createResponse();

  await controller.listByStatus(
    { query: { status: 'verified', search: 'provider', page: '2', limit: '10' } },
    res,
    (error) => {
      throw error;
    }
  );

  assert.equal(listArguments[0], 'verified');
  assert.deepEqual(listArguments[1], { search: 'provider', skip: 10, limit: 10 });
  assert.deepEqual(countArguments, ['verified', 'provider']);
  assert.deepEqual(res.body.pagination, { page: 2, limit: 10, total: 23 });
});

test('admin authorization denies customers and providers', () => {
  for (const role of ['customer', 'provider']) {
    let nextError;
    requireAdmin({ user: { role } }, {}, (error) => {
      nextError = error;
    });

    test('admin approval requires both latest CNIC documents to be accepted', async () => {
      const controller = createAdminProviderController({
        latestAcceptedDocumentTypes: async () => ['cnic_front'],
        transitionPendingApplication: async () => {
          throw new Error('Must not approve without both CNIC documents');
        },
      });
      let nextError;
      await controller.approve(
        { params: { providerId: validProviderId }, body: {} },
        createResponse(),
        (error) => {
          nextError = error;
        }
      );
      assert.equal(nextError?.statusCode, 409);
      assert.equal(nextError?.code, 'CNIC_DOCUMENTS_NOT_ACCEPTED');
    });
    assert.equal(nextError?.statusCode, 403);
  }
});

test('admin provider routes return 403 for customer and provider roles', async () => {
  const decisions = [];
  const router = createAdminRouter({
    authMiddleware(req, _res, next) {
      req.user = { role: req.get('x-test-role') };
      return next();
    },
     csrfMiddleware(_req, _res, next) {
  return next();
},
     controller: {
     listPending(_req, res) {
        return res.status(200).json({ applications: [] });
      },
      listByStatus(req, res) {
        return res.status(200).json({ providers: [], status: req.query.status });
      },
      getDetails(_req, res) {
        return res.status(200).json({ application: null });
      },
      approve(_req, res) {
        decisions.push('approve');
        return res.status(200).json({ application: null });
      },
      reject(_req, res) {
        decisions.push('reject');
        return res.status(200).json({ application: null });
      },
    },
  });
  const app = express();
  app.use('/api/admin', router);
  app.use((error, _req, res, _next) => {
    res.status(error.statusCode || 500).json({ error: error.message });
  });

  for (const role of ['customer', 'provider']) {
    await request(app)
      .get('/api/admin/providers/pending')
      .set('x-test-role', role)
      .expect(403);
  }
  await request(app)
    .get('/api/admin/providers/pending')
    .set('x-test-role', 'admin')
    .expect(200);
  await request(app)
    .get('/api/admin/providers?status=verified')
    .set('x-test-role', 'admin')
    .expect(200)
    .expect(({ body }) => assert.equal(body.status, 'verified'));
  await request(app)
    .patch(`/api/admin/providers/${validProviderId}/approve`)
    .set('x-test-role', 'admin')
    .send({})
    .expect(200);
  await request(app)
    .patch(`/api/admin/providers/${validProviderId}/reject`)
    .set('x-test-role', 'admin')
    .send({})
    .expect(200);
  assert.deepEqual(decisions, ['approve', 'reject']);
});
