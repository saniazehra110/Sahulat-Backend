import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import request from 'supertest';
import {
  createProviderDocumentController,
  validateDocumentSignature,
} from '../src/controllers/providerDocumentController.js';
import { requireProvider } from '../src/middleware/auth.js';
import { createProviderDocumentRouter } from '../src/routes/providerDocumentRoutes.js';
import { AppError } from '../src/utils/errors.js';

test('CNIC signature validation accepts JPEG, PNG and PDF signatures', () => {
  validateDocumentSignature({
    mimetype: 'image/jpeg',
    size: 100,
    buffer: Buffer.from([0xff, 0xd8, 0xff, 0xaa]),
  });
  validateDocumentSignature({
    mimetype: 'image/png',
    size: 100,
    buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  });
  validateDocumentSignature({
    mimetype: 'application/pdf',
    size: 100,
    buffer: Buffer.from('%PDF-1.7'),
  });
});

test('CNIC signature and size validation reject invalid documents', () => {
  assert.throws(
    () =>
      validateDocumentSignature({
        mimetype: 'text/plain',
        size: 100,
        buffer: Buffer.from('plain text'),
      }),
    (error) => error instanceof AppError && error.statusCode === 400
  );
  assert.throws(
    () =>
      validateDocumentSignature({
        mimetype: 'image/png',
        size: 5 * 1024 * 1024 + 1,
        buffer: Buffer.alloc(8),
      }),
    (error) => error instanceof AppError && error.code === 'DOCUMENT_TOO_LARGE'
  );
  assert.throws(
    () =>
      validateDocumentSignature({
        mimetype: 'application/pdf',
        size: 100,
        buffer: Buffer.from('not a pdf'),
      }),
    (error) => error instanceof AppError && error.code === 'INVALID_DOCUMENT_SIGNATURE'
  );
});

test('provider role middleware denies customers and admins', () => {
  for (const role of ['customer', 'admin']) {
    let nextError;
    requireProvider({ user: { role } }, {}, (error) => {
      nextError = error;
    });
    assert.equal(nextError?.statusCode, 403);
  }
});

test('provider document routes deny customer and admin upload roles', async () => {
  const controller = {
    listMine(_req, res) {
      return res.status(200).json({ documents: [] });
    },
    upload(_req, res) {
      return res.status(201).json({ documents: [] });
    },
  };
  const router = createProviderDocumentRouter({
    controller,
    authMiddleware(req, _res, next) {
      req.user = { _id: '507f1f77bcf86cd799439011', role: req.get('x-test-role') };
      next();
    },
    csrfMiddleware(_req, _res, next) {
      next();
    },
  });
  const app = express();
  app.use('/api/provider', router);
  app.use((error, _req, res, _next) => {
    res.status(error.statusCode || 500).json({ error: error.message });
  });

  await request(app)
    .get('/api/provider/documents')
    .set('x-test-role', 'customer')
    .expect(403);
  await request(app)
    .post('/api/provider/documents')
    .set('x-test-role', 'admin')
    .expect(403);
  await request(app)
    .get('/api/provider/documents')
    .set('x-test-role', 'provider')
    .expect(200);
});

test('provider document history and public summary never expose private identifiers', async () => {
  const controller = createProviderDocumentController({
    listForProvider: async () => [
      {
        _id: '507f1f77bcf86cd799439012',
        documentType: 'cnic_front',
        status: 'pending',
        originalName: 'front.png',
        mimeType: 'image/png',
        size: 100,
        submittedAt: new Date(),
        reviewedAt: null,
        reviewedBy: null,
        cloudinaryPublicId: 'private-secret-public-id',
        cloudinaryFormat: 'png',
      },
    ],
    countVerified: async () => 0,
  });

  let nextError;
  const res = {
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
  await controller.listMine(
    { user: { _id: '507f1f77bcf86cd799439011' } },
    res,
    (error) => {
      nextError = error;
    }
  );
  assert.equal(nextError, undefined);
  const serialized = JSON.stringify(res.body);
  assert.equal(serialized.includes('private-secret-public-id'), false);
  assert.equal(serialized.includes('cloudinaryPublicId'), false);

  await controller.verifiedSummary({}, res, (error) => {
    nextError = error;
  });
  assert.equal(res.body.verifiedProviderCount, 0);
});

test('rejecting current CNIC evidence returns verified providers to pending review', async () => {
  let reopenedProviderId;
  const controller = createProviderDocumentController({
    runTx: (work) => work({}),
    isProviderVerified: async () => true,
    reviewDocument: async () => ({
      _id: '507f1f77bcf86cd799439012',
      documentType: 'cnic_front',
      status: 'rejected',
    }),
    latestAcceptedTypes: async () => ['cnic_back'],
    reopenVerifiedProvider: async (providerId) => {
      reopenedProviderId = String(providerId);
    },
  });
  const res = {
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

  await controller.review(
    {
      params: {
        providerId: '507f1f77bcf86cd799439011',
        documentId: '507f1f77bcf86cd799439012',
      },
      body: { status: 'rejected' },
      user: { _id: '507f1f77bcf86cd799439013' },
    },
    res,
    (error) => {
      throw error;
    }
  );

  assert.equal(res.statusCode, 200);
  assert.equal(reopenedProviderId, '507f1f77bcf86cd799439011');
});

test('rejecting stale CNIC evidence does not reopen a provider with current accepted documents', async () => {
  let reopened = false;
  const controller = createProviderDocumentController({
    runTx: (work) => work({}),
    isProviderVerified: async () => true,
    reviewDocument: async () => ({
      _id: '507f1f77bcf86cd799439012',
      documentType: 'cnic_front',
      status: 'rejected',
    }),
    latestAcceptedTypes: async () => ['cnic_front', 'cnic_back'],
    reopenVerifiedProvider: async () => {
      reopened = true;
    },
  });
  const res = {
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };

  await controller.review(
    {
      params: {
        providerId: '507f1f77bcf86cd799439011',
        documentId: '507f1f77bcf86cd799439012',
      },
      body: { status: 'rejected' },
      user: { _id: '507f1f77bcf86cd799439013' },
    },
    res,
    (error) => {
      throw error;
    }
  );

  assert.equal(res.statusCode, 200);
  assert.equal(reopened, false);
});
