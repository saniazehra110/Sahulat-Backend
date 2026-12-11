import { Wallet } from '../models/Wallet.js';
import { WalletTransaction } from '../models/WalletTransaction.js';
import { AppError } from './errors.js';

export const walletLedgerStore = {
  findTransaction: (idempotencyKey, session) =>
    WalletTransaction.findOne({ idempotencyKey }).session(session || null),
  adjustBalance: (userId, role, direction, amountPaise, session) => {
    if (direction === 'credit') {
      return Wallet.findOneAndUpdate(
        { userId },
        {
          $setOnInsert: { role },
          $inc: { balancePaise: amountPaise },
        },
        {
          upsert: true,
          new: true,
          session,
          runValidators: true,
          setDefaultsOnInsert: false,
        }
      );
    }

    return Wallet.findOneAndUpdate(
      {
        userId,
        $expr: {
          $gte: [{ $ifNull: ['$balancePaise', 0] }, amountPaise],
        },
      },
      [
        {
          $set: {
            balancePaise: {
              $subtract: [{ $ifNull: ['$balancePaise', 0] }, amountPaise],
            },
          },
        },
      ],
      { new: true, session }
    );
  },
  createTransaction: (data, session) =>
    WalletTransaction.create([data], { session }).then(([transaction]) => transaction),
};

export async function applyWalletTransaction(
  store,
  {
    userId,
    actorUserId,
    bookingId = null,
    type,
    direction,
    amountPaise,
    idempotencyKey,
    role,
    reason = '',
  },
  session
) {
  const existing = await store.findTransaction(idempotencyKey, session);
  if (existing) {
    if (
      String(existing.userId) !== String(userId) ||
      existing.type !== type ||
      String(existing.bookingId || '') !== String(bookingId || '') ||
      existing.amountPaise !== amountPaise
    ) {
      throw new AppError('Idempotency key was already used for a different transaction', 409, 'IDEMPOTENCY_KEY_REUSED');
    }
    return { transaction: existing, duplicate: true };
  }

  const wallet = await store.adjustBalance(userId, role, direction, amountPaise, session);
  if (!wallet) {
    throw new AppError('Insufficient wallet balance', 409, 'INSUFFICIENT_FUNDS');
  }

  const transaction = await store.createTransaction(
    {
      userId,
      actorUserId,
      bookingId,
      type,
      amountPaise,
      balanceAfterPaise: wallet.balancePaise || 0,
      idempotencyKey,
      reason,
    },
    session
  );
  return { transaction, duplicate: false };
}

export function serializeWalletTransaction(transaction) {
  return {
    transactionId: String(transaction._id),
    bookingId: transaction.bookingId ? String(transaction.bookingId) : null,
    type: transaction.type,
    amountPKR: transaction.amountPaise / 100,
    balanceAfterPKR: transaction.balanceAfterPaise / 100,
    reason: transaction.reason || '',
    createdAt: transaction.createdAt,
  };
}
