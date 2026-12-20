import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EquipmentUnit } from '../src/modules/inventory/unit.model.js';
import { connectTestDatabase, dropTestDatabase } from './helpers.js';
import {
  createInventoryApp,
  expectStatus,
  makeCategory,
  makeEquipment,
  makeUnit,
  signedIn,
  unique,
} from './inventoryHelpers.js';

let app;
let cleanup;
let vendor;
let equipment;

beforeAll(async () => {
  await connectTestDatabase();
  ({ app, cleanup } = await createInventoryApp());
  vendor = await signedIn(app, 'vendor');
  const category = await makeCategory(vendor);
  equipment = await makeEquipment(vendor, category.id);
});
afterAll(async () => {
  await dropTestDatabase();
  await cleanup();
});

const counts = async (id) =>
  (await vendor.get(`/vendor/equipment/${id}`)).body.equipment.unitCounts;

describe('adding units', () => {
  it('creates a unit with normalised asset code and all details', async () => {
    const code = unique('cam-a7').toLowerCase();
    const res = await expectStatus(
      vendor.post(`/vendor/equipment/${equipment.id}/units`, {
        assetCode: `  ${code} `,
        serialNumber: 'SN-123456',
        conditionGrade: 'excellent',
        conditionNotes: 'Minor scuff on grip',
        acquiredOn: '2025-06-01',
        internalNotes: 'Bought from Daraz',
      }),
      201,
    );
    expect(res.body.unit).toMatchObject({
      equipment: equipment.id,
      assetCode: code.toUpperCase(),
      serialNumber: 'SN-123456',
      status: 'available',
      allowedTransitions: ['maintenance', 'retired'],
      conditionGrade: 'excellent',
      conditionNotes: 'Minor scuff on grip',
      acquiredOn: '2025-06-01',
      internalNotes: 'Bought from Daraz',
    });
  });

  it('enforces globally unique asset codes, case-insensitively', async () => {
    const unit = await makeUnit(vendor, equipment.id);
    const otherCategory = await makeCategory(vendor);
    const otherEquipment = await makeEquipment(vendor, otherCategory.id);

    const res = await vendor.post(`/vendor/equipment/${otherEquipment.id}/units`, {
      assetCode: unit.assetCode.toLowerCase(),
    });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ASSET_CODE_IN_USE');
    expect(res.body.error.details[0].path).toBe('assetCode');
    expect(await EquipmentUnit.countDocuments({ assetCode: unit.assetCode })).toBe(1);
  });

  it('validates unit input', async () => {
    const url = `/vendor/equipment/${equipment.id}/units`;
    for (const body of [
      {},
      { assetCode: 'X' },
      { assetCode: 'has space' },
      { assetCode: '../etc' },
      { assetCode: 'OK-CODE-1', conditionGrade: 'mint' },
      { assetCode: 'OK-CODE-2', acquiredOn: '2999-01-01' },
      { assetCode: 'OK-CODE-3', acquiredOn: '01/02/2024' },
      { assetCode: 'OK-CODE-4', status: 'maintenance' },
    ]) {
      expect((await vendor.post(url, body)).status, JSON.stringify(body)).toBe(422);
    }
  });

  it('answers 404 for units of missing equipment', async () => {
    const res = await vendor.post('/vendor/equipment/64b000000000000000000000/units', {
      assetCode: 'GHOST-1',
    });
    expect(res.status).toBe(404);
    expect((await vendor.get('/vendor/equipment/64b000000000000000000000/units')).status).toBe(404);
  });
});

describe('listing and viewing units', () => {
  it('lists units of one equipment item, optionally by status', async () => {
    const category = await makeCategory(vendor);
    const item = await makeEquipment(vendor, category.id);
    const a = await makeUnit(vendor, item.id, { assetCode: unique('B').toUpperCase() });
    const b = await makeUnit(vendor, item.id, { assetCode: unique('A').toUpperCase() });
    await vendor.post(`/vendor/units/${b.id}/status`, { status: 'maintenance' });

    const all = await expectStatus(vendor.get(`/vendor/equipment/${item.id}/units`), 200);
    expect(all.body.items.map((u) => u.id).sort()).toEqual([a.id, b.id].sort());

    const inMaintenance = await vendor.get(`/vendor/equipment/${item.id}/units?status=maintenance`);
    expect(inMaintenance.body.items.map((u) => u.id)).toEqual([b.id]);

    const detail = await expectStatus(vendor.get(`/vendor/units/${a.id}`), 200);
    expect(detail.body.unit.assetCode).toBe(a.assetCode);
  });

  it('answers 404 / 422 for missing and malformed unit ids', async () => {
    expect((await vendor.get('/vendor/units/64b000000000000000000000')).status).toBe(404);
    expect((await vendor.get('/vendor/units/abc')).status).toBe(422);
  });
});

