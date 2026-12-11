import mongoose from 'mongoose';
import { ProviderProfile } from '../models/ProviderProfile.js';
import { Service } from '../models/Service.js';
import { ServiceCategory } from '../models/ServiceCategory.js';
import { User } from '../models/User.js';
import { AppError } from '../utils/errors.js';

const SERVICE_FIELDS = new Set([
  'title',
  'description',
  'categoryId',
  'pricePKR',
  'pricingType',
  'durationMinutes',
  'imageUrl',
]);

const defaultStore = {
  findVerifiedProviderProfile: (providerId) =>
    ProviderProfile.findOne({ userId: providerId, verificationStatus: 'verified' }).select('_id'),
  listProviderServices: (providerId) =>
    Service.find({ providerId }).sort({ updatedAt: -1 }),
  findActiveCategory: (categoryId) =>
    ServiceCategory.findOne({ _id: categoryId, isActive: true }).select('_id name'),
  createService: (data) => Service.create(data),
  findOwnedService: (serviceId, providerId) =>
    Service.findOne({ _id: serviceId, providerId }),
  updateOwnedService: (serviceId, providerId, data) =>
    Service.findOneAndUpdate(
      { _id: serviceId, providerId },
      { $set: data },
      { new: true, runValidators: true }
    ),
  setOwnedServiceStatus: (serviceId, providerId, isActive) =>
    Service.findOneAndUpdate(
      { _id: serviceId, providerId },
      { $set: { isActive } },
      { new: true, runValidators: true }
    ),
  listPublicServices: async (categoryId) => {
    const categories = await ServiceCategory.find({
      isActive: true,
      ...(categoryId ? { _id: categoryId } : {}),
    })
      .select('_id name isActive')
      .lean();
    if (categories.length === 0) return [];

    const profiles = await ProviderProfile.find({ verificationStatus: 'verified' })
      .select('userId verificationStatus')
      .lean();
    if (profiles.length === 0) return [];

    const providers = await User.find({
      _id: { $in: profiles.map((profile) => profile.userId) },
      role: 'provider',
      isActive: true,
    })
      .select('fullName city avatarUrl role isActive')
      .lean();
    if (providers.length === 0) return [];

    const services = await Service.find({
      isActive: true,
      isSyntheticDemo: { $ne: true },
      categoryId: { $in: categories.map((category) => category._id) },
      providerId: { $in: providers.map((provider) => provider._id) },
    })
      .sort({ createdAt: -1 })
      .lean();

    return serializePublicCatalog(services, categories, providers, profiles);
  },
};

function serializeProviderService(service) {
  return {
    serviceId: String(service._id),
    title: service.title,
    description: service.description,
    categoryId: String(service.categoryId?._id || service.categoryId),
    categoryName: service.categoryId?.name || '',
    pricePKR: service.pricePKR,
    pricingType: service.pricingType || 'fixed',
    durationMinutes: service.durationMinutes || 60,
    imageUrl: service.imageUrl || '',
    city: service.city,
    isActive: service.isActive,
    createdAt: service.createdAt,
    updatedAt: service.updatedAt,
  };
}

export function serializePublicCatalog(services, categories, providers, profiles) {
  const categoryById = new Map(
    categories.filter((category) => category.isActive).map((category) => [String(category._id), category])
  );
  const verifiedProviderIds = new Set(
    profiles
      .filter((profile) => profile.verificationStatus === 'verified')
      .map((profile) => String(profile.userId))
  );
  const providerById = new Map(
    providers
      .filter(
        (provider) =>
          provider.role === 'provider' &&
          provider.isActive &&
          verifiedProviderIds.has(String(provider._id))
      )
      .map((provider) => [String(provider._id), provider])
  );

  return services
    .filter((service) => service.isActive && service.isSyntheticDemo !== true)
    .flatMap((service) => {
      const category = categoryById.get(String(service.categoryId));
      const provider = providerById.get(String(service.providerId));
      if (!category || !provider) return [];
      return [{
        serviceId: String(service._id),
        providerId: String(provider._id),
        title: service.title,
        description: service.description,
        categoryId: String(category._id),
        categoryName: category.name,
        pricePKR: service.pricePKR,
        pricingType: service.pricingType || 'fixed',
        durationMinutes: service.durationMinutes || 60,
        imageUrl: service.imageUrl || '',
        city: service.city,
        createdAt: service.createdAt,
        category: {
          categoryId: String(category._id),
          name: category.name,
        },
        provider: {
          fullName: provider.fullName,
          city: provider.city || service.city,
          avatarUrl: provider.avatarUrl || '',
        },
      }];
    });
}

