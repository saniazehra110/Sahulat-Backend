import mongoose from 'mongoose';
import { runInTransaction } from '../config/db.js';
import { User } from '../models/User.js';
import { Wallet } from '../models/Wallet.js';
import { WalletTransaction } from '../models/WalletTransaction.js';
import { Notification } from '../models/Notification.js';
import { AppError } from '../utils/errors.js';
import { emitNotification, persistNotification } from '../utils/notifications.js';
import {
  applyWalletTransaction,
  serializeWalletTransaction,
  walletLedgerStore,
} from '../utils/walletLedger.js';

const defaultStore = {
  runTx: (work) => runInTransaction(work),
  findWallet: (userId) => Wallet.findOne({ userId }),
  listTransactions: (userId, limit) =>
    WalletTransaction.find({ userId }).sort({ createdAt: -1, _id: -1 }).limit(limit),
  findCustomer: (userId) =>
    User.findOne({ _id: userId, role: 'customer', isActive: true }).select('_id role'),
  createNotification: (data, session) =>
    Notification.create([data], { session }).then(([notification]) => notification),
  ...walletLedgerStore,
};

function readAmountPaise(value) {
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    value <= 0 ||
    !Number.isSafeInteger(Math.round(value * 100)) ||
    Math.abs(value * 100 - Math.round(value * 100)) > 1e-7
  ) {
    throw new AppError('Amount must be a positive PKR value with at most two decimal places', 400, 'VALIDATION_ERROR');
  }
  return Math.round(value * 100);
}

function readIdempotencyKey(req) {
  const key = req.get('Idempotency-Key');
  if (typeof key !== 'string' || !/^[A-Za-z0-9._:-]{8,128}$/.test(key)) {
    throw new AppError('A valid Idempotency-Key header is required', 400, 'VALIDATION_ERROR');
  }
  return key;
}

export function createWalletController(store = defaultStore) {
  return {
    async getMine(req, res, next) {
      try {
        const wallet = await store.findWallet(req.user._id);
        if (!wallet) {
          throw new AppError('Wallet not found', 404, 'WALLET_NOT_FOUND');
        }
        return res.status(200).json({
          wallet: {
            balancePKR: (wallet.balancePaise || 0) / 100,
            currency: 'PKR',
          },
        });
      } catch (error) {
        return next(error);
      }
    },

    async listMine(req, res, next) {
      try {
        const rawLimit = req.query.limit === undefined ? 50 : Number(req.query.limit);
        if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 100) {
          throw new AppError('Limit must be an integer between 1 and 100', 400, 'VALIDATION_ERROR');
        }
        const transactions = await store.listTransactions(req.user._id, rawLimit);
        return res.status(200).json({
          transactions: transactions.map(serializeWalletTransaction),
        });
      } catch (error) {
        return next(error);
      }
    },

    async addDemoCredit(req, res, next) {
      try {
        if (!mongoose.isObjectIdOrHexString(req.params.userId)) {
          throw new AppError('Invalid customer identifier', 400, 'INVALID_ID');
        }
        const body = req.body;
        if (
          !body ||
          typeof body !== 'object' ||
          Array.isArray(body) ||
          Object.keys(body).some((key) => !['amountPKR', 'reason'].includes(key))
        ) {
          throw new AppError('Credit request contains unsupported fields', 400, 'VALIDATION_ERROR');
        }
        const amountPaise = readAmountPaise(body.amountPKR);
        if (
          typeof body.reason !== 'string' ||
          body.reason.trim().length < 5 ||
          body.reason.trim().length > 240
        ) {
          throw new AppError('A credit reason between 5 and 240 characters is required', 400, 'VALIDATION_ERROR');
        }
        const idempotencyKey = readIdempotencyKey(req);
        const customer = await store.findCustomer(req.params.userId);
        if (!customer) {
          throw new AppError('Active customer not found', 404, 'CUSTOMER_NOT_FOUND');
        }

        const result = await store.runTx(async (session) => {
          const transactionResult = await applyWalletTransaction(
            store,
            {
              userId: customer._id,
              actorUserId: req.user._id,
              type: 'admin_credit',
              direction: 'credit',
              amountPaise,
              idempotencyKey: `admin-credit:${req.user._id}:${idempotencyKey}`,
              role: customer.role,
              reason: body.reason.trim(),
            },
            session
          );
          let notification = null;
          if (!transactionResult.duplicate) {
            notification = await persistNotification(
              store,
              {
                userId: customer._id,
                type: 'wallet_credited',
                title: 'Wallet credited',
                message: `${body.amountPKR.toFixed(2)} PKR was added to your demo wallet.`,
                entityType: 'wallet',
                entityId: transactionResult.transaction._id,
                eventKey: `wallet_credited:${transactionResult.transaction._id}`,
              },
              session
            );
          }
          return { ...transactionResult, notification };
        });
        if (result.notification) emitNotification(req, result.notification);
        return res.status(result.duplicate ? 200 : 201).json({
          transaction: serializeWalletTransaction(result.transaction),
          duplicate: result.duplicate,
        });
      } catch (error) {
        if (error?.code === 11000) {
          return next(new AppError('This credit request was already processed', 409, 'DUPLICATE_TRANSACTION'));
        }
        return next(error);
      }
    },
  };
}

export const walletController = createWalletController();
