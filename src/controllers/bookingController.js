import mongoose from 'mongoose';
import { runInTransaction } from '../config/db.js';
import { Booking } from '../models/Booking.js';
import { BookingSlot } from '../models/BookingSlot.js';
import { Notification } from '../models/Notification.js';
import { ProviderAvailability } from '../models/ProviderAvailability.js';
import { ProviderProfile } from '../models/ProviderProfile.js';
import { Service } from '../models/Service.js';
import { User } from '../models/User.js';
import {
  acceptablePendingBookingFilter,
  expiredPendingBookingFilter,
  PENDING_BOOKING_EXPIRY_MS,
} from '../services/bookingExpiry.js';
import { AppError } from '../utils/errors.js';
import { emitNotification, persistNotification } from '../utils/notifications.js';
import { applyWalletTransaction, walletLedgerStore } from '../utils/walletLedger.js';

const SLOT_MINUTES = 15;
const SLOT_MS = SLOT_MINUTES * 60 * 1000;

const defaultStore = {
  runTx: (work) => runInTransaction(work),
  findBookableService: async (serviceId, session) => {
    const service = await Service.findOne({
      _id: serviceId,
      isActive: true,
      isSyntheticDemo: { $ne: true },
    })
      .populate('categoryId', 'name isActive')
      .populate('providerId', 'role isActive city')
      .session(session || null);
    if (
      !service ||
      !service.categoryId?.isActive ||
      service.providerId?.role !== 'provider' ||
      !service.providerId?.isActive
    ) {
      return null;
    }
    return service;
  },
  findVerifiedProfile: (providerId, session) =>
    ProviderProfile.exists({ userId: providerId, verificationStatus: 'verified' }).session(session || null),
  findAvailability: (providerId, session) =>
    ProviderAvailability.findOne({ providerId }).session(session || null),
  findBookingByKey: (customerId, idempotencyKey, session) =>
    Booking.findOne({ customerId, idempotencyKey }).session(session || null),
  findBooking: (bookingId, session) => Booking.findById(bookingId).session(session || null),
  createBooking: (data, session) =>
    Booking.create([data], { session }).then(([booking]) => booking),
  createSlots: (slots, session) =>
  BookingSlot.create(slots, { session, ordered: true }),
  createNotification: (data, session) =>
  Notification.create([data], { session, ordered: true }).then(([notification]) => notification),
  updateBooking: (bookingId, expectedStatus, data, session) =>
    Booking.findOneAndUpdate(
      { _id: bookingId, status: expectedStatus },
      { $set: data },
      { new: true, session, runValidators: true }
    ),
  rejectPendingBooking: (bookingId, now, session) =>
    Booking.findOneAndUpdate(
      { _id: bookingId, ...acceptablePendingBookingFilter(now) },
      { $set: { status: 'rejected' } },
      { new: true, session, runValidators: true }
    ),
  acceptPendingBooking: (bookingId, now, session) =>
    Booking.findOneAndUpdate(
      { _id: bookingId, ...acceptablePendingBookingFilter(now) },
      { $set: { status: 'accepted' } },
      { new: true, session, runValidators: true }
    ),
  expireRequestedBooking: (bookingId, now, session) =>
    Booking.findOneAndUpdate(
      { _id: bookingId, ...expiredPendingBookingFilter(now) },
      { $set: { status: 'expired', expiredAt: now } },
      { new: true, session, runValidators: true }
    ),
  deleteSlots: (bookingId, session) => BookingSlot.deleteMany({ bookingId }, { session }),
  listForUser: (userId, role, limit) =>
    Booking.find(role === 'customer' ? { customerId: userId } : { providerId: userId })
      .sort({ startAt: -1, _id: -1 })
      .limit(limit),
  ...walletLedgerStore,
};

function readIdempotencyKey(req) {
  const key = req.get('Idempotency-Key');
  if (typeof key !== 'string' || !/^[A-Za-z0-9._:-]{8,128}$/.test(key)) {
    throw new AppError('A valid Idempotency-Key header is required', 400, 'VALIDATION_ERROR');
  }
  return key;
}

