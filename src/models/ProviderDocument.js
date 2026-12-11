import mongoose from 'mongoose';

const providerDocumentSchema = new mongoose.Schema(
  {
    providerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    documentType: {
      type: String,
      enum: ['cnic_front', 'cnic_back'],
      required: true,
      index: true,
    },
    status: {
      type: String,
      enum: ['pending', 'accepted', 'rejected'],
      default: 'pending',
      required: true,
      index: true,
    },
    cloudinaryPublicId: {
      type: String,
      required: true,
      select: false,
    },
    cloudinaryResourceType: {
      type: String,
      enum: ['image', 'raw'],
      required: true,
      select: false,
    },
    cloudinaryFormat: {
      type: String,
      required: true,
      select: false,
    },
    originalName: {
      type: String,
      required: true,
    },
    mimeType: {
      type: String,
      required: true,
    },
    size: {
      type: Number,
      required: true,
    },
    submittedAt: {
      type: Date,
      default: Date.now,
      index: true,
    },
    reviewedAt: {
      type: Date,
      default: null,
    },
    reviewedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
  },
  { timestamps: true }
);

providerDocumentSchema.index({ providerId: 1, documentType: 1, submittedAt: -1 });

export const ProviderDocument =
  mongoose.models.ProviderDocument ||
  mongoose.model('ProviderDocument', providerDocumentSchema);
