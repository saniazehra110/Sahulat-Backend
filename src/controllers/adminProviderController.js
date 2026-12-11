import mongoose from 'mongoose';
import { ProviderDocument } from '../models/ProviderDocument.js';
import { ProviderProfile } from '../models/ProviderProfile.js';
import { User } from '../models/User.js';
import { AppError } from '../utils/errors.js';

const USER_FIELDS = 'fullName email phone city avatarUrl';
const PROVIDER_VERIFICATION_STATUSES = new Set(['pending', 'verified', 'rejected']);

const defaultStore = {
  listPendingApplications: () =>
    ProviderProfile.find({ verificationStatus: 'pending' })
      .sort({ createdAt: 1 })
      .populate('userId', USER_FIELDS),
  listApplicationsByStatus: async (
    verificationStatus,
    { search = '', skip = 0, limit = 0 } = {}
  ) => {
    let userIds;
    if (search) {
      const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const users = await User.find({
        role: 'provider',
        $or: [
          { fullName: { $regex: escaped, $options: 'i' } },
          { email: { $regex: escaped, $options: 'i' } },
          { phone: { $regex: escaped, $options: 'i' } },
          { city: { $regex: escaped, $options: 'i' } },
        ],
      })
        .select('_id')
        .lean();
      userIds = users.map((user) => user._id);
      if (userIds.length === 0) return [];
    }

    return ProviderProfile.find({
      verificationStatus,
      ...(userIds ? { userId: { $in: userIds } } : {}),
    })
      .sort({ updatedAt: -1 })
      .skip(skip)
      .limit(limit)
      .populate('userId', 'fullName email phone city');
  },
  countApplicationsByStatus: async (verificationStatus, search = '') => {
    let userIds;
    if (search) {
      const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const users = await User.find({
        role: 'provider',
        $or: [
          { fullName: { $regex: escaped, $options: 'i' } },
          { email: { $regex: escaped, $options: 'i' } },
          { phone: { $regex: escaped, $options: 'i' } },
          { city: { $regex: escaped, $options: 'i' } },
        ],
      })
        .select('_id')
        .lean();
      userIds = users.map((user) => user._id);
      if (userIds.length === 0) return 0;
    }
    return ProviderProfile.countDocuments({
      verificationStatus,
      ...(userIds ? { userId: { $in: userIds } } : {}),
    });
  },
  findApplicationByUserId: (userId) =>
    ProviderProfile.findOne({ userId }).populate('userId', USER_FIELDS),
  transitionPendingApplication: (userId, verificationStatus) =>
    ProviderProfile.findOneAndUpdate(
      { userId, verificationStatus: 'pending' },
      { $set: { verificationStatus } },
      { new: true, runValidators: true }
    ).populate('userId', USER_FIELDS),
  latestAcceptedDocumentTypes: async (providerId) =>
    ProviderDocument.aggregate([
      {
        $match: {
          providerId: new mongoose.Types.ObjectId(String(providerId)),
          documentType: { $in: ['cnic_front', 'cnic_back'] },
        },
      },
      { $sort: { submittedAt: -1, createdAt: -1 } },
      { $group: { _id: '$documentType', status: { $first: '$status' } } },
      { $match: { status: 'accepted' } },
      { $project: { _id: 1 } },
    ]).then((items) => items.map((item) => item._id)),
};

function serializeApplication(profile) {
  if (!profile?.userId) {
    return null;
  }

  const user = profile.userId;
  return {
    providerId: String(user._id),
    fullName: user.fullName,
    email: user.email,
    phone: user.phone || '',
    city: user.city || '',
    avatarUrl: user.avatarUrl || '',
    serviceCities: Array.isArray(profile.serviceCities) ? profile.serviceCities : [],
    verificationStatus: profile.verificationStatus,
    submittedAt: profile.createdAt,
  };
}

function validateProviderId(providerId) {
  if (!mongoose.isObjectIdOrHexString(providerId)) {
    throw new AppError('Invalid provider identifier', 400, 'INVALID_ID');
  }
}

function validateDecisionBody(body) {
  if (
    body === undefined ||
    (body && typeof body === 'object' && !Array.isArray(body) && Object.keys(body).length === 0)
  ) {
    return;
  }
  throw new AppError('Decision requests must not include fields', 400, 'VALIDATION_ERROR');
}

