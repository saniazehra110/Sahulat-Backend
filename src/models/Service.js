import mongoose from 'mongoose';

const serviceSchema = new mongoose.Schema(
  {
    title: {
      type: String,
      required: [true, 'Service title is required'],
      trim: true,
      maxlength: 140,
    },
    slug: {
      type: String,
      required: [true, 'Service slug is required'],
      unique: true,
      lowercase: true,
      trim: true,
    },
    categoryId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ServiceCategory',
      required: true,
      index: true,
    },
    providerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    description: {
      type: String,
      required: true,
      trim: true,
      maxlength: 2000,
    },
    includedItems: {
      type: [String],
      default: [],
    },
    pricePKR: {
      type: Number,
      required: [true, 'Service price in PKR is required'],
      min: [1, 'Service price must be positive'],
    },
    pricingType: {
      type: String,
      enum: ['fixed', 'hourly'],
      default: 'fixed',
      required: true,
    },
    durationMinutes: {
      type: Number,
      required: true,
      default: 60,
      min: 15,
      max: 480,
      validate: {
        validator: (value) => Number.isInteger(value) && value % 15 === 0,
        message: 'Service duration must be in 15-minute increments',
      },
    },
    durationLabel: {
      type: String,
      trim: true,
      default: '60 - 90 mins',
    },
    city: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    imageUrl: {
      type: String,
      trim: true,
      default: '',
    },
    ratingAverage: {
      type: Number,
      default: 0,
      min: 0,
      max: 5,
    },
    ratingCount: {
      type: Number,
      default: 0,
      min: 0,
    },
    isFeatured: {
      type: Boolean,
      default: false,
      index: true,
    },
    isActive: {
      type: Boolean,
      default: true,
      index: true,
    },
    isSyntheticDemo: {
      type: Boolean,
      default: false,
      index: true,
    },
  },
  {
    timestamps: true,
  }
);

serviceSchema.index({ title: 'text', description: 'text', city: 'text' });
serviceSchema.index({ isFeatured: 1, isActive: 1 });
serviceSchema.index({ categoryId: 1, city: 1, isActive: 1 });

export const Service = mongoose.models.Service || mongoose.model('Service', serviceSchema);
