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
  },
  {
    timestamps: true,
  }
);

export const Wallet = mongoose.models.Wallet || mongoose.model('Wallet', walletSchema);
