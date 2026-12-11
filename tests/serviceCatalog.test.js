import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import request from 'supertest';
import { createServiceCategoryController } from '../src/controllers/serviceCategoryController.js';
import {
  createServiceController,
  serializePublicCatalog,
} from '../src/controllers/serviceController.js';
import { requireAdmin, requireProvider } from '../src/middleware/auth.js';
import {
  createAdminCategoryRouter,
  createProviderServiceRouter,
} from '../src/routes/serviceRoutes.js';

const providerId = '507f1f77bcf86cd799439011';
const categoryId = '507f1f77bcf86cd799439012';
const serviceId = '507f1f77bcf86cd799439013';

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

function invoke(controllerMethod, req) {
  const res = createResponse();
  let nextError;
  return Promise.resolve(controllerMethod(req, res, (error) => {
    nextError = error;
  })).then(() => ({ res, nextError }));
}

test('only admins can manage service categories', async () => {
  const router = createAdminCategoryRouter({
    authMiddleware(req, _res, next) {
      req.user = { role: req.get('x-test-role') };
      return next();
    },
    controller: {
      listAdmin(_req, res) {
        return res.status(200).json({ categories: [] });
      },
      create(_req, res) {
        return res.status(201).json({ category: null });
      },
      update(_req, res) {
        return res.status(200).json({ category: null });
      },
    },
    csrfMiddleware(_req, _res, next) {
      return next();
    },
  });
  const app = express();
  app.use('/categories', router);
  app.use((error, _req, res, _next) => {
    res.status(error.statusCode || 500).json({ error: error.message });
  });

  await request(app).get('/categories').set('x-test-role', 'customer').expect(403);
  await request(app).post('/categories').set('x-test-role', 'provider').send({}).expect(403);
  await request(app).get('/categories').set('x-test-role', 'admin').expect(200);
});

test('category creation rejects duplicate names without writing', async () => {
  let created = false;
  const controller = createServiceCategoryController({
    findByNormalizedName: async (name) => name === 'plumbing' ? { _id: categoryId } : null,
    create: async () => {
      created = true;
      return {};
    },
  });

  const { nextError } = await invoke(controller.create, {
    body: { name: '  Plumbing  ' },
  });

  assert.equal(nextError?.statusCode, 409);
  assert.equal(nextError?.code, 'CATEGORY_NAME_EXISTS');
  assert.equal(created, false);
});

test('unverified providers cannot create services', async () => {
  let created = false;
  const controller = createServiceController({
    findVerifiedProviderProfile: async () => null,
    createService: async () => {
      created = true;
    },
  });

  const { nextError } = await invoke(controller.create, {
    user: { _id: providerId, city: 'Lahore' },
    body: {
      title: 'Pipe repair',
      description: 'Repair of household water pipes.',
      categoryId,
      pricePKR: 1500,
    },
  });

  assert.equal(nextError?.statusCode, 403);
  assert.equal(nextError?.code, 'PROVIDER_NOT_VERIFIED');
  assert.equal(created, false);
});

test('verified providers can create services with their own account and city', async () => {
  let saved;
  const controller = createServiceController({
    findVerifiedProviderProfile: async () => ({ _id: 'profile-id' }),
    findActiveCategory: async () => ({ _id: categoryId, name: 'Plumbing' }),
    createService: async (data) => {
      saved = data;
      return { _id: serviceId, ...data, categoryId: { _id: categoryId, name: 'Plumbing' } };
    },
  });

  const { res, nextError } = await invoke(controller.create, {
    user: { _id: providerId, city: 'Lahore' },
    body: {
      title: 'Pipe repair',
      description: 'Repair of household water pipes.',
      categoryId,
      pricePKR: 1500,
      pricingType: 'hourly',
    },
  });

  assert.equal(nextError, undefined);
  assert.equal(res.statusCode, 201);
  assert.equal(saved.providerId, providerId);
  assert.equal(saved.city, 'Lahore');
  assert.match(saved.slug, /^pipe-repair-/);
  assert.equal(res.body.service.pricingType, 'hourly');
});

test('providers cannot edit another provider service', async () => {
  let updated = false;
  const controller = createServiceController({
    findVerifiedProviderProfile: async () => ({ _id: 'profile-id' }),
    findOwnedService: async () => null,
    updateOwnedService: async () => {
      updated = true;
    },
  });

  const { nextError } = await invoke(controller.update, {
    user: { _id: providerId },
    params: { serviceId },
    body: { title: 'Changed title' },
  });

  assert.equal(nextError?.statusCode, 404);
  assert.equal(nextError?.code, 'SERVICE_NOT_FOUND');
  assert.equal(updated, false);
});

