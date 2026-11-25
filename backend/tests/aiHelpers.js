import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect } from 'vitest';
import { createApp } from '../src/app.js';
import { createProviders } from '../src/modules/automation/providers.js';
import { createReservationService } from '../src/modules/reservations/reservations.service.js';
import { createExtensionService } from '../src/modules/operations/extension.service.js';
import { createFinanceService } from '../src/modules/operations/finance.service.js';
import { createToolContext } from '../src/modules/ai/tools.js';
import { User } from '../src/modules/users/user.model.js';
import { createUser } from '../src/modules/users/users.service.js';
import { testEnv } from './helpers.js';
import {
  client,
  expectStatus,
  makeCategory,
  makeEquipment,
  makeUnit,
  unique,
} from './inventoryHelpers.js';

const PASSWORD = 'correct horse battery staple';

/**
 * App with capture notification providers and the given AI provider. A
 * "switchable" provider lets one app instance run many scripted scenarios.
 */
export async function createAiApp({ aiProvider, vendorAiProviders, env: overrides = {} } = {}) {
  const uploadDir = await mkdtemp(path.join(os.tmpdir(), 'rentflow-ai-'));
  const env = testEnv({
    UPLOAD_DIR: uploadDir,
    EMAIL_PROVIDER: 'capture',
    WHATSAPP_PROVIDER: 'capture',
    AI_PROVIDER: 'mock',
    AI_USER_REQUESTS_PER_MINUTE: '120',
    AI_USER_REQUESTS_PER_DAY: '10000',
    AI_VENDOR_TEXT_PER_MINUTE: '100',
    AI_VENDOR_IMAGE_PER_MINUTE: '60',
    ...overrides,
  });
  const app = createApp(env, {
    providers: createProviders(env),
    ...(aiProvider && { aiProvider }),
    ...(vendorAiProviders && { vendorAiProviders }),
  });
  return { app, env, cleanup: () => rm(uploadDir, { recursive: true, force: true }) };
}

/** A provider whose behaviour each test replaces (`switchable.use(provider)`). */
export function switchableProvider() {
  const holder = {
    kind: 'mock',
    model: 'switchable-test',
    current: null,
    use(provider) {
      holder.current = provider;
      return provider;
    },
    describe: () => ({ provider: 'mock', model: 'switchable-test', state: 'mock', detail: 'test' }),
    generate: (request) => holder.current.generate(request),
  };
  return holder;
}

/** Signs a user in; returns the API client and the user document. */
export async function signInAs(app, role, name = `Test ${role}`) {
  const email = `${unique(role)}@example.test`;
  await createUser({ email, fullName: name, password: PASSWORD }, role);
  const api = client(app);
  await expectStatus(api.post('/auth/login', { email, password: PASSWORD, portal: role }), 200);
  const user = await User.findOne({ email });
  return { api, user, email };
}

/**
 * A small realistic catalogue (each call creates its own uniquely named
 * categories and items). Returns the created equipment keyed by role.
 */
export async function seedCatalog(vendor, { units = 1 } = {}) {
  const cameras = await makeCategory(vendor, { name: unique('Cameras') });
  const audio = await makeCategory(vendor, { name: unique('Audio') });
  const support = await makeCategory(vendor, { name: unique('Camera Support') });
  const make = async (category, overrides, count = units) => {
    const equipment = await makeEquipment(vendor, category.id, overrides);
    for (let i = 0; i < count; i += 1) await makeUnit(vendor, equipment.id);
    return equipment;
  };
  const tag = unique('x').slice(-6);
  const items = {
    camera: await make(cameras, {
      name: `Alpha Camera ${tag}`,
      brand: 'Sony',
      model: `A7-${tag}`,
      description: 'Full-frame mirrorless camera for weddings and events.',
      specifications: [
        { key: 'Sensor', value: '33 MP full-frame' },
        { key: 'Mount', value: 'Sony E' },
        { key: 'Video', value: '4K 60p' },
      ],
      includedAccessories: ['Battery', 'Charger', 'Strap'],
      pricing: { dailyRate: 6500, hourlyRate: 1200, securityDeposit: 50000 },
    }),
    budgetCamera: await make(cameras, {
      name: `Beta Camera ${tag}`,
      brand: 'Canon',
      model: `R50-${tag}`,
      description: 'Lightweight camera for beginners.',
      specifications: [
        { key: 'Sensor', value: '24 MP APS-C' },
        { key: 'Mount', value: 'Canon RF' },
      ],
      includedAccessories: ['Battery'],
      pricing: { dailyRate: 3000, hourlyRate: null, securityDeposit: 20000 },
    }),
    microphone: await make(audio, {
      name: `Wireless Microphone ${tag}`,
      brand: 'Rode',
      model: `WGII-${tag}`,
      description: 'Dual wireless microphone kit for interviews and podcasts.',
      specifications: [{ key: 'Range', value: '200 m' }],
      includedAccessories: ['Charging case'],
      pricing: { dailyRate: 2000, hourlyRate: null, securityDeposit: 10000 },
    }),
    tripod: await make(support, {
      name: `Video Tripod ${tag}`,
      brand: 'Manfrotto',
      model: `MVK-${tag}`,
      description: 'Fluid head video tripod.',
      specifications: [{ key: 'Max load', value: '8 kg' }],
      includedAccessories: [],
      pricing: { dailyRate: 1500, hourlyRate: null, securityDeposit: 8000 },
    }),
    memoryCard: await make(support, {
      name: `SD Memory Card ${tag}`,
      brand: 'SanDisk',
      model: `128-${tag}`,
      description: 'High-speed SD memory card for 4K video.',
      specifications: [{ key: 'Capacity', value: '128 GB' }],
      includedAccessories: [],
      pricing: { dailyRate: 300, hourlyRate: null, securityDeposit: 1000 },
    }),
    light: await make(support, {
      name: `LED Panel Light ${tag}`,
      brand: 'Godox',
      model: `LED-${tag}`,
      description: 'Bi-colour LED light panel.',
      specifications: [],
      includedAccessories: ['Power adapter'],
      pricing: { dailyRate: 1800, hourlyRate: null, securityDeposit: 9000 },
    }),
  };
  return { tag, categories: { cameras, audio, support }, items };
}

/** Tool context for direct tool tests (same services the API uses). */
export function toolContext(app, user, env) {
  return createToolContext({
    user,
    services: {
      reservations: createReservationService({ holdMinutes: env.RESERVATION_HOLD_MINUTES }),
      extensions: createExtensionService(),
      finance: createFinanceService(),
    },
    storage: { urlFor: (key) => `/uploads/${key}` },
    holdMinutes: env.RESERVATION_HOLD_MINUTES,
  });
}

/** Starts a conversation and sends one message; returns the response. */
export async function ask(api, text, context, conversationId) {
  let id = conversationId;
  if (!id) {
    id = (await expectStatus(api.post('/customer/ai/conversations', {}), 201)).body.conversation.id;
  }
  const res = await api.post(`/customer/ai/conversations/${id}/messages`, {
    text,
    ...(context && { context }),
  });
  return Object.assign(res, { conversationId: id });
}

export const answerOf = (res) => {
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.messages[1];
};

/** respond-call result for scripted providers. */
export const respondWith = (args) => ({ calls: [{ id: 'r1', name: 'respond', args }] });
export const callTool = (name, args, id = `${name}-1`) => ({ calls: [{ id, name, args }] });
