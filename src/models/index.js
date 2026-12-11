import { ProviderAvailability } from './ProviderAvailability.js';
import { Booking } from './Booking.js';
import { BookingSlot } from './BookingSlot.js';
import { Notification } from './Notification.js';
import { ProviderDocument } from './ProviderDocument.js';
import { ProviderProfile } from './ProviderProfile.js';
import { RefreshSession } from './RefreshSession.js';
import { Service } from './Service.js';
import { ServiceCategory } from './ServiceCategory.js';
import { User } from './User.js';
import { Wallet } from './Wallet.js';
import { WalletTransaction } from './WalletTransaction.js';

export const ALL_MODELS = [
  User,
  Service,
  ServiceCategory,
  ProviderProfile,
  ProviderDocument,
  ProviderAvailability,
  Booking,
  BookingSlot,
  Notification,
  RefreshSession,
  Wallet,
  WalletTransaction,
];
