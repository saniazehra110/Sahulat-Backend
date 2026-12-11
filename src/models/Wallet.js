import mongoose from 'mongoose';
import { ROLES } from '../constants/enums.js';

const walletSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      unique: true,
    },
    role: {
      type: String,
      enum: ROLES,
      required: true,
    },
    balancePaise: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
      validate: Number.isSafeInteger,
    },
  },
  {
    timestamps: true,
  }
);

export const Wallet = mongoose.models.Wallet || mongoose.model('Wallet', walletSchema);