function validateServiceId(serviceId) {
  if (!mongoose.isObjectIdOrHexString(serviceId)) {
    throw new AppError('Invalid service identifier', 400, 'INVALID_ID');
  }
}

function validateImageUrl(value) {
  if (typeof value !== 'string' || value.length > 2048) {
    throw new AppError('Service image URL must be a valid URL', 400, 'VALIDATION_ERROR');
  }
  const imageUrl = value.trim();
  if (!imageUrl) return '';
  let parsed;
  try {
    parsed = new URL(imageUrl);
  } catch {
    throw new AppError('Service image URL must be a valid URL', 400, 'VALIDATION_ERROR');
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new AppError('Service image URL must use HTTP or HTTPS', 400, 'VALIDATION_ERROR');
  }
  return imageUrl;
}

function validateServiceBody(body, { creating = false } = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError('Service details are required', 400, 'VALIDATION_ERROR');
  }
  if (Object.keys(body).some((field) => !SERVICE_FIELDS.has(field))) {
    throw new AppError('Service request contains unsupported fields', 400, 'VALIDATION_ERROR');
  }
  if (creating && ['title', 'description', 'categoryId', 'pricePKR'].some((field) => !Object.hasOwn(body, field))) {
    throw new AppError('Title, description, category and price are required', 400, 'VALIDATION_ERROR');
  }
  if (!creating && Object.keys(body).length === 0) {
    throw new AppError('At least one service field is required', 400, 'VALIDATION_ERROR');
  }

  const data = {};
  if (Object.hasOwn(body, 'title')) {
    if (typeof body.title !== 'string' || !body.title.trim() || body.title.trim().length > 140) {
      throw new AppError('Service title must be between 1 and 140 characters', 400, 'VALIDATION_ERROR');
    }
    data.title = body.title.trim();
  }
  if (Object.hasOwn(body, 'description')) {
    if (typeof body.description !== 'string' || !body.description.trim() || body.description.trim().length > 2000) {
      throw new AppError('Service description must be between 1 and 2000 characters', 400, 'VALIDATION_ERROR');
    }
    data.description = body.description.trim();
  }
  if (Object.hasOwn(body, 'categoryId')) {
    if (!mongoose.isObjectIdOrHexString(body.categoryId)) {
      throw new AppError('Invalid service category', 400, 'INVALID_ID');
    }
    data.categoryId = body.categoryId;
  }
  if (Object.hasOwn(body, 'pricePKR')) {
    const priceText = typeof body.pricePKR === 'number' ? body.pricePKR.toString().toLowerCase() : '';
    const [coefficient = '', exponentText = '0'] = priceText.split('e');
    const decimalPlaces = (coefficient.split('.')[1]?.length || 0) - Number(exponentText);
    if (
      typeof body.pricePKR !== 'number' ||
      !Number.isFinite(body.pricePKR) ||
      body.pricePKR < 1 ||
      decimalPlaces > 2
    ) {
      throw new AppError(
        'Service price must be a positive PKR amount with at most two decimal places',
        400,
        'VALIDATION_ERROR'
      );
    }
    data.pricePKR = body.pricePKR;
  }
  if (Object.hasOwn(body, 'pricingType')) {
    if (!['fixed', 'hourly'].includes(body.pricingType)) {
      throw new AppError('Pricing type must be fixed or hourly', 400, 'VALIDATION_ERROR');
    }
    data.pricingType = body.pricingType;
  } else if (creating) {
    data.pricingType = 'fixed';
  }
  if (Object.hasOwn(body, 'durationMinutes')) {
    if (
      !Number.isInteger(body.durationMinutes) ||
      body.durationMinutes < 15 ||
      body.durationMinutes > 480 ||
      body.durationMinutes % 15 !== 0
    ) {
      throw new AppError(
        'Service duration must be a multiple of 15 minutes between 15 and 480',
        400,
        'VALIDATION_ERROR'
      );
    }
    data.durationMinutes = body.durationMinutes;
  } else if (creating) {
    data.durationMinutes = 60;
  }
  if (Object.hasOwn(body, 'imageUrl')) {
    data.imageUrl = validateImageUrl(body.imageUrl);
  } else if (creating) {
    data.imageUrl = '';
  }
  return data;
}

