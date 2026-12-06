import mongoose from 'mongoose';

const providerAvailabilitySchema = new mongoose.Schema(
  {
    providerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      unique: true,
    },
  },
  {
    timestamps: true,
  }
);

export const ProviderAvailability =
  mongoose.models.ProviderAvailability ||
  mongoose.model('ProviderAvailability', providerAvailabilitySchema);
