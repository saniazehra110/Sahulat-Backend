import mongoose from 'mongoose';
import { BookingSlot } from '../models/BookingSlot.js';
import { ProviderAvailability } from '../models/ProviderAvailability.js';
import { ProviderProfile } from '../models/ProviderProfile.js';
import { Service } from '../models/Service.js';
import { AppError } from '../utils/errors.js';

const SLOT_MS = 15 * 60 * 1000;

const defaultStore = {
  findVerifiedProfile: (providerId) =>
    ProviderProfile.exists({ userId: providerId, verificationStatus: 'verified' }),
  findAvailability: (providerId) => ProviderAvailability.findOne({ providerId }),
  replaceAvailability: (providerId, weeklyWindows) =>
    ProviderAvailability.findOneAndUpdate(
      { providerId },
      { $set: { weeklyWindows } },
      { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true }
    ),
  findBookableService: async (providerId, serviceId) => {
    const service = await Service.findOne({
      _id: serviceId,
      providerId,
      isActive: true,
      isSyntheticDemo: { $ne: true },
    })
      .populate('categoryId', 'isActive')
      .populate('providerId', 'role isActive');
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
  listReservedSlots: (providerId, startAt, endAt) =>
    BookingSlot.find({
      providerId,
      slotStart: { $gte: startAt, $lt: endAt },
    })
      .select('slotStart')
      .lean(),
};

function parseTime(value) {
  if (typeof value !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) {
    throw new AppError('Availability times must use 24-hour HH:mm UTC format', 400, 'VALIDATION_ERROR');
  }
  const [hours, minutes] = value.split(':').map(Number);
  return hours * 60 + minutes;
}

function formatTime(minutes) {
  if (minutes === 1440) return '24:00';
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

function validateWeeklyWindows(value) {
  if (!Array.isArray(value) || value.length > 42) {
    throw new AppError('weeklyWindows must be an array of at most 42 windows', 400, 'VALIDATION_ERROR');
  }
  const windows = value.map((window) => {
    if (
      !window ||
      typeof window !== 'object' ||
      Array.isArray(window) ||
      Object.keys(window).some((key) => !['dayOfWeek', 'startTime', 'endTime'].includes(key)) ||
      !Number.isInteger(window.dayOfWeek) ||
      window.dayOfWeek < 0 ||
      window.dayOfWeek > 6
    ) {
      throw new AppError('Each availability window requires dayOfWeek, startTime and endTime', 400, 'VALIDATION_ERROR');
    }

    const startMinute = parseTime(window.startTime);
    const endMinute = window.endTime === '24:00' ? 1440 : parseTime(window.endTime);
    if (
      startMinute % 15 !== 0 ||
      endMinute % 15 !== 0 ||
      endMinute <= startMinute
    ) {
      throw new AppError('Availability windows must be increasing 15-minute increments', 400, 'VALIDATION_ERROR');
    }
    return { dayOfWeek: window.dayOfWeek, startMinute, endMinute };
  });

  windows.sort((a, b) => a.dayOfWeek - b.dayOfWeek || a.startMinute - b.startMinute);
  for (let index = 1; index < windows.length; index += 1) {
    const previous = windows[index - 1];
    const current = windows[index];
    if (previous.dayOfWeek === current.dayOfWeek && current.startMinute < previous.endMinute) {
      throw new AppError('Availability windows on the same day must not overlap', 400, 'VALIDATION_ERROR');
    }
  }
  return windows;
}

function serializeAvailability(record) {
  return {
    weeklyWindows: (record?.weeklyWindows || []).map((window) => ({
      dayOfWeek: window.dayOfWeek,
      startTime: formatTime(window.startMinute),
      endTime: formatTime(window.endMinute),
    })),
    timezone: 'UTC',
  };
}

function parseIsoDate(value, field) {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
  ) {
    throw new AppError(`${field} must be an ISO 8601 timestamp with timezone`, 400, 'VALIDATION_ERROR');
  }
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) {
    throw new AppError(`Invalid ${field}`, 400, 'VALIDATION_ERROR');
  }
  return date;
}

