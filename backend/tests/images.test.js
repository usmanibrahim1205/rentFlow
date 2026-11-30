import { readdir } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connectTestDatabase, dropTestDatabase } from './helpers.js';
import {
  createInventoryApp,
  expectStatus,
  JPEG,
  makeCategory,
  makeEquipment,
  PNG,
  signedIn,
  WEBP,
} from './inventoryHelpers.js';

let app;
let uploadDir;
let cleanup;
let vendor;
let category;

beforeAll(async () => {
  await connectTestDatabase();
  ({ app, uploadDir, cleanup } = await createInventoryApp());
  vendor = await signedIn(app, 'vendor');
  category = await makeCategory(vendor);
});
afterAll(async () => {
  await dropTestDatabase();
  await cleanup();
});

const filesOnDisk = async () =>
  (await readdir(path.join(uploadDir, 'equipment')).catch(() => [])).sort();

describe('uploading images', () => {
  it('accepts JPEG, PNG and WebP, stores files under generated names and serves them', async () => {
    const equipment = await makeEquipment(vendor, category.id);
    const url = `/vendor/equipment/${equipment.id}/images`;

    await expectStatus(vendor.upload(url, JPEG, 'a.jpg', 'image/jpeg'), 201);
    await expectStatus(vendor.upload(url, PNG, '../../evil name.png', 'image/png'), 201);
    const res = await expectStatus(vendor.upload(url, WEBP, 'c.webp', 'image/webp'), 201);

    const { images } = res.body.equipment;
    expect(images).toHaveLength(3);
    expect(images.map((i) => i.isPrimary)).toEqual([true, false, false]);
    for (const image of images) {
      // Server-generated name; nothing from the client filename survives.
      expect(image.url).toMatch(/^\/uploads\/equipment\/[0-9a-f-]{36}\.(jpg|png|webp)$/);
      expect(image.url).not.toMatch(/evil|\.\./);
    }
    expect(images.map((i) => i.url.split('.').pop())).toEqual(['jpg', 'png', 'webp']);

    const served = await request(app).get(images[1].url);
    expect(served.status).toBe(200);
    expect(served.headers['content-type']).toBe('image/png');
    expect(served.headers['x-content-type-options']).toBe('nosniff');
    expect(served.headers['cross-origin-resource-policy']).toBe('same-site');
    // Phase 10D (DID-10A-01): the stored file is a re-encoded copy, not the uploaded
    // bytes — the same format and dimensions, a real decodable image, no metadata.
    const meta = await sharp(served.body).metadata();
    expect(meta).toMatchObject({ format: 'png', width: 8, height: 6 });
    expect(meta.exif).toBeUndefined();
  });

  it('decides the type from the file contents, not the declared type', async () => {
    const equipment = await makeEquipment(vendor, category.id);
    const url = `/vendor/equipment/${equipment.id}/images`;
    const before = await filesOnDisk();

    const svg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
    );
    for (const [buffer, name, type] of [
      [svg, 'logo.svg', 'image/svg+xml'],
      [svg, 'fake.png', 'image/png'],
      [Buffer.from('GIF89a......'), 'anim.gif', 'image/gif'],
      [Buffer.from('MZ executable'), 'photo.jpg', 'image/jpeg'],
    ]) {
      const res = await vendor.upload(url, buffer, name, type);
      expect(res.status, name).toBe(415);
      expect(res.body.error.code).toBe('UNSUPPORTED_MEDIA_TYPE');
    }
    expect(await filesOnDisk()).toEqual(before);
  });

  it('rejects files over 5 MB', async () => {
    const equipment = await makeEquipment(vendor, category.id);
    const big = Buffer.concat([PNG, Buffer.alloc(5 * 1024 * 1024)]);
    const res = await vendor.upload(`/vendor/equipment/${equipment.id}/images`, big);
    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe('FILE_TOO_LARGE');
  });

  it('requires exactly one file in the "image" field', async () => {
    const equipment = await makeEquipment(vendor, category.id);
    const url = `/api/v1/vendor/equipment/${equipment.id}/images`;
    const token = (await vendor.get('/auth/csrf')).body.csrfToken;

    const none = await vendor.agent.post(url).set('X-CSRF-Token', token).field('note', 'x');
    expect(none.status).toBe(400);

    const json = await vendor.agent.post(url).set('X-CSRF-Token', token).send({ image: 'data' });
    expect(json.status).toBe(422);

    const wrongField = await vendor.agent
      .post(url)
      .set('X-CSRF-Token', token)
      .attach('file', PNG, 'a.png');
    expect(wrongField.status).toBe(400);

    const two = await vendor.agent
      .post(url)
      .set('X-CSRF-Token', token)
      .attach('image', PNG, 'a.png')
      .attach('image', PNG, 'b.png');
    expect(two.status).toBe(400);
  });

  it('limits the number of images per equipment', async () => {
    const equipment = await makeEquipment(vendor, category.id);
    const url = `/vendor/equipment/${equipment.id}/images`;
    for (let i = 0; i < 8; i += 1) await expectStatus(vendor.upload(url, PNG), 201);
    const before = await filesOnDisk();

    const res = await vendor.upload(url, PNG);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('TOO_MANY_IMAGES');
    expect(await filesOnDisk()).toEqual(before); // the rejected file was cleaned up
  });

  it('needs an existing equipment item, a vendor and a CSRF token', async () => {
    expect(
      (await vendor.upload('/vendor/equipment/64b000000000000000000000/images', PNG)).status,
    ).toBe(404);

    const customer = await signedIn(app, 'customer');
    const equipment = await makeEquipment(vendor, category.id);
    expect((await customer.upload(`/vendor/equipment/${equipment.id}/images`, PNG)).status).toBe(
      403,
    );

    const noToken = await vendor.agent
      .post(`/api/v1/vendor/equipment/${equipment.id}/images`)
      .attach('image', PNG, 'a.png');
    expect(noToken.status).toBe(403);
  });
});

