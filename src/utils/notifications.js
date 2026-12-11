export function serializeNotification(notification) {
  return {
    notificationId: String(notification._id),
    type: notification.type,
    title: notification.title,
    message: notification.message,
    entityType: notification.entityType,
    entityId: String(notification.entityId),
    readAt: notification.readAt || null,
    createdAt: notification.createdAt,
  };
}

export async function persistNotification(store, data, session) {
  return store.createNotification(data, session);
}

export function emitNotification(req, notification) {
  const io = req.app?.get('io');
  if (!io || !notification) return;
  io.to(`user:${notification.userId}`).emit(
    'notification',
    serializeNotification(notification)
  );
}