function makeSlug(title) {
  const base = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'service';
  return `${base}-${new mongoose.Types.ObjectId().toString()}`;
}

export function createServiceController(store = defaultStore) {
  async function requireVerifiedProvider(providerId) {
    const profile = await store.findVerifiedProviderProfile(providerId);
    if (!profile) {
      throw new AppError('Provider verification is required to manage services', 403, 'PROVIDER_NOT_VERIFIED');
    }
  }

  return {
    async listPublic(req, res, next) {
      try {
        let categoryId;
        if (req.query.categoryId !== undefined) {
          if (!mongoose.isObjectIdOrHexString(req.query.categoryId)) {
            throw new AppError('Invalid category identifier', 400, 'INVALID_ID');
          }
          categoryId = req.query.categoryId;
        }
        const services = await store.listPublicServices(categoryId);
        return res.status(200).json({ services });
      } catch (error) {
        return next(error);
      }
    },

    async getPublic(req, res, next) {
      try {
        validateServiceId(req.params.serviceId);
        const services = await store.listPublicServices();
        const service = services.find((item) => item.serviceId === req.params.serviceId);
        if (!service) {
          throw new AppError('Service not found', 404, 'SERVICE_NOT_FOUND');
        }
        return res.status(200).json({ service });
      } catch (error) {
        return next(error);
      }
    },

    async listMine(req, res, next) {
      try {
        await requireVerifiedProvider(req.user._id);
        const services = await store.listProviderServices(req.user._id);
        return res.status(200).json({ services: services.map(serializeProviderService) });
      } catch (error) {
        return next(error);
      }
    },

    async create(req, res, next) {
      try {
        await requireVerifiedProvider(req.user._id);
        const data = validateServiceBody(req.body, { creating: true });
        const category = await store.findActiveCategory(data.categoryId);
        if (!category) {
          throw new AppError('An active service category is required', 400, 'CATEGORY_NOT_ACTIVE');
        }
        const city = typeof req.user.city === 'string' ? req.user.city.trim() : '';
        if (!city) {
          throw new AppError('Provider city is required to list a service', 400, 'VALIDATION_ERROR');
        }
        const service = await store.createService({
          ...data,
          slug: makeSlug(data.title),
          providerId: req.user._id,
          city,
          isActive: true,
        });
        return res.status(201).json({ service: serializeProviderService(service) });
      } catch (error) {
        return next(error);
      }
    },

    async update(req, res, next) {
      try {
        await requireVerifiedProvider(req.user._id);
        validateServiceId(req.params.serviceId);
        const data = validateServiceBody(req.body);
        const ownedService = await store.findOwnedService(req.params.serviceId, req.user._id);
        if (!ownedService) {
          throw new AppError('Service not found', 404, 'SERVICE_NOT_FOUND');
        }
        if (
          data.categoryId &&
          !(await store.findActiveCategory(data.categoryId))
        ) {
          throw new AppError('An active service category is required', 400, 'CATEGORY_NOT_ACTIVE');
        }
        const service = await store.updateOwnedService(
          req.params.serviceId,
          req.user._id,
          data
        );
        if (!service) {
          throw new AppError('Service not found', 404, 'SERVICE_NOT_FOUND');
        }
        return res.status(200).json({ service: serializeProviderService(service) });
      } catch (error) {
        return next(error);
      }
    },

    async updateStatus(req, res, next) {
      try {
        await requireVerifiedProvider(req.user._id);
        validateServiceId(req.params.serviceId);
        if (
          !req.body ||
          typeof req.body !== 'object' ||
          Array.isArray(req.body) ||
          Object.keys(req.body).length !== 1 ||
          typeof req.body.isActive !== 'boolean'
        ) {
          throw new AppError('Service status must be an isActive boolean', 400, 'VALIDATION_ERROR');
        }
        const service = await store.setOwnedServiceStatus(
          req.params.serviceId,
          req.user._id,
          req.body.isActive
        );
        if (!service) {
          throw new AppError('Service not found', 404, 'SERVICE_NOT_FOUND');
        }
        return res.status(200).json({ service: serializeProviderService(service) });
      } catch (error) {
        return next(error);
      }
    },
  };
}

export const serviceController = createServiceController();