describe('managing images', () => {
  it('selects a primary image and removes images (and their files)', async () => {
    const equipment = await makeEquipment(vendor, category.id);
    const url = `/vendor/equipment/${equipment.id}/images`;
    await vendor.upload(url, JPEG, 'a.jpg');
    const uploaded = (await vendor.upload(url, PNG, 'b.png')).body.equipment.images;
    const [first, second] = uploaded;

    const primary = await expectStatus(vendor.post(`${url}/${second.id}/primary`), 200);
    expect(primary.body.equipment.images.map((i) => [i.id, i.isPrimary])).toEqual([
      [second.id, true],
      [first.id, false],
    ]);

    const fileName = second.url.split('/').pop();
    expect(await filesOnDisk()).toContain(fileName);

    const removed = await expectStatus(vendor.delete(`${url}/${second.id}`), 200);
    expect(removed.body.equipment.images.map((i) => [i.id, i.isPrimary])).toEqual([
      [first.id, true],
    ]);
    expect(await filesOnDisk()).not.toContain(fileName);
    expect((await request(app).get(second.url)).status).toBe(404);
  });

  it('cannot touch an image through another equipment item', async () => {
    const owner = await makeEquipment(vendor, category.id);
    const other = await makeEquipment(vendor, category.id);
    const image = (await vendor.upload(`/vendor/equipment/${owner.id}/images`, PNG)).body.equipment
      .images[0];

    const viaOther = `/vendor/equipment/${other.id}/images/${image.id}`;
    expect((await vendor.delete(viaOther)).status).toBe(404);
    expect((await vendor.post(`${viaOther}/primary`)).status).toBe(404);

    const ownerNow = await vendor.get(`/vendor/equipment/${owner.id}`);
    expect(ownerNow.body.equipment.images.map((i) => i.id)).toEqual([image.id]);
  });

  it('validates image ids', async () => {
    const equipment = await makeEquipment(vendor, category.id);
    expect(
      (await vendor.delete(`/vendor/equipment/${equipment.id}/images/..%2F..%2Fapp.js`)).status,
    ).toBe(422);
    expect(
      (await vendor.delete(`/vendor/equipment/${equipment.id}/images/64b000000000000000000000`))
        .status,
    ).toBe(404);
  });

  it('does not serve anything outside the upload directory', async () => {
    for (const path of [
      '/uploads/equipment/../../package.json',
      '/uploads/equipment/%2e%2e%2f%2e%2e%2fpackage.json',
      '/uploads/equipment/.env',
      '/uploads/equipment/',
    ]) {
      const res = await request(app).get(path);
      expect([403, 404], path).toContain(res.status);
      expect(res.text ?? '').not.toMatch(/"dependencies"|JWT_SECRET/);
    }
  });
});
