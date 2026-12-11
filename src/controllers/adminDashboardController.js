import { Booking } from '../models/Booking.js';
import { ProviderProfile } from '../models/ProviderProfile.js';
import { Service } from '../models/Service.js';
import { ServiceCategory } from '../models/ServiceCategory.js';
import { User } from '../models/User.js';
import { WalletTransaction } from '../models/WalletTransaction.js';
import { AppError } from '../utils/errors.js';

const BOOKING_STATUSES = new Set([
  'requested',
  'accepted',
  'rejected',
  'cancelled',
  'completed',
  'expired',
]);
const PAYMENT_STATUSES = new Set(['unpaid', 'held', 'refunded', 'settled']);

const defaultStore = {
  getStats: async () => {
    const [
      userTotal,
      customers,
      providers,
      admins,
      activeUsers,
      pendingProviders,
      verifiedProviders,
      rejectedProviders,
      categories,
      activeCategories,
      services,
      activeServices,
      requestedBookings,
      acceptedBookings,
      rejectedBookings,
      cancelledBookings,
      completedBookings,
      expiredBookings,
      paymentSummary,
    ] = await Promise.all([
      User.countDocuments(),
      User.countDocuments({ role: 'customer' }),
      User.countDocuments({ role: 'provider' }),
      User.countDocuments({ role: 'admin' }),
      User.countDocuments({ isActive: true }),
      ProviderProfile.countDocuments({ verificationStatus: 'pending' }),
      ProviderProfile.countDocuments({ verificationStatus: 'verified' }),
      ProviderProfile.countDocuments({ verificationStatus: 'rejected' }),
      ServiceCategory.countDocuments(),
      ServiceCategory.countDocuments({ isActive: true }),
      Service.countDocuments({ isSyntheticDemo: { $ne: true } }),
      Service.countDocuments({ isActive: true, isSyntheticDemo: { $ne: true } }),
      Booking.countDocuments({ status: 'requested' }),
      Booking.countDocuments({ status: 'accepted' }),
      Booking.countDocuments({ status: 'rejected' }),
      Booking.countDocuments({ status: 'cancelled' }),
      Booking.countDocuments({ status: 'completed' }),
      Booking.countDocuments({ status: 'expired' }),
      WalletTransaction.aggregate([
        {
          $group: {
            _id: '$type',
            count: { $sum: 1 },
            amountPaise: { $sum: '$amountPaise' },
          },
        },
      ]),
    ]);

    const walletTypes = [
      'admin_credit',
      'booking_payment',
      'booking_refund',
      'booking_settlement',
    ];
    const walletTransactions = Object.fromEntries(
      walletTypes.map((type) => {
        const summary = paymentSummary.find((item) => item._id === type);
        return [
          type,
          {
            count: summary?.count || 0,
            amountPKR: (summary?.amountPaise || 0) / 100,
          },
        ];
      })
    );
    return {
      users: { total: userTotal, active: activeUsers, customers, providers, admins },
      providers: {
        pending: pendingProviders,
        verified: verifiedProviders,
        rejected: rejectedProviders,
      },
      catalog: {
        categories: categories,
        activeCategories,
        services,
        activeServices,
      },
      bookings: {
        requested: requestedBookings,
        accepted: acceptedBookings,
        rejected: rejectedBookings,
        cancelled: cancelledBookings,
        completed: completedBookings,
        expired: expiredBookings,
      },
      walletTransactions,
    };
  },
  findBookingPage: async (filter, search, skip, limit) => {
    const query = { ...filter };
    if (search) {
      const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const [users, serviceIds] = await Promise.all([
        User.find({
          role: { $in: ['customer', 'provider'] },
          $or: [
            { fullName: { $regex: escaped, $options: 'i' } },
            { email: { $regex: escaped, $options: 'i' } },
          ],
        })
          .select('_id')
          .lean(),
        Service.find({ title: { $regex: escaped, $options: 'i' } })
          .select('_id')
          .lean(),
      ]);
      const userIds = users.map((user) => user._id);
      const serviceObjectIds = serviceIds.map((service) => service._id);
      if (userIds.length === 0 && serviceObjectIds.length === 0) {
        return { bookings: [], total: 0 };
      }
      query.$or = [
        ...(userIds.length
          ? [{ customerId: { $in: userIds } }, { providerId: { $in: userIds } }]
          : []),
        ...(serviceObjectIds.length ? [{ serviceId: { $in: serviceObjectIds } }] : []),
      ];
    }

    const [bookings, total] = await Promise.all([
      Booking.find(query)
        .sort({ createdAt: -1, _id: -1 })
        .skip(skip)
        .limit(limit)
        .populate('customerId', 'fullName email')
        .populate('providerId', 'fullName email')
        .populate('serviceId', 'title'),
      Booking.countDocuments(query),
    ]);
    return { bookings, total };
  },
};