export function createAdminProviderController(store = defaultStore) {
  async function decide(req, res, next, verificationStatus) {
    try {
      validateProviderId(req.params.providerId);
      validateDecisionBody(req.body);

      if (
        verificationStatus === 'verified' &&
        typeof store.latestAcceptedDocumentTypes === 'function'
      ) {
        const acceptedTypes = await store.latestAcceptedDocumentTypes(req.params.providerId);
        if (
          !['cnic_front', 'cnic_back'].every((documentType) =>
            acceptedTypes.includes(documentType)
          )
        ) {
          throw new AppError(
            'Both CNIC documents must be accepted before provider approval',
            409,
            'CNIC_DOCUMENTS_NOT_ACCEPTED'
          );
        }
      }

      const profile = await store.transitionPendingApplication(
        req.params.providerId,
        verificationStatus
      );
      if (profile) {
        return res.status(200).json({ application: serializeApplication(profile) });
      }

      const existing = await store.findApplicationByUserId(req.params.providerId);
      if (!existing) {
        throw new AppError('Provider application not found', 404, 'PROVIDER_NOT_FOUND');
      }
      throw new AppError(
        'Only pending provider applications can be reviewed',
        409,
        'PROVIDER_APPLICATION_ALREADY_REVIEWED'
      );
    } catch (error) {
      return next(error);
    }
  }

  return {
    async listPending(_req, res, next) {
      try {
        const profiles = await store.listPendingApplications();
        const applications = profiles.map(serializeApplication).filter(Boolean);
        return res.status(200).json({ applications });
      } catch (error) {
        return next(error);
      }
    },

    async listByStatus(req, res, next) {
      try {
        const verificationStatus = req.query.status === undefined ? 'pending' : req.query.status;
        if (
          typeof verificationStatus !== 'string' ||
          !PROVIDER_VERIFICATION_STATUSES.has(verificationStatus)
        ) {
          throw new AppError('Invalid provider verification status', 400, 'VALIDATION_ERROR');
        }

        const search = req.query.search === undefined ? (req.query.q || '') : req.query.search;
        if (typeof search !== 'string' || search.length > 100) {
          throw new AppError('Search must be a string of 100 characters or fewer', 400, 'VALIDATION_ERROR');
        }
        const paged = Boolean(search) || req.query.page !== undefined || req.query.limit !== undefined;
        const page = req.query.page === undefined ? 1 : Number(req.query.page);
        const limit = req.query.limit === undefined ? 50 : Number(req.query.limit);
        if (!Number.isInteger(page) || page < 1 || !Number.isInteger(limit) || limit < 1 || limit > 100) {
          throw new AppError('Page must be positive and limit must be between 1 and 100', 400, 'VALIDATION_ERROR');
        }
        const [profiles, total] = await Promise.all([
          store.listApplicationsByStatus(verificationStatus, {
            search: search.trim(),
            skip: paged ? (page - 1) * limit : 0,
            limit: paged ? limit : 0,
          }),
          paged && typeof store.countApplicationsByStatus === 'function'
            ? store.countApplicationsByStatus(verificationStatus, search.trim())
            : Promise.resolve(undefined),
        ]);
        const providers = profiles.map(serializeApplication).filter(Boolean);
        return res.status(200).json({
          providers,
          ...(paged
            ? { pagination: { page, limit, total: total ?? providers.length } }
            : {}),
        });
      } catch (error) {
        return next(error);
      }
    },

    async getDetails(req, res, next) {
      try {
        validateProviderId(req.params.providerId);
        const profile = await store.findApplicationByUserId(req.params.providerId);
        const application = serializeApplication(profile);
        if (!application) {
          throw new AppError('Provider application not found', 404, 'PROVIDER_NOT_FOUND');
        }
        return res.status(200).json({ application });
      } catch (error) {
        return next(error);
      }
    },

    approve: (req, res, next) => decide(req, res, next, 'verified'),
    reject: (req, res, next) => decide(req, res, next, 'rejected'),
  };
}

export const adminProviderController = createAdminProviderController();