function parseStartAt(value) {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
  ) {
    throw new AppError('startAt must be an ISO 8601 timestamp with timezone', 400, 'VALIDATION_ERROR');
  }
  const startAt = new Date(value);
  if (!Number.isFinite(startAt.getTime())) {
    throw new AppError('Invalid booking start time', 400, 'VALIDATION_ERROR');
  }
  return startAt;
}

function validateCreateBody(body) {
  if (
    !body ||
    typeof body !== 'object' ||
    Array.isArray(body) ||
    Object.keys(body).some((key) => !['serviceId', 'startAt'].includes(key)) ||
    !mongoose.isObjectIdOrHexString(body.serviceId)
  ) {
    throw new AppError('Booking requires serviceId and startAt', 400, 'VALIDATION_ERROR');
  }
  return { serviceId: body.serviceId, startAt: parseStartAt(body.startAt) };
}

function bookingAmountPaise(service, durationMinutes) {
  const pricePaise = Math.round(Number(service.pricePKR) * 100);
  const amountPaise =
    service.pricingType === 'hourly'
      ? Math.round((pricePaise * durationMinutes) / 60)
      : pricePaise;
  if (!Number.isSafeInteger(amountPaise) || amountPaise < 1) {
    throw new AppError('Service price is not valid for booking', 400, 'INVALID_SERVICE_PRICE');
  }
  return amountPaise;
}

function validateSlotAgainstAvailability(startAt, durationMinutes, record) {
  const endAt = new Date(startAt.getTime() + durationMinutes * 60 * 1000);
  const startMinute = startAt.getUTCHours() * 60 + startAt.getUTCMinutes();
  const endMinute = startMinute + durationMinutes;
  const windows = record?.weeklyWindows || [];
  const staysWithinUtcDay = endMinute <= 1440;
  const covered = windows.some(
    (window) =>
      window.dayOfWeek === startAt.getUTCDay() &&
      window.startMinute <= startMinute &&
      window.endMinute >= endMinute
  );
  if (!staysWithinUtcDay || !covered) {
    throw new AppError('Requested time is outside provider availability', 409, 'SLOT_UNAVAILABLE');
  }
  return endAt;
}

function serializeBooking(booking) {
  return {
    bookingId: String(booking._id),
    customerId: String(booking.customerId),
    providerId: String(booking.providerId),
    serviceId: String(booking.serviceId),
    serviceTitle: booking.serviceTitle,
    startAt: booking.startAt,
    endAt: booking.endAt,
    durationMinutes: booking.durationMinutes,
    amountPKR: booking.amountPaise / 100,
    currency: 'PKR',
    status: booking.status,
    paymentStatus: booking.paymentStatus,
    expiresAt: booking.expiresAt,
    expiredAt: booking.expiredAt,
    createdAt: booking.createdAt,
    updatedAt: booking.updatedAt,
  };
}

function validateBookingId(value) {
  if (!mongoose.isObjectIdOrHexString(value)) {
    throw new AppError('Invalid booking identifier', 400, 'INVALID_ID');
  }
}

function requireEmptyBody(body) {
  if (
    body !== undefined &&
    (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length > 0)
  ) {
    throw new AppError('This booking action does not accept a request body', 400, 'VALIDATION_ERROR');
  }
}

function eventKey(prefix, bookingId) {
  return `${prefix}:${bookingId}`;
}

function bookingNotification(store, booking, userId, type, title, message, session) {
  return persistNotification(
    store,
    {
      userId,
      type,
      title,
      message,
      entityType: 'booking',
      entityId: booking._id,
      eventKey: `${type}:${booking._id}:${userId}`,
    },
    session
  );
}

function emitNotifications(req, notifications = []) {
  for (const notification of notifications) emitNotification(req, notification);
}

