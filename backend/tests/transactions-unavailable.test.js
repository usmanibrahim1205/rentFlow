import { randomUUID } from 'node:crypto';
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connectDatabase, disconnectDatabase } from '../src/config/database.js';
import { resetTransactionSupportCache } from '../src/config/transactions.js';
import { createInventoryApp, expectStatus, signedIn } from './inventoryHelpers.js';
import { quote, selection, stockedEquipment } from './reservationHelpers.js';

// A STANDALONE mongod (no replica set): transactions are impossible here.
let mongod;
let app;
let cleanup;

beforeAll(async () => {
  mongod = await MongoMemoryServer.create({ instance: { launchTimeout: 60_000 } });
  await connectDatabase(mongod.getUri('rf_standalone'));
  await Promise.all(Object.values(mongoose.models).map((model) => model.init()));
  resetTransactionSupportCache();
  ({ app, cleanup } = await createInventoryApp());
});
afterAll(async () => {
  await disconnectDatabase();
  resetTransactionSupportCache();
  await mongod?.stop();
  await cleanup?.();
});

describe('without a replica set', () => {
  it('refuses reservation mutations with an actionable 503 instead of booking unsafely', async () => {
    const vendor = await signedIn(app, 'vendor');
    const customer = await signedIn(app, 'customer');
    const stock = await stockedEquipment(vendor, { units: 1 });
    const body = selection({ items: [{ equipment: stock.equipment.slug, quantity: 1 }] });

    // Read-only quotation still works.
    const { quoteVersion } = (await expectStatus(quote(customer, body), 200)).body.quote;

    const res = await customer.post(
      '/customer/reservations',
      { ...body, quoteVersion },
      { 'Idempotency-Key': randomUUID() },
    );
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('TRANSACTIONS_UNAVAILABLE');
    expect(res.body.error.message).toMatch(/replica set/);
    expect(await mongoose.connection.db.collection('reservations').countDocuments()).toBe(0);

    // Allocation-sensitive inventory changes are refused too.
    const archive = await vendor.post(`/vendor/equipment/${stock.equipment.id}/archive`);
    expect(archive.status).toBe(503);
    expect(archive.body.error.code).toBe('TRANSACTIONS_UNAVAILABLE');
  });
});