export function createProviderAvailabilityController(store = defaultStore) {
  async function requireVerified(providerId) {
    if (!(await store.findVerifiedProfile(providerId))) {
      throw new AppError('Provider verification is required to manage availability', 403, 'PROVIDER_NOT_VERIFIED');
    }
  }

  return {
    async getMine(req, res, next) {
      try {
        await requireVerified(req.user._id);
        const record = await store.findAvailability(req.user._id);
        return res.status(200).json({ availability: serializeAvailability(record) });
      } catch (error) {
        return next(error);
      }
    },

    async replaceMine(req, res, next) {
      try {
        await requireVerified(req.user._id);
        if (
          !req.body ||
          typeof req.body !== 'object' ||
          Array.isArray(req.body) ||
          Object.keys(req.body).length !== 1 ||
          !Object.hasOwn(req.body, 'weeklyWindows')
        ) {
          throw new AppError('Request must contain only weeklyWindows', 400, 'VALIDATION_ERROR');
        }
        const weeklyWindows = validateWeeklyWindows(req.body.weeklyWindows);
        const record = await store.replaceAvailability(req.user._id, weeklyWindows);
        return res.status(200).json({ availability: serializeAvailability(record) });
      } catch (error) {
        return next(error);
      }
    },

    async listPublicSlots(req, res, next) {
      try {
        const { providerId } = req.params;
        const { serviceId, from, to } = req.query;
        if (
          !mongoose.isObjectIdOrHexString(providerId) ||
          !mongoose.isObjectIdOrHexString(serviceId)
        ) {
          throw new AppError('Valid providerId and serviceId are required', 400, 'INVALID_ID');
        }
        const fromAt = parseIsoDate(from, 'from');
        const toAt = parseIsoDate(to, 'to');
        const rangeMs = toAt.getTime() - fromAt.getTime();
        if (rangeMs <= 0 || rangeMs > 14 * 24 * 60 * 60 * 1000) {
          throw new AppError('Availability range must be positive and no longer than 14 days', 400, 'VALIDATION_ERROR');
        }
        if (!(await store.findVerifiedProfile(providerId))) {
          throw new AppError('Provider not found', 404, 'PROVIDER_NOT_FOUND');
        }
        const service = await store.findBookableService(providerId, serviceId);
        if (!service) {
          throw new AppError('Active service not found', 404, 'SERVICE_NOT_FOUND');
        }
        const durationMinutes = service.durationMinutes || 60;
        if (
          !Number.isInteger(durationMinutes) ||
          durationMinutes < 15 ||
          durationMinutes > 480 ||
          durationMinutes % 15 !== 0
        ) {
          throw new AppError('Service duration is not configured for booking', 409, 'SERVICE_DURATION_INVALID');
        }
        const availability = await store.findAvailability(providerId);
        const reservedSlots = await store.listReservedSlots(
          providerId,
          fromAt,
          new Date(toAt.getTime() + durationMinutes * 60 * 1000)
        );
        const reservedStarts = new Set(
          reservedSlots.map((slot) => new Date(slot.slotStart).getTime())
        );
        const slots = [];
        const firstCandidate =
          Math.ceil(fromAt.getTime() / SLOT_MS) * SLOT_MS;
        for (let timestamp = firstCandidate; timestamp < toAt.getTime(); timestamp += SLOT_MS) {
          const startAt = new Date(timestamp);
          if (startAt <= new Date()) continue;
          const startMinute = startAt.getUTCHours() * 60 + startAt.getUTCMinutes();
          const endMinute = startMinute + durationMinutes;
          if (
            endMinute > 1440 ||
            !(availability?.weeklyWindows || []).some(
              (window) =>
                window.dayOfWeek === startAt.getUTCDay() &&
                window.startMinute <= startMinute &&
                window.endMinute >= endMinute
            )
          ) {
            continue;
          }
          let isReserved = false;
          for (
            let slotTime = timestamp;
            slotTime < timestamp + durationMinutes * 60 * 1000;
            slotTime += SLOT_MS
          ) {
            if (reservedStarts.has(slotTime)) {
              isReserved = true;
              break;
            }
          }
          if (!isReserved) {
            slots.push({
              startAt,
              endAt: new Date(timestamp + durationMinutes * 60 * 1000),
            });
          }
        }
        return res.status(200).json({ timezone: 'UTC', slots });
      } catch (error) {
        return next(error);
      }
    },
  };
}

export const providerAvailabilityController = createProviderAvailabilityController();
