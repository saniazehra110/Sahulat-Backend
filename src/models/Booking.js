import mongoose from 'mongoose';

const bookingSchema = new mongoose.Schema(
  {
    customerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    providerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    serviceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Service',
      required: true,
      index: true,
    },
    serviceTitle: {
      type: String,
      required: true,
      trim: true,
      maxlength: 140,
    },
    startAt: {
      type: Date,
      required: true,
      index: true,
    },
    endAt: {
      type: Date,
      required: true,
    },
    durationMinutes: {
      type: Number,
      required: true,
      min: 15,
      max: 480,
    },
    amountPaise: {
      type: Number,
      required: true,
      min: 1,
      validate: Number.isSafeInteger,
    },
    status: {
      type: String,
      enum: ['requested', 'accepted', 'rejected', 'cancelled', 'completed', 'expired'],
      default: 'requested',
      required: true,
      index: true,
    },
    paymentStatus: {
      type: String,
      enum: ['unpaid', 'held', 'refunded', 'settled'],
      default: 'unpaid',
      required: true,
      index: true,
    },
    idempotencyKey: {
      type: String,
      required: true,
      maxlength: 128,
    },
    expiresAt: {
      type: Date,
      index: true,
    },
    expiredAt: {
      type: Date,
      default: null,
    },
    cancelledAt: {
      type: Date,
      default: null,
    },
    completedAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true }
);

bookingSchema.index({ customerId: 1, idempotencyKey: 1 }, { unique: true });
bookingSchema.index({ providerId: 1, startAt: 1, status: 1 });
bookingSchema.index({ customerId: 1, createdAt: -1 });
bookingSchema.index({ status: 1, expiresAt: 1 });

export const Booking = mongoose.models.Booking || mongoose.model('Booking', bookingSchema);
