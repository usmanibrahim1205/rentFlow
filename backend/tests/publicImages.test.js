/**
 * Phase 10D (DID-10A-01): public equipment photos are decoded and re-encoded
 * without metadata; type, size limits, validation, generated names and
 * authorization are unchanged.
 */
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import request from 'supertest';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MAX_EDGE, sanitizePublicImage } from '../src/storage/publicImage.js';
import { connectTestDatabase, dropTestDatabase } from './helpers.js';
import {
  createInventoryApp,
  expectStatus,
  FAKE_PNG,
  makeCategory,
  makeEquipment,
  signedIn,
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

const MARKERS = ['SECRET-SERIAL-99812', 'Shop Owner Home', 'GPS 31.5204N'];

/** A photo carrying camera/owner/GPS EXIF and orientation 6 (rotate 90°). */
function photoWithMetadata(format = 'jpeg', { width = 120, height = 80 } = {}) {
  return sharp({ create: { width, height, channels: 3, background: '#a05030' } })
    .withExif({
      IFD0: {
        Make: 'Synthetic',
        Model: MARKERS[0],
        Artist: MARKERS[1],
        ImageDescription: MARKERS[2],
      },
      IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '31/1 31/1 0/1' },
    })
    .withMetadata({ orientation: 6 })
    [format]()
    .toBuffer();
}

async function uploadAndFetch(buffer, name, type) {
  const equipment = await makeEquipment(vendor, category.id);
  const res = await expectStatus(
    vendor.upload(`/vendor/equipment/${equipment.id}/images`, buffer, name, type),
    201,
  );
  const url = res.body.equipment.images.at(-1).url;
  const served = await request(app).get(url);
  expect(served.status).toBe(200);
  return { url, body: served.body, headers: served.headers };
}

describe('public equipment photos are stored without metadata', () => {
  it('strips EXIF (camera serial, owner, GPS) from JPEG and applies the orientation', async () => {
    const input = await photoWithMetadata('jpeg');
    expect((await sharp(input).metadata()).exif).toBeDefined();
    for (const marker of MARKERS) expect(input.includes(Buffer.from(marker))).toBe(true);

    const { url, body, headers } = await uploadAndFetch(input, 'IMG_0001.jpg', 'image/jpeg');
    expect(url).toMatch(/\.jpg$/);
    expect(headers['content-type']).toBe('image/jpeg');
    for (const marker of MARKERS) expect(body.includes(Buffer.from(marker))).toBe(false);
    const meta = await sharp(body).metadata();
    expect(meta.exif).toBeUndefined();
    expect(meta.icc).toBeUndefined();
    expect(meta.xmp).toBeUndefined();
    expect(meta.orientation).toBeUndefined();
    // Orientation 6 means "rotate 90°": the stored pixels are upright (80 × 120).
    expect([meta.width, meta.height]).toEqual([80, 120]);
  });

  it('keeps the format for PNG and WebP and strips their metadata too', async () => {
    for (const [format, ext, type] of [
      ['png', 'png', 'image/png'],
      ['webp', 'webp', 'image/webp'],
    ]) {
      const input = await photoWithMetadata(format);
      const { url, body } = await uploadAndFetch(input, `p.${ext}`, type);
      expect(url).toMatch(new RegExp(`\\.${ext}$`));
      const meta = await sharp(body).metadata();
      expect(meta.format).toBe(format);
      expect(meta.exif, format).toBeUndefined();
      for (const marker of MARKERS) expect(body.includes(Buffer.from(marker))).toBe(false);
    }
  });

  it('keeps catalogue quality: dimensions preserved, only very large photos downscaled', async () => {
    const normal = await sanitizePublicImage({
      buffer: await sharp({
        create: { width: 1600, height: 1200, channels: 3, background: '#888' },
      })
        .jpeg()
        .toBuffer(),
      extension: 'jpg',
      contentType: 'image/jpeg',
    });
    expect([normal.width, normal.height]).toEqual([1600, 1200]);

    const huge = await sanitizePublicImage({
      buffer: await sharp({
        create: { width: 6000, height: 4000, channels: 3, background: '#888' },
      })
        .jpeg()
        .toBuffer(),
      extension: 'jpg',
      contentType: 'image/jpeg',
    });
    expect(Math.max(huge.width, huge.height)).toBe(MAX_EDGE);
    expect(huge.width / huge.height).toBeCloseTo(1.5, 2);
  });

  it('refuses undecodable files and decompression bombs, storing nothing', async () => {
    const equipment = await makeEquipment(vendor, category.id);
    const url = `/vendor/equipment/${equipment.id}/images`;
    const before = await filesOnDisk();

    const fake = await vendor.upload(url, FAKE_PNG, 'x.png', 'image/png');
    expect(fake.status).toBe(422);
    expect(fake.body.error.code).toBe('INVALID_IMAGE');

    // 8000 × 8000 = 64 megapixels: tiny on disk (one colour) but over the 40 MP bound.
    const bomb = await sharp({
      create: { width: 8000, height: 8000, channels: 3, background: '#000' },
    })
      .png({ compressionLevel: 9 })
      .toBuffer();
    expect(bomb.length).toBeLessThan(5 * 1024 * 1024);
    const refused = await vendor.upload(url, bomb, 'bomb.png', 'image/png');
    expect(refused.status).toBe(422);
    expect(refused.body.error.code).toBe('INVALID_IMAGE');

    expect(await filesOnDisk()).toEqual(before);
    const detail = await vendor.get(`/vendor/equipment/${equipment.id}`);
    expect(detail.body.equipment.images).toHaveLength(0);
  });

  it('still enforces the type check, size limit and vendor-only access', async () => {
    const equipment = await makeEquipment(vendor, category.id);
    const url = `/vendor/equipment/${equipment.id}/images`;
    const gif = await vendor.upload(url, Buffer.from('GIF89a......'), 'a.gif', 'image/gif');
    expect(gif.status).toBe(415);
    const big = Buffer.concat([await photoWithMetadata('jpeg'), Buffer.alloc(5 * 1024 * 1024)]);
    expect((await vendor.upload(url, big, 'big.jpg', 'image/jpeg')).status).toBe(413);
    const customer = await signedIn(app, 'customer');
    const asCustomer = await customer.upload(
      url,
      await photoWithMetadata('jpeg'),
      'c.jpg',
      'image/jpeg',
    );
    expect(asCustomer.status).toBe(403);
  });

  it('the file on disk is exactly the served (re-encoded) file', async () => {
    const { url, body } = await uploadAndFetch(
      await photoWithMetadata('jpeg'),
      'a.jpg',
      'image/jpeg',
    );
    const onDisk = await readFile(path.join(uploadDir, 'equipment', path.basename(url)));
    expect(Buffer.compare(onDisk, body)).toBe(0);
  });
});