test('service validation rejects invalid prices and inactive categories', async () => {
  let categoryLookup = false;
  const controller = createServiceController({
    findVerifiedProviderProfile: async () => ({ _id: 'profile-id' }),
    findActiveCategory: async () => {
      categoryLookup = true;
      return null;
    },
    createService: async () => {
      throw new Error('Must not create service for an inactive category');
    },
  });

  const invalidPrice = await invoke(controller.create, {
    user: { _id: providerId, city: 'Lahore' },
    body: {
      title: 'Pipe repair',
      description: 'Repair of household water pipes.',
      categoryId,
      pricePKR: 0,
    },
  });
  assert.equal(invalidPrice.nextError?.statusCode, 400);
  assert.equal(categoryLookup, false);

  const inactiveCategory = await invoke(controller.create, {
    user: { _id: providerId, city: 'Lahore' },
    body: {
      title: 'Pipe repair',
      description: 'Repair of household water pipes.',
      categoryId,
      pricePKR: 1500,
    },
  });
  assert.equal(inactiveCategory.nextError?.statusCode, 400);
  assert.equal(inactiveCategory.nextError?.code, 'CATEGORY_NOT_ACTIVE');
});

test('service prices accept at most two decimal places', async () => {
  const savedPrices = [];
  const controller = createServiceController({
    findVerifiedProviderProfile: async () => ({ _id: 'profile-id' }),
    findActiveCategory: async () => ({ _id: categoryId, name: 'Plumbing' }),
    createService: async (data) => {
      savedPrices.push(data.pricePKR);
      return { _id: serviceId, ...data, categoryId: { _id: categoryId, name: 'Plumbing' } };
    },
  });
  const baseBody = {
    title: 'Pipe repair',
    description: 'Repair of household water pipes.',
    categoryId,
  };

  for (const pricePKR of [1500, 1500.5, 1500.25]) {
    const { error } = await invoke(controller.create, {
      user: { _id: providerId, city: 'Lahore' },
      body: { ...baseBody, pricePKR },
    });
    assert.equal(error, undefined);
  }

  const invalid = await invoke(controller.create, {
    user: { _id: providerId, city: 'Lahore' },
    body: { ...baseBody, pricePKR: 1500.123 },
  });

  assert.equal(invalid.nextError?.statusCode, 400);
  assert.equal(invalid.nextError?.code, 'VALIDATION_ERROR');
  assert.deepEqual(savedPrices, [1500, 1500.5, 1500.25]);
});

test('customers cannot access provider service management endpoints', async () => {
  const router = createProviderServiceRouter({
    authMiddleware(req, _res, next) {
      req.user = { _id: providerId, role: req.get('x-test-role') };
      return next();
    },
    controller: {
      listMine(_req, res) {
        return res.status(200).json({ services: [] });
      },
      create(_req, res) {
        return res.status(201).json({ service: null });
      },
      update(_req, res) {
        return res.status(200).json({ service: null });
      },
      updateStatus(_req, res) {
        return res.status(200).json({ service: null });
      },
    },
    csrfMiddleware(_req, _res, next) {
      return next();
    },
  });
  const app = express();
  app.use('/provider/services', router);
  app.use((error, _req, res, _next) => {
    res.status(error.statusCode || 500).json({ error: error.message });
  });

  await request(app).get('/provider/services').set('x-test-role', 'customer').expect(403);
  await request(app).post('/provider/services').set('x-test-role', 'customer').send({}).expect(403);
  await request(app).get('/provider/services').set('x-test-role', 'provider').expect(200);
});

test('public catalog excludes inactive services and services from unverified providers', () => {
  const categories = [{ _id: categoryId, name: 'Plumbing', isActive: true }];
  const profiles = [
    { userId: providerId, verificationStatus: 'verified' },
    { userId: '507f1f77bcf86cd799439014', verificationStatus: 'pending' },
  ];
  const providers = [
    { _id: providerId, fullName: 'Verified Provider', city: 'Lahore', role: 'provider', isActive: true },
    { _id: '507f1f77bcf86cd799439014', fullName: 'Pending Provider', city: 'Lahore', role: 'provider', isActive: true },
  ];
  const services = [
    { _id: serviceId, categoryId, providerId, title: 'Visible', description: 'Active listing', pricePKR: 1000, isActive: true },
    { _id: '507f1f77bcf86cd799439015', categoryId, providerId, title: 'Inactive', description: 'Inactive listing', pricePKR: 1000, isActive: false },
    { _id: '507f1f77bcf86cd799439016', categoryId, providerId: '507f1f77bcf86cd799439014', title: 'Unverified', description: 'Pending provider listing', pricePKR: 1000, isActive: true },
  ];

  const visible = serializePublicCatalog(services, categories, providers, profiles);

  assert.deepEqual(visible.map((service) => service.title), ['Visible']);
  assert.equal(visible[0].providerId, providerId);
  assert.deepEqual(Object.keys(visible[0].provider).sort(), ['avatarUrl', 'city', 'fullName']);
});
