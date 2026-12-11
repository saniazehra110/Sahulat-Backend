import mongoose from 'mongoose';
import { ServiceCategory } from '../models/ServiceCategory.js';
import { AppError } from '../utils/errors.js';

const defaultStore = {
  listActive: () => ServiceCategory.find({ isActive: true }).sort({ name: 1 }),
  listAll: () => ServiceCategory.find().sort({ name: 1 }),
  findById: (categoryId) => ServiceCategory.findById(categoryId),
  findByNormalizedName: (normalizedName, exceptId) =>
    ServiceCategory.findOne({
      normalizedName,
      ...(exceptId ? { _id: { $ne: exceptId } } : {}),
    }),
  create: (data) => ServiceCategory.create(data),
  update: (categoryId, data) =>
    ServiceCategory.findByIdAndUpdate(
      categoryId,
      { $set: data },
      { new: true, runValidators: true }
    ),
};

function normalizeName(name) {
  return name.trim().toLocaleLowerCase('en');
}

function validateImageUrl(value) {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.length > 2048) {
    throw new AppError('Category image URL must be a valid URL', 400, 'VALIDATION_ERROR');
  }
  const imageUrl = value.trim();
  if (!imageUrl) return '';
  let parsed;
  try {
    parsed = new URL(imageUrl);
  } catch {
    throw new AppError('Category image URL must be a valid URL', 400, 'VALIDATION_ERROR');
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new AppError('Category image URL must use HTTP or HTTPS', 400, 'VALIDATION_ERROR');
  }
  return imageUrl;
}

function validateBody(body, { creating = false } = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError('Category details are required', 400, 'VALIDATION_ERROR');
  }

  const allowedFields = creating
    ? new Set(['name', 'description', 'imageUrl'])
    : new Set(['name', 'description', 'imageUrl', 'isActive']);
  if (Object.keys(body).some((field) => !allowedFields.has(field))) {
    throw new AppError('Category request contains unsupported fields', 400, 'VALIDATION_ERROR');
  }
  if (!creating && Object.keys(body).length === 0) {
    throw new AppError('At least one category field is required', 400, 'VALIDATION_ERROR');
  }

  const data = {};
  if (Object.hasOwn(body, 'name') || creating) {
    if (typeof body.name !== 'string') {
      throw new AppError('Category name is required', 400, 'VALIDATION_ERROR');
    }
    const name = body.name.trim();
    if (!name || name.length > 80) {
      throw new AppError('Category name must be between 1 and 80 characters', 400, 'VALIDATION_ERROR');
    }
    data.name = name;
    data.normalizedName = normalizeName(name);
  }
  if (Object.hasOwn(body, 'description')) {
    if (typeof body.description !== 'string' || body.description.trim().length > 500) {
      throw new AppError('Category description must be 500 characters or fewer', 400, 'VALIDATION_ERROR');
    }
    data.description = body.description.trim();
  } else if (creating) {
    data.description = '';
  }
  if (Object.hasOwn(body, 'imageUrl')) {
    data.imageUrl = validateImageUrl(body.imageUrl);
  } else if (creating) {
    data.imageUrl = '';
  }
  if (Object.hasOwn(body, 'isActive')) {
    if (typeof body.isActive !== 'boolean') {
      throw new AppError('Category active status must be a boolean', 400, 'VALIDATION_ERROR');
    }
    data.isActive = body.isActive;
  }
  return data;
}

function serializeCategory(category) {
  return {
    categoryId: String(category._id),
    name: category.name,
    description: category.description || '',
    imageUrl: category.imageUrl || '',
    isActive: category.isActive,
    createdAt: category.createdAt,
    updatedAt: category.updatedAt,
  };
}

function duplicateNameError(error) {
  if (error?.code === 11000) {
    return new AppError('A category with this name already exists', 409, 'CATEGORY_NAME_EXISTS');
  }
  return error;
}

export function createServiceCategoryController(store = defaultStore) {
  return {
    async listPublic(_req, res, next) {
      try {
        const categories = await store.listActive();
        return res.status(200).json({ categories: categories.map(serializeCategory) });
      } catch (error) {
        return next(error);
      }
    },

    async listAdmin(_req, res, next) {
      try {
        const categories = await store.listAll();
        return res.status(200).json({ categories: categories.map(serializeCategory) });
      } catch (error) {
        return next(error);
      }
    },

    async create(req, res, next) {
      try {
        const data = validateBody(req.body, { creating: true });
        if (await store.findByNormalizedName(data.normalizedName)) {
          throw new AppError('A category with this name already exists', 409, 'CATEGORY_NAME_EXISTS');
        }
        const category = await store.create(data);
        return res.status(201).json({ category: serializeCategory(category) });
      } catch (error) {
        return next(duplicateNameError(error));
      }
    },

    async update(req, res, next) {
      try {
        if (!mongoose.isObjectIdOrHexString(req.params.categoryId)) {
          throw new AppError('Invalid category identifier', 400, 'INVALID_ID');
        }
        const data = validateBody(req.body);
        if (
          data.normalizedName &&
          await store.findByNormalizedName(data.normalizedName, req.params.categoryId)
        ) {
          throw new AppError('A category with this name already exists', 409, 'CATEGORY_NAME_EXISTS');
        }
        const category = await store.update(req.params.categoryId, data);
        if (!category) {
          throw new AppError('Service category not found', 404, 'CATEGORY_NOT_FOUND');
        }
        return res.status(200).json({ category: serializeCategory(category) });
      } catch (error) {
        return next(duplicateNameError(error));
      }
    },
  };
}

export const serviceCategoryController = createServiceCategoryController();