function parsePageQuery(query) {
  const page = query.page === undefined ? 1 : Number(query.page);
  const limit = query.limit === undefined ? 50 : Number(query.limit);
  if (!Number.isInteger(page) || page < 1 || !Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new AppError('Page must be positive and limit must be between 1 and 100', 400, 'VALIDATION_ERROR');
  }
  return { page, limit };
}

function serializeAdminBooking(booking) {
  return {
    bookingId: String(booking._id),
    status: booking.status,
    paymentStatus: booking.paymentStatus,
    expiresAt: booking.expiresAt,
    expiredAt: booking.expiredAt,
    startAt: booking.startAt,
    endAt: booking.endAt,
    amountPKR: booking.amountPaise / 100,
    service: {
      serviceId: String(booking.serviceId?._id || booking.serviceId),
      title: booking.serviceId?.title || booking.serviceTitle,
    },
    customer: booking.customerId
      ? {
          userId: String(booking.customerId._id || booking.customerId),
          fullName: booking.customerId.fullName || '',
          email: booking.customerId.email || '',
        }
      : null,
    provider: booking.providerId
      ? {
          userId: String(booking.providerId._id || booking.providerId),
          fullName: booking.providerId.fullName || '',
          email: booking.providerId.email || '',
        }
      : null,
    createdAt: booking.createdAt,
  };
}

export function createAdminDashboardController(store = defaultStore) {
  return {
    async stats(_req, res, next) {
      try {
        const stats = await store.getStats();
        return res.status(200).json({ stats });
      } catch (error) {
        return next(error);
      }
    },

    async listBookings(req, res, next) {
      try {
        const { page, limit } = parsePageQuery(req.query);
        const search = req.query.search === undefined ? (req.query.q || '') : req.query.search;
        if (typeof search !== 'string' || search.length > 100) {
          throw new AppError('Search must be a string of 100 characters or fewer', 400, 'VALIDATION_ERROR');
        }
        const filter = {};
        if (req.query.status !== undefined) {
          if (!BOOKING_STATUSES.has(req.query.status)) {
            throw new AppError('Invalid booking status', 400, 'VALIDATION_ERROR');
          }
          filter.status = req.query.status;
        }
        if (req.query.paymentStatus !== undefined) {
          if (!PAYMENT_STATUSES.has(req.query.paymentStatus)) {
            throw new AppError('Invalid payment status', 400, 'VALIDATION_ERROR');
          }
          filter.paymentStatus = req.query.paymentStatus;
        }
        if (req.query.from !== undefined || req.query.to !== undefined) {
          const startAt = req.query.from === undefined ? null : new Date(req.query.from);
          const endAt = req.query.to === undefined ? null : new Date(req.query.to);
          if (
            (startAt && !Number.isFinite(startAt.getTime())) ||
            (endAt && !Number.isFinite(endAt.getTime())) ||
            (startAt && endAt && startAt > endAt)
          ) {
            throw new AppError('Invalid booking date range', 400, 'VALIDATION_ERROR');
          }
          filter.startAt = {
            ...(startAt ? { $gte: startAt } : {}),
            ...(endAt ? { $lte: endAt } : {}),
          };
        }

        const result = await store.findBookingPage(
          filter,
          search.trim(),
          (page - 1) * limit,
          limit
        );
        return res.status(200).json({
          bookings: result.bookings.map(serializeAdminBooking),
          pagination: { page, limit, total: result.total },
        });
      } catch (error) {
        return next(error);
      }
    },
  };
}

export const adminDashboardController = createAdminDashboardController();
