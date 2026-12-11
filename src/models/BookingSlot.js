import mongoose from 'mongoose';

const bookingSlotSchema = new mongoose.Schema(
  {
    providerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    slotStart: {
      type: Date,
      required: true,
    },
    bookingId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Booking',
      required: true,
    },
  },
  { timestamps: true }
);

bookingSlotSchema.index({ providerId: 1, slotStart: 1 }, { unique: true });
bookingSlotSchema.index({ bookingId: 1 });

export const BookingSlot =
  mongoose.models.BookingSlot || mongoose.model('BookingSlot', bookingSlotSchema);
