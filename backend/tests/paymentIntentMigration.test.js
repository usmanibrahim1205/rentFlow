/*
 * Migration from the old one-intent-per-booking index to purpose-specific intents.
 * Runs against legacy-shaped records (no `purpose`, old unique `reservation_1` index).
 */
import mongoose from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ensurePaymentIntentIndexes,
  PaymentIntent,
} from '../src/modules/payments/paymentIntent.model.js';
import { connectTestDatabase, dropTestDatabase } from './helpers.js';

const oid = () => new mongoose.Types.ObjectId();
const legacy = (status, extra = {}) => ({
  _id: oid(),
  reservation: oid(),
  customer: oid(),
  status,
  expectedAmount: 10_037,
  baseAdvance: 10_000,
  amountLock: status === 'awaiting_payment' ? 10_037 : undefined,
  payee: { title: 'RentFlow Rentals', account: '03001234567', iban: null },
  windowOpenedAt: new Date('2026-11-01T10:00:00Z'),
  expiresAt: new Date('2026-11-01T10:30:00Z'),
  receipts: [{ sha256: `sha-${status}`, providerTxnId: `TX-${status}` }],
  history: [{ from: null, to: status, at: new Date('2026-11-01T10:00:00Z'), actorType: 'system' }],
  revision: 3,
  ...extra,
});

let collection;
let records;

beforeAll(async () => {
  await connectTestDatabase();
  collection = PaymentIntent.collection;
  await collection.drop().catch(() => {});
  // The previous backend's layout.
  await collection.createIndex({ reservation: 1 }, { unique: true, name: 'reservation_1' });
  records = [
    legacy('confirmed', { confirmedAt: new Date('2026-11-01T10:10:00Z') }),
    legacy('expired'),
    legacy('needs_review', { reviewReasons: ['late_payment'] }),
    legacy('awaiting_payment'),
  ];
  for (const r of records) if (r.amountLock === undefined) delete r.amountLock;
  await collection.insertMany(records);
});
afterAll(dropTestDatabase);

describe('payment intent index migration', () => {
  it('backfills legacy advances, keeps every record and is safe to re-run', async () => {
    await ensurePaymentIntentIndexes();
    await ensurePaymentIntentIndexes(); // restart / second instance: no change, no error
    await PaymentIntent.createIndexes(); // what model.init() does in a fresh server process

    const after = await collection.find({}).sort({ _id: 1 }).toArray();
    expect(after).toHaveLength(records.length);
    for (const original of records) {
      const now = after.find((d) => String(d._id) === String(original._id));
      const { purpose, ...rest } = now;
      expect(purpose).toBe('advance');
      // Every other field (references, amounts, locks, receipts, history) is untouched.
      expect(JSON.parse(JSON.stringify(rest))).toEqual(JSON.parse(JSON.stringify(original)));
    }

    const names = (await collection.indexes()).map((i) => i.name);
    expect(names).not.toContain('reservation_1');
    expect(names).toContain('reservation_advance_unique');
  });

  it('still allows only one advance per booking but several later payments', async () => {
    const reservation = records[0].reservation;
    await expect(
      collection.insertOne({ ...legacy('awaiting_payment'), reservation, purpose: 'advance' }),
    ).rejects.toMatchObject({ code: 11000 });
    const balance = { ...legacy('confirmed'), reservation, purpose: 'balance' };
    delete balance.receipts;
    await collection.insertOne(balance);
    const extension = { ...legacy('confirmed'), reservation, purpose: 'extension' };
    delete extension.receipts;
    await collection.insertOne(extension);
    expect(await collection.countDocuments({ reservation })).toBe(3);
  });

  it('keeps the global unique-amount and duplicate-evidence protections', async () => {
    const names = (await collection.indexes())
      .filter((i) => i.unique)
      .map((i) => Object.keys(i.key).join(','));
    expect(names).toEqual(
      expect.arrayContaining([
        'amountLock',
        'receipts.sha256',
        'receipts.senderTxnKey',
        'receipts.providerTxnId',
        'reservation,purpose',
      ]),
    );
    await expect(
      collection.insertOne({ ...legacy('awaiting_payment'), purpose: 'balance', receipts: [] }),
    ).rejects.toMatchObject({ code: 11000 }); // amountLock 10037 already reserved
  });
});
