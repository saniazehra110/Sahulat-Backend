import assert from 'node:assert/strict';
import test from 'node:test';
import { createWalletController } from '../src/controllers/walletController.js';
import { applyWalletTransaction } from '../src/utils/walletLedger.js';

const customerId = '507f1f77bcf86cd799439011';
const adminId = '507f1f77bcf86cd799439012';
const transactionId = '507f1f77bcf86cd799439013';

function createLedgerStore() {
  let balance = 0;
  const transactions = new Map();
  return {
    get balance() {
      return balance;
    },
    findTransaction: async (key) => transactions.get(key) || null,
    createNotification: async (data) => ({ _id: '507f1f77bcf86cd799439014', ...data }),
    adjustBalance: async (_userId, _role, direction, amount) => {
      if (direction === 'debit' && balance < amount) return null;
      balance += direction === 'credit' ? amount : -amount;
      return { balancePaise: balance };
    },
    createTransaction: async (data) => {
      const transaction = { _id: transactionId, createdAt: new Date(), ...data };
      transactions.set(data.idempotencyKey, transaction);
      return transaction;
    },
  };
}

test('wallet ledger credits are idempotent', async () => {
  const store = createLedgerStore();
  const input = {
    userId: customerId,
    actorUserId: adminId,
    type: 'admin_credit',
    direction: 'credit',
    amountPaise: 250000,
    idempotencyKey: 'admin-credit:customer:key-0001',
    role: 'customer',
    reason: 'Verified demo credit',
  };

  const first = await applyWalletTransaction(store, input, null);
  const retry = await applyWalletTransaction(store, input, null);

  assert.equal(first.duplicate, false);
  assert.equal(retry.duplicate, true);
  assert.equal(store.balance, 250000);
});

test('wallet ledger rejects debits exceeding available balance', async () => {
  const store = createLedgerStore();
  await assert.rejects(
    applyWalletTransaction(
      store,
      {
        userId: customerId,
        actorUserId: customerId,
        type: 'booking_payment',
        direction: 'debit',
        amountPaise: 100,
        idempotencyKey: 'booking-payment:booking-0001',
        role: 'customer',
      },
      null
    ),
    (error) => error.code === 'INSUFFICIENT_FUNDS'
  );
  assert.equal(store.balance, 0);
});

test('admin demo credits require a reason and create an audit transaction', async () => {
  const ledger = createLedgerStore();
  const controller = createWalletController({
    runTx: (work) => work(null),
    findCustomer: async () => ({ _id: customerId, role: 'customer' }),
    ...ledger,
  });
  const res = {
    statusCode: null,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
  let error;

  await controller.addDemoCredit(
    {
      params: { userId: customerId },
      user: { _id: adminId },
      body: { amountPKR: 2500, reason: 'Manually verified demo credit' },
      get: () => 'credit-key-0001',
    },
    res,
    (nextError) => {
      error = nextError;
    }
  );

  assert.equal(error, undefined);
  assert.equal(res.statusCode, 201);
  assert.equal(res.body.transaction.type, 'admin_credit');
  assert.equal(res.body.transaction.amountPKR, 2500);
  assert.equal(ledger.balance, 250000);
});