describe('editing units', () => {
  it('updates details but never the status', async () => {
    const unit = await makeUnit(vendor, equipment.id);
    const res = await expectStatus(
      vendor.patch(`/vendor/units/${unit.id}`, {
        conditionGrade: 'fair',
        conditionNotes: 'Shutter count 120k',
        serialNumber: 'NEW-SN',
        acquiredOn: null,
      }),
      200,
    );
    expect(res.body.unit).toMatchObject({
      conditionGrade: 'fair',
      conditionNotes: 'Shutter count 120k',
      serialNumber: 'NEW-SN',
      acquiredOn: null,
      status: 'available',
    });

    const statusViaEdit = await vendor.patch(`/vendor/units/${unit.id}`, { status: 'retired' });
    expect(statusViaEdit.status).toBe(422);
  });

  it('rejects changing an asset code to one already in use', async () => {
    const first = await makeUnit(vendor, equipment.id);
    const second = await makeUnit(vendor, equipment.id);
    const res = await vendor.patch(`/vendor/units/${second.id}`, { assetCode: first.assetCode });
    expect(res.status).toBe(409);
  });
});

describe('operational status', () => {
  it('follows the allowed transitions and keeps equipment counts in sync', async () => {
    const category = await makeCategory(vendor);
    const item = await makeEquipment(vendor, category.id);
    const unit = await makeUnit(vendor, item.id);
    await makeUnit(vendor, item.id);
    expect(await counts(item.id)).toEqual({ available: 2, maintenance: 0, retired: 0, lost: 0 });

    const toMaintenance = await expectStatus(
      vendor.post(`/vendor/units/${unit.id}/status`, { status: 'maintenance' }),
      200,
    );
    expect(toMaintenance.body.unit).toMatchObject({
      status: 'maintenance',
      allowedTransitions: ['available', 'retired'],
    });
    expect(await counts(item.id)).toEqual({ available: 1, maintenance: 1, retired: 0, lost: 0 });

    await expectStatus(
      vendor.post(`/vendor/units/${unit.id}/status`, { status: 'available' }),
      200,
    );
    const retired = await expectStatus(
      vendor.post(`/vendor/units/${unit.id}/status`, { status: 'retired' }),
      200,
    );
    expect(retired.body.unit.retiredAt).not.toBeNull();
    expect(retired.body.unit.allowedTransitions).toEqual([]);
    expect(await counts(item.id)).toEqual({ available: 1, maintenance: 0, retired: 1, lost: 0 });
  });

  it('rejects invalid transitions', async () => {
    const unit = await makeUnit(vendor, equipment.id);

    const same = await vendor.post(`/vendor/units/${unit.id}/status`, { status: 'available' });
    expect(same.status).toBe(409);
    expect(same.body.error.code).toBe('INVALID_STATUS_TRANSITION');

    const bogus = await vendor.post(`/vendor/units/${unit.id}/status`, { status: 'reserved' });
    expect(bogus.status).toBe(422);

    await vendor.post(`/vendor/units/${unit.id}/status`, { status: 'retired' });
    for (const status of ['available', 'maintenance']) {
      const res = await vendor.post(`/vendor/units/${unit.id}/status`, { status });
      expect(res.status).toBe(409);
      expect(res.body.error.message).toMatch(/cannot return to service/);
    }
  });

  it('keeps retired units read-only except for notes', async () => {
    const unit = await makeUnit(vendor, equipment.id);
    await vendor.post(`/vendor/units/${unit.id}/status`, { status: 'retired' });

    const notes = await vendor.patch(`/vendor/units/${unit.id}`, {
      internalNotes: 'Sold for parts',
      conditionNotes: 'Sensor damaged',
    });
    expect(notes.status).toBe(200);

    for (const body of [{ conditionGrade: 'good' }, { assetCode: unique('RE').toUpperCase() }]) {
      const res = await vendor.patch(`/vendor/units/${unit.id}`, body);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('UNIT_RETIRED');
    }
    expect((await vendor.get(`/vendor/units/${unit.id}`)).body.unit.status).toBe('retired');
  });

  it('has no endpoint to delete units', async () => {
    const unit = await makeUnit(vendor, equipment.id);
    const res = await vendor.delete(`/vendor/units/${unit.id}`);
    expect(res.status).toBe(404);
    expect(await EquipmentUnit.exists({ _id: unit.id })).toBeTruthy();
  });
});
