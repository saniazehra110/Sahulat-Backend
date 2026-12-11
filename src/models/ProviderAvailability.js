import mongoose from 'mongoose';

const weeklyWindowSchema = new mongoose.Schema(
  {
    dayOfWeek: {
      type: Number,
      required: true,
      min: 0,
      max: 6,
    },
    startMinute: {
      type: Number,
      required: true,
      min: 0,
      max: 1425,
    },
    endMinute: {
      type: Number,
      required: true,
      min: 15,
      max: 1440,
    },
  },
  { _id: false }
);

const providerAvailabilitySchema = new mongoose.Schema(
  {
    providerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      unique: true,
    },
    weeklyWindows: {
      type: [weeklyWindowSchema],
      default: [],
    },
  },
  {
    timestamps: true,
  }
);

export const ProviderAvailability =
  mongoose.models.ProviderAvailability ||
  mongoose.model('ProviderAvailability', providerAvailabilitySchema);
