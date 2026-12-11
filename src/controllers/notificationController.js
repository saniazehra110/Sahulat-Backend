import mongoose from 'mongoose';
import { Notification } from '../models/Notification.js';
import { AppError } from '../utils/errors.js';
import { serializeNotification } from '../utils/notifications.js';

const defaultStore = {
  listForUser: (userId, limit) =>
    Notification.find({ userId }).sort({ createdAt: -1, _id: -1 }).limit(limit),
  markRead: (notificationId, userId) =>
    Notification.findOneAndUpdate(
      { _id: notificationId, userId },
      { $set: { readAt: new Date() } },
      { new: true }
    ),
  markAllRead: (userId) =>
    Notification.updateMany({ userId, readAt: null }, { $set: { readAt: new Date() } }),
};

export function createNotificationController(store = defaultStore) {
  return {
    async listMine(req, res, next) {
      try {
        const limit = req.query.limit === undefined ? 50 : Number(req.query.limit);
        if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
          throw new AppError('Limit must be an integer between 1 and 100', 400, 'VALIDATION_ERROR');
        }
        const notifications = await store.listForUser(req.user._id, limit);
        return res.status(200).json({
          notifications: notifications.map(serializeNotification),
        });
      } catch (error) {
        return next(error);
      }
    },

    async markRead(req, res, next) {
      try {
        if (!mongoose.isObjectIdOrHexString(req.params.notificationId)) {
          throw new AppError('Invalid notification identifier', 400, 'INVALID_ID');
        }
        const notification = await store.markRead(req.params.notificationId, req.user._id);
        if (!notification) {
          throw new AppError('Notification not found', 404, 'NOTIFICATION_NOT_FOUND');
        }
        return res.status(200).json({ notification: serializeNotification(notification) });
      } catch (error) {
        return next(error);
      }
    },

    async markAllRead(req, res, next) {
      try {
        const result = await store.markAllRead(req.user._id);
        return res.status(200).json({ updatedCount: result.modifiedCount || 0 });
      } catch (error) {
        return next(error);
      }
    },
  };
}

export const notificationController = createNotificationController();