export function createBookingController(store = defaultStore) {
  async function getOwnedBooking(bookingId, user, session) {
    const booking = await store.findBooking(bookingId, session);
    if (
      !booking ||
      (String(booking.customerId) !== String(user._id) &&
        String(booking.providerId) !== String(user._id))
    ) {
      throw new AppError('Booking not found', 404, 'BOOKING_NOT_FOUND');
    }
    return booking;
  }

  async function requireVerifiedProvider(providerId, session) {
    if (!(await store.findVerifiedProfile(providerId, session))) {
      throw new AppError('Provider verification is required for this action', 403, 'PROVIDER_NOT_VERIFIED');
    }
  }

  return {
    async create(req, res, next) {
      let requested;
      let idempotencyKey;
      try {
        requested = validateCreateBody(req.body);
        idempotencyKey = readIdempotencyKey(req);
        const { serviceId, startAt } = requested;
        if (startAt.getTime() % SLOT_MS !== 0 || startAt <= new Date()) {
          throw new AppError('Booking start must be a future 15-minute boundary', 400, 'VALIDATION_ERROR');
        }

        const result = await store.runTx(async (session) => {
          const previous = await store.findBookingByKey(req.user._id, idempotencyKey, session);
          if (previous) {
            if (
              String(previous.serviceId) !== String(serviceId) ||
              new Date(previous.startAt).getTime() !== startAt.getTime()
            ) {
              throw new AppError('Idempotency key was already used for a different booking', 409, 'IDEMPOTENCY_KEY_REUSED');
            }
            return { booking: previous, duplicate: true };
          }

          const service = await store.findBookableService(serviceId, session);
          if (!service) {
            throw new AppError('Active service not found', 404, 'SERVICE_NOT_FOUND');
          }
          const providerId = service.providerId._id || service.providerId;
          await requireVerifiedProvider(providerId, session);
          const durationMinutes = service.durationMinutes || 60;
          if (
            !Number.isInteger(durationMinutes) ||
            durationMinutes < 15 ||
            durationMinutes > 480 ||
            durationMinutes % SLOT_MINUTES !== 0
          ) {
            throw new AppError('Service duration is not configured for booking', 409, 'SERVICE_DURATION_INVALID');
          }
          const availability = await store.findAvailability(providerId, session);
          const endAt = validateSlotAgainstAvailability(startAt, durationMinutes, availability);
          const booking = await store.createBooking(
            {
              customerId: req.user._id,
              providerId,
              serviceId,
              serviceTitle: service.title,
              startAt,
              endAt,
              durationMinutes,
              amountPaise: bookingAmountPaise(service, durationMinutes),
              idempotencyKey,
              status: 'requested',
              paymentStatus: 'unpaid',
              expiresAt: new Date(Date.now() + PENDING_BOOKING_EXPIRY_MS),
            },
            session
          );
          const slots = [];
          for (let timestamp = startAt.getTime(); timestamp < endAt.getTime(); timestamp += SLOT_MS) {
            slots.push({ providerId, slotStart: new Date(timestamp), bookingId: booking._id });
          }
          await store.createSlots(slots, session);
          const notification = await bookingNotification(
            store,
            booking,
            providerId,
            'booking_requested',
            'New booking request',
            `A customer requested ${booking.serviceTitle}.`,
            session
          );
          return { booking, duplicate: false, notifications: [notification] };
        });

        emitNotifications(req, result.notifications);
        return res.status(result.duplicate ? 200 : 201).json({
          booking: serializeBooking(result.booking),
          duplicate: result.duplicate,
        });
      } catch (error) {
        if (error?.code === 11000) {
          let previous;
          try {
            previous = await store.findBookingByKey(req.user._id, idempotencyKey);
          } catch (lookupError) {
            return next(lookupError);
          }
          if (previous) {
            if (
              String(previous.serviceId) !== String(requested.serviceId) ||
              new Date(previous.startAt).getTime() !== requested.startAt.getTime()
            ) {
              return next(new AppError('Idempotency key was already used for a different booking', 409, 'IDEMPOTENCY_KEY_REUSED'));
            }
            return res.status(200).json({
              booking: serializeBooking(previous),
              duplicate: true,
            });
          }
          return next(new AppError('The selected time is no longer available', 409, 'SLOT_UNAVAILABLE'));
        }
        return next(error);
      }
    },

    async listMine(req, res, next) {
      try {
        if (!['customer', 'provider'].includes(req.user.role)) {
          throw new AppError('Customer or provider access is required', 403, 'FORBIDDEN');
        }
        const limit = req.query.limit === undefined ? 50 : Number(req.query.limit);
        if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
          throw new AppError('Limit must be an integer between 1 and 100', 400, 'VALIDATION_ERROR');
        }
        const bookings = await store.listForUser(req.user._id, req.user.role, limit);
        return res.status(200).json({ bookings: bookings.map(serializeBooking) });
      } catch (error) {
        return next(error);
      }
    },

    async getMine(req, res, next) {
      try {
        validateBookingId(req.params.bookingId);
        const booking = await getOwnedBooking(req.params.bookingId, req.user);
        return res.status(200).json({ booking: serializeBooking(booking) });
      } catch (error) {
        return next(error);
      }
    },

    async accept(req, res, next) {
      try {
        requireEmptyBody(req.body);
        validateBookingId(req.params.bookingId);
        await requireVerifiedProvider(req.user._id);
        const result = await store.runTx(async (session) => {
          const booking = await getOwnedBooking(req.params.bookingId, req.user, session);
          if (String(booking.providerId) !== String(req.user._id)) {
            throw new AppError('Booking not found', 404, 'BOOKING_NOT_FOUND');
          }
          if (booking.status === 'expired') {
            return { booking, expired: true, notifications: [] };
          }
          const now = new Date();
          if (new Date(booking.startAt).getTime() <= now.getTime()) {
            throw new AppError('A booking cannot be accepted after its scheduled start', 409, 'BOOKING_STATE_CONFLICT');
          }
          const updated = await store.acceptPendingBooking(booking._id, now, session);
          if (!updated) {
            const expired = await store.expireRequestedBooking(booking._id, now, session);
            if (expired) {
              await store.deleteSlots(booking._id, session);
              return { booking: expired, expired: true, notifications: [] };
            }
            throw new AppError('Booking is no longer awaiting acceptance', 409, 'BOOKING_STATE_CONFLICT');
          }
          const notification = await bookingNotification(
            store,
            updated,
            updated.customerId,
            'booking_accepted',
            'Booking accepted',
            `Your booking for ${updated.serviceTitle} was accepted. Payment is now available.`,
            session
          );
          return { booking: updated, notifications: [notification] };
        });
        if (result.expired) {
          return next(new AppError('Booking request has expired', 409, 'BOOKING_EXPIRED'));
        }
        emitNotifications(req, result.notifications);
        return res.status(200).json({ booking: serializeBooking(result.booking) });
      } catch (error) {
        return next(error);
      }
    },

    async reject(req, res, next) {
      try {
        requireEmptyBody(req.body);
        validateBookingId(req.params.bookingId);
        const result = await store.runTx(async (session) => {
          const booking = await getOwnedBooking(req.params.bookingId, req.user, session);
          if (String(booking.providerId) !== String(req.user._id)) {
            throw new AppError('Booking not found', 404, 'BOOKING_NOT_FOUND');
          }
          if (booking.status === 'expired') {
            return { booking, expired: true, notifications: [] };
          }
          const now = new Date();
          const updated = await store.rejectPendingBooking(booking._id, now, session);
          if (!updated) {
            const expired = await store.expireRequestedBooking(booking._id, now, session);
            if (expired) {
              await store.deleteSlots(booking._id, session);
              return { booking: expired, expired: true, notifications: [] };
            }
            throw new AppError('Booking is no longer awaiting a decision', 409, 'BOOKING_STATE_CONFLICT');
          }
          await store.deleteSlots(booking._id, session);
          const notification = await bookingNotification(
            store,
            updated,
            updated.customerId,
            'booking_rejected',
            'Booking declined',
            `Your booking for ${updated.serviceTitle} was declined.`,
            session
          );
          return { booking: updated, notifications: [notification] };
        });
        if (result.expired) {
          return next(new AppError('Booking request has expired', 409, 'BOOKING_EXPIRED'));
        }
        emitNotifications(req, result.notifications);
        return res.status(200).json({ booking: serializeBooking(result.booking) });
      } catch (error) {
        return next(error);
      }
    },

    async pay(req, res, next) {
      try {
        requireEmptyBody(req.body);
        validateBookingId(req.params.bookingId);
        const result = await store.runTx(async (session) => {
          const booking = await getOwnedBooking(req.params.bookingId, req.user, session);
          if (String(booking.customerId) !== String(req.user._id)) {
            throw new AppError('Booking not found', 404, 'BOOKING_NOT_FOUND');
          }
          if (booking.paymentStatus === 'held' || booking.paymentStatus === 'settled') {
            const existing = await store.findTransaction(eventKey('booking-payment', booking._id), session);
            if (!existing) {
              throw new AppError('Booking payment state is inconsistent', 500, 'PAYMENT_STATE_INVALID');
            }
            return { booking, duplicate: true, notifications: [] };
          }
          if (booking.status !== 'accepted') {
            throw new AppError('Payment is available only after provider acceptance', 409, 'BOOKING_NOT_PAYABLE');
          }
          if (new Date(booking.startAt).getTime() <= Date.now()) {
            throw new AppError('Booking payment is only available before its scheduled start', 409, 'BOOKING_NOT_PAYABLE');
          }
          if (booking.paymentStatus !== 'unpaid') {
            throw new AppError('Booking is not payable', 409, 'BOOKING_NOT_PAYABLE');
          }

          await applyWalletTransaction(
            store,
            {
              userId: booking.customerId,
              actorUserId: req.user._id,
              bookingId: booking._id,
              type: 'booking_payment',
              direction: 'debit',
              amountPaise: booking.amountPaise,
              idempotencyKey: eventKey('booking-payment', booking._id),
              role: 'customer',
              reason: `Wallet payment held for booking ${booking._id}`,
            },
            session
          );
          const updated = await store.updateBooking(
            booking._id,
            'accepted',
            { paymentStatus: 'held' },
            session
          );
          if (!updated) {
            throw new AppError('Booking state changed during payment', 409, 'BOOKING_STATE_CONFLICT');
          }
          const notification = await bookingNotification(
            store,
            updated,
            updated.providerId,
            'booking_paid',
            'Booking payment received',
            `The customer paid for ${updated.serviceTitle}; funds are held until completion.`,
            session
          );
          return { booking: updated, duplicate: false, notifications: [notification] };
        });
        emitNotifications(req, result.notifications);
        return res.status(result.duplicate ? 200 : 201).json({
          booking: serializeBooking(result.booking),
          duplicate: result.duplicate,
        });
      } catch (error) {
        if (error?.code === 11000) {
          return next(new AppError('Booking payment was already processed', 409, 'DUPLICATE_TRANSACTION'));
        }
        return next(error);
      }
    },

    async cancel(req, res, next) {
      try {
        requireEmptyBody(req.body);
        validateBookingId(req.params.bookingId);
        if (!['customer', 'provider'].includes(req.user.role)) {
          throw new AppError('Customer or provider access is required', 403, 'FORBIDDEN');
        }
        const result = await store.runTx(async (session) => {
          const booking = await getOwnedBooking(req.params.bookingId, req.user, session);
          if (booking.status === 'cancelled') {
            return { booking, duplicate: true, notifications: [] };
          }
          if (!['requested', 'accepted'].includes(booking.status)) {
            throw new AppError('This booking can no longer be cancelled', 409, 'BOOKING_STATE_CONFLICT');
          }
          let paymentStatus = booking.paymentStatus;
          if (paymentStatus === 'held') {
            if (new Date(booking.startAt).getTime() <= Date.now()) {
              throw new AppError('Paid bookings can only be cancelled before their scheduled start', 409, 'REFUND_NOT_ELIGIBLE');
            }
            await applyWalletTransaction(
              store,
              {
                userId: booking.customerId,
                actorUserId: req.user._id,
                bookingId: booking._id,
                type: 'booking_refund',
                direction: 'credit',
                amountPaise: booking.amountPaise,
                idempotencyKey: eventKey('booking-refund', booking._id),
                role: 'customer',
                reason: `Refund for cancelled booking ${booking._id}`,
              },
              session
            );
            paymentStatus = 'refunded';
          } else if (paymentStatus !== 'unpaid') {
            throw new AppError('Booking payment cannot be refunded in its current state', 409, 'PAYMENT_STATE_CONFLICT');
          }
          const updated = await store.updateBooking(
            booking._id,
            booking.status,
            { status: 'cancelled', paymentStatus, cancelledAt: new Date() },
            session
          );
          if (!updated) {
            throw new AppError('Booking state changed during cancellation', 409, 'BOOKING_STATE_CONFLICT');
          }
          await store.deleteSlots(booking._id, session);
          const otherPartyId =
            String(req.user._id) === String(updated.customerId)
              ? updated.providerId
              : updated.customerId;
          const notification = await bookingNotification(
            store,
            updated,
            otherPartyId,
            'booking_cancelled',
            'Booking cancelled',
            `The booking for ${updated.serviceTitle} was cancelled.`,
            session
          );
          return { booking: updated, duplicate: false, notifications: [notification] };
        });
        emitNotifications(req, result.notifications);
        return res.status(200).json({
          booking: serializeBooking(result.booking),
          duplicate: result.duplicate,
        });
      } catch (error) {
        return next(error);
      }
    },

    async complete(req, res, next) {
      try {
        requireEmptyBody(req.body);
        validateBookingId(req.params.bookingId);
        await requireVerifiedProvider(req.user._id);
        const result = await store.runTx(async (session) => {
          const booking = await getOwnedBooking(req.params.bookingId, req.user, session);
          if (String(booking.providerId) !== String(req.user._id)) {
            throw new AppError('Booking not found', 404, 'BOOKING_NOT_FOUND');
          }
          if (booking.status === 'completed' && booking.paymentStatus === 'settled') {
            return { booking, duplicate: true, notifications: [] };
          }
          if (booking.status !== 'accepted' || booking.paymentStatus !== 'held') {
            throw new AppError('Only paid accepted bookings can be completed', 409, 'BOOKING_NOT_COMPLETABLE');
          }
          if (new Date(booking.endAt).getTime() > Date.now()) {
            throw new AppError('A booking can be completed only after its scheduled end', 409, 'BOOKING_NOT_COMPLETABLE');
          }
          await applyWalletTransaction(
            store,
            {
              userId: booking.providerId,
              actorUserId: req.user._id,
              bookingId: booking._id,
              type: 'booking_settlement',
              direction: 'credit',
              amountPaise: booking.amountPaise,
              idempotencyKey: eventKey('booking-settlement', booking._id),
              role: 'provider',
              reason: `Settlement for completed booking ${booking._id}`,
            },
            session
          );
          const updated = await store.updateBooking(
            booking._id,
            'accepted',
            { status: 'completed', paymentStatus: 'settled', completedAt: new Date() },
            session
          );
          if (!updated) {
            throw new AppError('Booking state changed during settlement', 409, 'BOOKING_STATE_CONFLICT');
          }
          const notification = await bookingNotification(
            store,
            updated,
            updated.customerId,
            'booking_completed',
            'Service completed',
            `Your booking for ${updated.serviceTitle} is complete.`,
            session
          );
          return { booking: updated, duplicate: false, notifications: [notification] };
        });
        emitNotifications(req, result.notifications);
        return res.status(200).json({
          booking: serializeBooking(result.booking),
          duplicate: result.duplicate,
        });
      } catch (error) {
        if (error?.code === 11000) {
          return next(new AppError('Booking settlement was already processed', 409, 'DUPLICATE_TRANSACTION'));
        }
        return next(error);
      }
    },
  };
}

export const bookingController = createBookingController();
