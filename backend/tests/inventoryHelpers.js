import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import request from 'supertest';
import { expect } from 'vitest';
import { createApp } from '../src/app.js';
import { createUser } from '../src/modules/users/users.service.js';
import { testEnv } from './helpers.js';

const PASSWORD = 'inventory test password';
let counter = 0;
export const unique = (prefix) => `${prefix}-${Date.now().toString(36)}-${++counter}`;

/** App with image uploads going to a throwaway temp directory. */
export async function createInventoryApp() {
  const uploadDir = await mkdtemp(path.join(os.tmpdir(), 'rentflow-uploads-'));
  const app = createApp(testEnv({ UPLOAD_DIR: uploadDir }));
  return { app, uploadDir, cleanup: () => rm(uploadDir, { recursive: true, force: true }) };
}

/**
 * Small API client over a supertest agent: keeps cookies, adds the CSRF
 * header to state-changing requests, and prefixes /api/v1.
 */
export function client(app) {
  const agent = request.agent(app);
  const token = async () => (await agent.get('/api/v1/auth/csrf')).body.csrfToken;
  // The token must be fetched BEFORE the request is created: the agent attaches
  // its cookies (including the CSRF nonce cookie) at creation time.
  const unsafe =
    (method) =>
    async (url, body, headers = {}) => {
      const csrf = await token();
      return agent[method](`/api/v1${url}`)
        .set({ ...headers, 'X-CSRF-Token': csrf })
        .send(body);
    };

  return {
    agent,
    get: (url) => agent.get(`/api/v1${url}`),
    post: unsafe('post'),
    patch: unsafe('patch'),
    put: unsafe('put'),
    delete: unsafe('delete'),
    upload: async (
      url,
      buffer,
      filename = 'photo.png',
      contentType = 'image/png',
      headers = {},
    ) => {
      const csrf = await token();
      return agent
        .post(`/api/v1${url}`)
        .set({ ...headers, 'X-CSRF-Token': csrf })
        .attach('image', buffer, { filename, contentType });
    },
  };
}

export async function signedIn(app, role) {
  const email = `${unique(role)}@example.test`;
  await createUser({ email, fullName: `Test ${role}`, password: PASSWORD }, role);
  const api = client(app);
  const res = await api.post('/auth/login', { email, password: PASSWORD, portal: role });
  expect(res.status).toBe(200);
  return api;
}

export async function expectStatus(pending, status) {
  const res = await pending;
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  return res;
}

// ---- fixtures --------------------------------------------------------------

export async function makeCategory(vendor, overrides = {}) {
  const res = await expectStatus(
    vendor.post('/vendor/categories', { name: unique('Cameras'), ...overrides }),
    201,
  );
  return res.body.category;
}

export function equipmentInput(categoryId, overrides = {}) {
  return {
    name: unique('Sony A7 IV'),
    category: categoryId,
    brand: 'Sony',
    model: 'ILCE-7M4',
    description: 'Full-frame mirrorless camera.',
    specifications: [
      { key: 'Sensor', value: '33 MP full-frame' },
      { key: 'Mount', value: 'Sony E' },
    ],
    includedAccessories: ['Battery', 'Charger'],
    pricing: { dailyRate: 6500, hourlyRate: 1200, securityDeposit: 50000 },
    ...overrides,
  };
}

export async function makeEquipment(vendor, categoryId, overrides = {}) {
  const res = await expectStatus(
    vendor.post('/vendor/equipment', equipmentInput(categoryId, overrides)),
    201,
  );
  return res.body.equipment;
}

export async function makeUnit(vendor, equipmentId, overrides = {}) {
  const res = await expectStatus(
    vendor.post(`/vendor/equipment/${equipmentId}/units`, {
      assetCode: unique('CAM').toUpperCase(),
      ...overrides,
    }),
    201,
  );
  return res.body.unit;
}

// Small REAL images. Since Phase 10D public equipment photos are decoded and
// re-encoded (metadata stripped), so a file must be a genuine image, not just
// carry the right magic bytes. Private evidence is still stored as uploaded.
const tiny = (format) =>
  sharp({ create: { width: 8, height: 6, channels: 3, background: '#7a8c9e' } })
    [format]()
    .toBuffer();
export const PNG = await tiny('png');
export const JPEG = await tiny('jpeg');
export const WEBP = await tiny('webp');
// Passes the magic-byte check but is not a decodable image.
export const FAKE_PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(64, 1),
]);
