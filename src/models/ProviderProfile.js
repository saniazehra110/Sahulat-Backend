import mongoose from 'mongoose';

const providerProfileSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    serviceCities: {
      type: [String],
      default: [],
    },
    verificationStatus: {
      type: String,
      required: true,
      default: 'pending',
    },
  },
  {
    timestamps: true,
  }
);

export const ProviderProfile =
  mongoose.models.ProviderProfile || mongoose.model('ProviderProfile', providerProfileSchema);
