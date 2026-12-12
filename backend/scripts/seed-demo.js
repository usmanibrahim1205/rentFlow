/**
 * SYNTHETIC DEMONSTRATION DATA for a dedicated local demo database (Phase 10D).
 *
 *   npm run demo:seed -w backend                       (uses backend/.env.demo)
 *   npm run demo:seed -w backend -- --reset --confirm-database rentflow_demo
 *
 * A fictional camera, photography and event-equipment rental shop in Lahore.
 * Every person, email (@rentflow.test), asset code and figure is invented.
 *
 * Consequential records go through the real API in-process (the same validation,
 * pricing, allocation, lifecycle, ledger and automation rules as the app). Two
 * documented "time travel" steps make the data look lived-in without waiting:
 *   1. a few bookings are moved to start now / in the past before checkout (the
 *      technique the test suite uses), so rentals can be active, overdue or done;
 *   2. the catalogue and accounts, then each HISTORICAL rental with all of its
 *      records (ledger, inspections, events), are shifted back in time as a
 *      whole by one offset, so analytics have weeks of history.
 * The read-only integrity audit runs at the end; the seed fails on any
 * inconsistency. Dates are relative to "now", so the demo never goes stale —
 * reseed (with --reset) to refresh it.
 *
 * Safeguards:
 *   - refuses NODE_ENV=production and non-local MongoDB hosts;
 *   - the database name must contain "demo", and it must be EMPTY (or already
 *     carry this seed's marker document when --reset is used);
 *   - --reset drops the demo database and the demo upload folders only after
 *     --confirm-database repeats the exact database name, and only if the
 *     marker proves it is a demo database; UPLOAD_DIR must contain "demo" too;
 *   - notifications are CAPTURED only (EMAIL_PROVIDER capture|disabled,
 *     WHATSAPP_PROVIDER capture|disabled, DELIVERY_OWNER=express); AI is not called;
 *   - no password is committed: DEMO_PASSWORD (≥ 12 characters) is read from the
 *     environment, or a random one is generated, printed once and saved to
 *     backend/.demo-credentials.local (git-ignored).
 * Product pictures are generated, labelled ILLUSTRATIONS — not photographs of
 * real inventory.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import mongoose from 'mongoose';
import { productImage } from './demo-images.js';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { connectDatabase, disconnectDatabase } from '../src/config/database.js';
import { loadEnv } from '../src/config/env.js';
import { runAutomationCycle } from '../src/modules/automation/runner.js';
import { runIntegrityAudit } from '../src/modules/integrity/integrityAudit.js';
import { Reservation } from '../src/modules/reservations/reservation.model.js';
import { createUser } from '../src/modules/users/users.service.js';

const SEED_VERSION = 'phase-10d-1';
const MARKER = 'demo_dataset';
const CREDENTIALS_FILE = fileURLToPath(new URL('../.demo-credentials.local', import.meta.url));
let DEMO_PASSWORD;
const VENDOR = { email: 'demo.vendor@rentflow.test', fullName: 'Hamza Qureshi' };
const CUSTOMERS = [
  { key: 'ayesha', email: 'ayesha@rentflow.test', fullName: 'Ayesha Khan' },
  { key: 'bilal', email: 'bilal@rentflow.test', fullName: 'Bilal Ahmed' },
  { key: 'sana', email: 'sana@rentflow.test', fullName: 'Sana Malik' },
  { key: 'omar', email: 'omar@rentflow.test', fullName: 'Omar Farooq' },
  { key: 'zara', email: 'zara@rentflow.test', fullName: 'Zara Hussain' },
];
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

function fail(message) {
  console.error(`seed-demo: ${message}`);
  process.exit(1);
}

const isLocal = (uri) =>
  !uri.startsWith('mongodb+srv://') &&
  uri
    .replace(/^mongodb:\/\//, '')
    .split('/')[0]
    .split('@')
    .pop()
    .split(',')
    .every((h) => LOCAL_HOSTS.has(h.replace(/:\d+$/, '')));

// ---- API client (cookies + CSRF), like the test harness ----------------------
function client(app) {
  const agent = request.agent(app);
  const csrf = async () => (await agent.get('/api/v1/auth/csrf')).body.csrfToken;
  const send =
    (method) =>
    async (url, body, headers = {}) => {
      const token = await csrf();
      const res = await agent[method](`/api/v1${url}`)
        .set({ ...headers, 'X-CSRF-Token': token })
        .send(body);
      if (res.status >= 400) {
        throw new Error(
          `${method.toUpperCase()} ${url} → ${res.status} ${JSON.stringify(res.body)}`,
        );
      }
      return res.body;
    };
  return {
    get: async (url) => (await agent.get(`/api/v1${url}`)).body,
    post: send('post'),
    upload: async (url, buffer, filename) => {
      const token = await csrf();
      const res = await agent
        .post(`/api/v1${url}`)
        .set({ 'X-CSRF-Token': token })
        .attach('image', buffer, { filename, contentType: 'image/jpeg' });
      if (res.status >= 400) throw new Error(`upload ${url} → ${res.status}`);
      return res.body;
    },
  };
}

async function signIn(app, email, portal) {
  const api = client(app);
  await api.post('/auth/login', { email, password: DEMO_PASSWORD, portal });
  return api;
}

// ---- catalogue ------------------------------------------------------------------
const CATALOGUE = [
  {
    category: 'Cinema cameras',
    description: 'Full-frame and Super 35 cameras for film, commercials and documentaries.',
    items: [
      {
        name: 'Sony FX3 Cinema Line',
        brand: 'Sony',
        model: 'ILME-FX3',
        shape: 'camera',
        tone: '#e9e7e1',
        units: 3,
        description:
          'Compact full-frame cinema camera with 4K 120p, S-Cinetone and dual base ISO. Ideal for run-and-gun and gimbal work.',
        specs: [
          ['Sensor', '12.1 MP full-frame'],
          ['Recording', '4K up to 120p, 10-bit 4:2:2'],
          ['Mount', 'Sony E'],
          ['Media', 'CFexpress Type A / SD'],
        ],
        accessories: ['Battery ×2', 'Charger', 'XLR top handle', '128 GB card'],
        pricing: { dailyRate: 9000, hourlyRate: 1500, securityDeposit: 80000 },
      },
      {
        name: 'Canon EOS R5 C',
        brand: 'Canon',
        model: 'R5 C',
        shape: 'camera',
        tone: '#e4e6e8',
        units: 2,
        description: '8K cinema and 45 MP stills in one body, with internal Cinema RAW Light.',
        specs: [
          ['Sensor', '45 MP full-frame'],
          ['Recording', '8K 30p RAW, 4K 120p'],
          ['Mount', 'Canon RF'],
        ],
        accessories: ['Battery ×2', 'Charger', '256 GB card'],
        pricing: { dailyRate: 11000, hourlyRate: 1800, securityDeposit: 100000 },
      },
    ],
  },
  {
    category: 'Lenses',
    description: 'Prime and zoom lenses for Sony E and Canon RF mounts.',
    items: [
      {
        name: 'Sony FE 24-70mm f/2.8 GM II',
        brand: 'Sony',
        model: 'SEL2470GM2',
        shape: 'lens',
        tone: '#ecebe6',
        units: 3,
        description: 'The everyday standard zoom: sharp, light and fast to focus.',
        specs: [
          ['Mount', 'Sony E'],
          ['Aperture', 'f/2.8 constant'],
          ['Filter', '82 mm'],
        ],
        accessories: ['Front and rear caps', 'Hood'],
        pricing: { dailyRate: 4000, hourlyRate: 700, securityDeposit: 35000 },
      },
      {
        name: 'Canon RF 50mm f/1.2L',
        brand: 'Canon',
        model: 'RF50F12L',
        shape: 'lens',
        tone: '#e7e9e4',
        units: 2,
        description: 'Fast portrait prime with beautiful fall-off.',
        specs: [
          ['Mount', 'Canon RF'],
          ['Aperture', 'f/1.2'],
        ],
        accessories: ['Front and rear caps', 'Hood'],
        pricing: { dailyRate: 3500, hourlyRate: 600, securityDeposit: 30000 },
      },
    ],
  },
  {
    category: 'Lighting',
    description: 'LED fixtures, panels and modifiers for interviews and events.',
    items: [
      {
        name: 'Aputure LS 600d Pro',
        brand: 'Aputure',
        model: 'LS 600d Pro',
        shape: 'light',
        tone: '#efece4',
        units: 2,
        description: 'Daylight point-source LED with weather resistance; pairs with a softbox.',
        specs: [
          ['Output', '600 W daylight'],
          ['Colour temperature', '5600 K'],
        ],
        accessories: ['Control box', 'Reflector', 'Power cable', 'Light stand'],
        pricing: { dailyRate: 6000, hourlyRate: 1000, securityDeposit: 40000 },
      },
      {
        name: 'Nanlite PavoTube II 30X kit',
        brand: 'Nanlite',
        model: 'PavoTube II 30X',
        shape: 'light',
        tone: '#e6e8ec',
        units: 4,
        description: 'RGB tube lights for accents, backgrounds and music videos.',
        specs: [
          ['Length', '120 cm'],
          ['Colour', 'RGBWW, 2700–12000 K'],
        ],
        accessories: ['Charger', 'Clamps', 'Carry case'],
        pricing: { dailyRate: 2500, hourlyRate: 450, securityDeposit: 15000 },
      },
    ],
  },
  {
    category: 'Audio',
    description: 'Wireless microphones, shotguns and recorders.',
    items: [
      {
        name: 'Rode Wireless PRO kit',
        brand: 'Rode',
        model: 'Wireless PRO',
        shape: 'audio',
        tone: '#ebe9e3',
        units: 3,
        description: 'Two-person wireless lavalier kit with 32-bit float onboard recording.',
        specs: [
          ['Channels', '2 transmitters, 1 receiver'],
          ['Range', 'Up to 260 m line of sight'],
        ],
        accessories: ['Charging case', 'Lavalier mics ×2', 'Cables'],
        pricing: { dailyRate: 2000, hourlyRate: 350, securityDeposit: 15000 },
      },
      {
        name: 'Sennheiser MKE 600 shotgun',
        brand: 'Sennheiser',
        model: 'MKE 600',
        shape: 'audio',
        tone: '#e5e7e3',
        units: 2,
        description: 'Directional shotgun microphone for on-camera and boom use.',
        specs: [['Pattern', 'Super-cardioid / lobar']],
        accessories: ['Windshield', 'Shock mount', 'XLR cable'],
        pricing: { dailyRate: 1500, hourlyRate: 250, securityDeposit: 10000 },
      },
    ],
  },
  {
    category: 'Drones',
    description: 'Aerial cameras for licensed operators.',
    items: [
      {
        name: 'DJI Mavic 3 Pro',
        brand: 'DJI',
        model: 'Mavic 3 Pro',
        shape: 'drone',
        tone: '#e8eaeb',
        units: 1,
        description: 'Triple-camera drone with Hasselblad main camera. Operator licence required.',
        specs: [
          ['Flight time', 'Up to 43 min'],
          ['Video', '5.1K 50p'],
        ],
        accessories: ['Batteries ×3', 'Controller', 'Charging hub'],
        pricing: { dailyRate: 12000, hourlyRate: 2000, securityDeposit: 120000 },
      },
    ],
  },
];

// ---- helpers --------------------------------------------------------------------
const idem = () => ({ 'Idempotency-Key': randomUUID() });
const hoursFromNow = (h) => new Date(Math.ceil(Date.now() / HOUR) * HOUR + h * HOUR);

async function book(customer, items, startAt, endAt, { packages = [], notes } = {}) {
  const body = {
    startAt: startAt.toISOString(),
    endAt: endAt.toISOString(),
    items,
    packages,
  };
  const { quote } = await customer.post('/catalog/quotes', body);
  const res = await customer.post(
    '/customer/reservations',
    { ...body, quoteVersion: quote.quoteVersion, ...(notes && { customerNotes: notes }) },
    idem(),
  );
  const doc = await Reservation.findOne({ reference: res.reservation.reference });
  return { reference: res.reservation.reference, id: String(doc._id) };
}

async function shift(id, startAt, endAt) {
  await Reservation.updateOne(
    { _id: new mongoose.Types.ObjectId(id) },
    { $set: { startAt, endAt, originalEndAt: endAt } },
  );
}

async function prepareAndCheckout(vendor, id, { payment, deposit } = {}) {
  let { reservation } = await vendor.post(`/vendor/reservations/${id}/preparation/start`, {});
  for (const a of reservation.allocations) {
    await vendor.post(`/vendor/reservations/${id}/units/${a.unit.id}/prepare`, {
      accessoriesVerified: [],
    });
  }
  ({ reservation } = await vendor.post(`/vendor/reservations/${id}/preparation/ready`, {}));
  ({ reservation } = await vendor.post(
    `/vendor/reservations/${id}/checkout`,
    {
      units: reservation.allocations.map((a) => ({
        unit: a.unit.id,
        conditionGrade: 'good',
        conditionNotes: 'Light wear consistent with use',
        accessories: [],
      })),
      customerAcknowledged: true,
      ...(payment && { payment: { amount: payment, method: 'cash' } }),
      ...(deposit && { deposit: { amount: deposit, method: 'bank_transfer' } }),
    },
    idem(),
  ));
  return reservation;
}

async function returnAll(vendor, id, reservation) {
  return (
    await vendor.post(
      `/vendor/reservations/${id}/returns`,
      {
        units: reservation.allocations.map((a) => ({ unit: a.unit.id, returnedAccessories: [] })),
      },
      idem(),
    )
  ).reservation;
}

// Accessories and support gear (Phase 10D): lets the AI "missing essentials" and
// comparison demos use recorded specifications (incl. weights) instead of guesses.
CATALOGUE.push(
  {
    category: 'Media and power',
    description: 'Memory cards and batteries for the cameras above.',
    items: [
      {
        name: 'SanDisk Extreme PRO 128 GB SD card',
        brand: 'SanDisk',
        model: 'SDXC 128 GB V30',
        shape: 'card',
        tone: '#e9e6df',
        units: 6,
        description: 'Fast SD card for 4K recording on the FX3 and R5 C.',
        specs: [
          ['Capacity', '128 GB'],
          ['Speed class', 'V30 / U3'],
        ],
        accessories: ['Card case'],
        pricing: { dailyRate: 400, hourlyRate: 100, securityDeposit: 3000 },
      },
      {
        name: 'Sony NP-FZ100 battery',
        brand: 'Sony',
        model: 'NP-FZ100',
        shape: 'battery',
        tone: '#e4e7ea',
        units: 6,
        description: 'Spare battery for Sony full-frame bodies.',
        specs: [
          ['Capacity', '2280 mAh'],
          ['Weight', '83 g'],
        ],
        accessories: [],
        pricing: { dailyRate: 350, hourlyRate: 80, securityDeposit: 4000 },
      },
    ],
  },
  {
    category: 'Camera support',
    description: 'Tripods and stabilisers.',
    items: [
      {
        name: 'Manfrotto 504X video tripod',
        brand: 'Manfrotto',
        model: 'MVK504XTWINFA',
        shape: 'tripod',
        tone: '#ebe8e2',
        units: 2,
        description: 'Fluid-head video tripod for interviews and events.',
        specs: [
          ['Max load', '12 kg'],
          ['Weight', '6.6 kg'],
        ],
        accessories: ['Carry bag'],
        pricing: { dailyRate: 1800, hourlyRate: 300, securityDeposit: 12000 },
      },
    ],
  },
);

async function shiftDates(value, delta) {
  if (value instanceof Date) return new Date(value.getTime() - delta);
  if (Array.isArray(value)) return Promise.all(value.map((v) => shiftDates(v, delta)));
  if (value && typeof value === 'object' && !(value instanceof mongoose.Types.ObjectId)) {
    if (value._bsontype) return value;
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = await shiftDates(v, delta);
    return out;
  }
  return value;
}

/** Moves every date of the matching documents back by `delta` ms (one consistent offset). */
async function travel(collection, filter, delta) {
  const coll = mongoose.connection.db.collection(collection);
  for (const doc of await coll.find(filter).toArray()) {
    await coll.replaceOne({ _id: doc._id }, await shiftDates(doc, delta));
  }
}

/** A complete historical rental, then moved `daysAgo` days into the past as a whole. */
async function historicalRental(vendor, customer, lines, { hours, daysAgo, damage }) {
  const rental = await book(customer, lines, hoursFromNow(900), hoursFromNow(900 + hours));
  await vendor.post(`/vendor/reservations/${rental.id}/confirm`, {});
  await shift(rental.id, new Date(Date.now() - HOUR), new Date(Date.now() + (hours - 1) * HOUR));
  const doc = await Reservation.findById(rental.id).lean();
  const out = await prepareAndCheckout(vendor, rental.id, {
    payment: doc.pricing.rentalSubtotal,
    deposit: doc.pricing.depositTotal,
  });
  const back = await returnAll(vendor, rental.id, out);
  for (const a of back.allocations) {
    const { inspection } = await vendor.post(
      `/vendor/reservations/${rental.id}/units/${a.unit.id}/inspection`,
      {
        result: 'pass',
        conditionGrade: damage ? 'fair' : 'good',
        checklist: [{ item: 'Body, mount and controls', passed: true }],
        ...(damage && { damageDescription: damage }),
      },
    );
    if (damage) {
      // A small damage charge, settled from the held deposit (the rest is refunded).
      await vendor.post(`/vendor/reservations/${rental.id}/inspections/${inspection.id}/charges`, {
        decision: 'charged',
        damageAmount: 2000,
        reason: 'Replacement propeller guard',
      });
      await vendor.post(
        `/vendor/reservations/${rental.id}/ledger`,
        { type: 'deposit_deduction', amount: 2000, reason: 'Damage charge' },
        idem(),
      );
    }
  }
  const finance = await vendor.get(`/vendor/reservations/${rental.id}/finance`);
  const held = finance.summary.depositHeld;
  if (held > 0) {
    await vendor.post(
      `/vendor/reservations/${rental.id}/ledger`,
      { type: 'deposit_refund', amount: held, method: 'cash' },
      idem(),
    );
  }
  await vendor.post(`/vendor/reservations/${rental.id}/complete`, {
    note: 'Returned and settled (synthetic history).',
    acknowledgeOutstanding: true,
  });
  const id = new mongoose.Types.ObjectId(rental.id);
  const delta = daysAgo * DAY;
  await travel('reservations', { _id: id }, delta);
  for (const c of ['ledgerentries', 'inspections', 'businessevents']) {
    await travel(c, { reservation: id }, delta);
  }
  return rental;
}

// ---- safety ---------------------------------------------------------------------
async function demoPassword() {
  const fromEnv = process.env.DEMO_PASSWORD;
  if (fromEnv) {
    if (fromEnv.length < 12) fail('DEMO_PASSWORD must be at least 12 characters');
    return { password: fromEnv, generated: false };
  }
  return { password: `demo-${randomBytes(12).toString('base64url')}`, generated: true };
}

async function guardDatabase(env, args) {
  const name = mongoose.connection.name;
  if (!/demo/i.test(name)) {
    fail(
      `database "${name}" is not a demo database (its name must contain "demo"); nothing written`,
    );
  }
  if (!/demo/i.test(env.uploadDir)) {
    fail(`UPLOAD_DIR (${env.uploadDir}) must be a demo folder (its path must contain "demo")`);
  }
  if (env.NODE_ENV === 'production') fail('refusing to run with NODE_ENV=production');
  if (!isLocal(env.MONGODB_URI)) fail('refusing to seed a non-local MongoDB host');
  if (!['capture', 'disabled'].includes(env.EMAIL_PROVIDER)) {
    fail('EMAIL_PROVIDER must be capture or disabled for the demo (no real email)');
  }
  if (
    !['capture', 'disabled'].includes(env.WHATSAPP_PROVIDER) ||
    env.DELIVERY_OWNER !== 'express'
  ) {
    fail('WHATSAPP_PROVIDER must be capture/disabled and DELIVERY_OWNER=express for the demo');
  }

  const db = mongoose.connection.db;
  const marker = await db.collection(MARKER).findOne({});
  const collections = (await db.listCollections().toArray()).map((c) => c.name);
  let hasData = false;
  for (const c of collections) {
    if (c !== MARKER && (await db.collection(c).estimatedDocumentCount()) > 0) hasData = true;
  }

  if (args.reset) {
    if (args['confirm-database'] !== name) {
      fail(`--reset needs --confirm-database ${name} (the exact name of the database to erase)`);
    }
    if (hasData && !marker) fail(`"${name}" has data but no demo marker; refusing to erase it`);
    // Drop collection by collection (a whole-database drop is asynchronous on a replica set).
    for (const c of await db.listCollections().toArray()) {
      if (!c.name.startsWith('system.')) await db.collection(c.name).drop();
    }
    for (const area of ['equipment', 'evidence']) {
      const dir = path.join(env.uploadDir, area);
      for (const file of await readdir(dir).catch(() => [])) await rm(path.join(dir, file));
    }
    console.log(`Reset: demo database "${name}" and demo uploads erased.`);
  } else if (hasData) {
    fail(
      marker
        ? `"${name}" already holds the demo (seeded ${marker.seededAt.toISOString()}); use --reset --confirm-database ${name}`
        : `"${name}" is not empty and is not a seeded demo database; nothing written`,
    );
  }
}

// ---- main -------------------------------------------------------------------------
async function main() {
  const { values: args } = parseArgs({
    options: { reset: { type: 'boolean', default: false }, 'confirm-database': { type: 'string' } },
  });
  let env;
  try {
    env = loadEnv({ NODE_ENV: 'development', ...process.env });
  } catch (error) {
    fail(error.message);
  }
  if (!isLocal(env.MONGODB_URI)) fail('refusing to seed a non-local MongoDB host');

  mongoose.set('autoIndex', false);
  await connectDatabase(env.MONGODB_URI);
  try {
    await guardDatabase(env, args);
    const { password, generated } = await demoPassword();
    DEMO_PASSWORD = password;

    // In-process client only (one "IP" for hundreds of calls): the global limiter would stop it.
    const app = createApp({ ...env, API_RATE_LIMIT_MAX: 1_000_000 }); // registers every model
    // Indexes are built explicitly, only after the guard/reset above (autoIndex is off,
    // so no background build can race the reset).
    for (const model of Object.values(mongoose.models)) {
      await model.createCollection().catch(() => {});
      await model.createIndexes();
    }
    await mongoose.connection.db.collection(MARKER).insertOne({
      synthetic: true,
      seedVersion: SEED_VERSION,
      seededAt: new Date(),
      note: 'Synthetic demonstration data. Not real customers, inventory or money.',
    });

    await createUser({ ...VENDOR, password: DEMO_PASSWORD }, 'vendor');
    for (const c of CUSTOMERS) {
      await createUser(
        { email: c.email, fullName: c.fullName, password: DEMO_PASSWORD },
        'customer',
      );
    }

    const vendor = await signIn(app, VENDOR.email, 'vendor');
    const customers = {};
    for (const c of CUSTOMERS) customers[c.key] = await signIn(app, c.email, 'customer');

    // Catalogue: categories, equipment (with labelled illustrations) and units.
    const equipment = {};
    let codeNo = 100;
    for (const group of CATALOGUE) {
      const { category } = await vendor.post('/vendor/categories', {
        name: group.category,
        description: group.description,
      });
      for (const item of group.items) {
        const { equipment: created } = await vendor.post('/vendor/equipment', {
          name: item.name,
          category: category.id,
          brand: item.brand,
          model: item.model,
          description: `${item.description} (Demo listing — illustration, not a photo of the actual unit.)`,
          specifications: item.specs.map(([key, value]) => ({ key, value })),
          includedAccessories: item.accessories,
          pricing: item.pricing,
        });
        await vendor.upload(
          `/vendor/equipment/${created.id}/images`,
          await productImage(item.shape, item.tone),
          `${created.slug}.jpg`,
        );
        const prefix = item.brand.slice(0, 3).toUpperCase();
        for (let i = 0; i < item.units; i += 1) {
          codeNo += 1;
          await vendor.post(`/vendor/equipment/${created.id}/units`, {
            assetCode: `${prefix}-${codeNo}`,
          });
        }
        equipment[item.name] = created;
      }
    }
    const slug = (name) => equipment[name].slug;

    // The shop "opened" ten weeks ago: catalogue and accounts move back as a whole.
    const opened = 70 * DAY;
    for (const c of ['users', 'categories', 'equipment', 'equipmentunits'])
      await travel(c, {}, opened);
    console.log(
      `Catalogue: ${Object.keys(equipment).length} items in ${CATALOGUE.length} categories`,
    );

    await vendor.post('/vendor/packages', {
      name: 'Interview kit',
      description: 'One camera, a standard zoom, a key light and two wireless lavaliers.',
      components: [
        { equipment: equipment['Sony FX3 Cinema Line'].id, quantity: 1 },
        { equipment: equipment['Sony FE 24-70mm f/2.8 GM II'].id, quantity: 1 },
        { equipment: equipment['Aputure LS 600d Pro'].id, quantity: 1 },
        { equipment: equipment['Rode Wireless PRO kit'].id, quantity: 1 },
      ],
    });
    const { package: eventKit } = await vendor.post('/vendor/packages', {
      name: 'Event lighting kit',
      description: 'Four RGB tubes for stage accents, plus a daylight key.',
      components: [
        { equipment: equipment['Nanlite PavoTube II 30X kit'].id, quantity: 4 },
        { equipment: equipment['Aputure LS 600d Pro'].id, quantity: 1 },
      ],
    });

    const { ayesha, bilal, sana, omar, zara } = customers;
    const line = (name, quantity = 1) => ({ equipment: slug(name), quantity });

    // History for analytics: eight completed rentals over the past eight weeks.
    const history = [
      [omar, [line('Sony FX3 Cinema Line'), line('SanDisk Extreme PRO 128 GB SD card')], 24, 52],
      [zara, [line('Aputure LS 600d Pro'), line('Manfrotto 504X video tripod')], 48, 45],
      [bilal, [line('Canon EOS R5 C')], 24, 38],
      [omar, [line('Rode Wireless PRO kit', 2)], 8, 31],
      [ayesha, [line('Sony FE 24-70mm f/2.8 GM II'), line('Sony NP-FZ100 battery', 2)], 24, 24],
      [zara, [line('Nanlite PavoTube II 30X kit', 4)], 24, 17],
      [sana, [line('DJI Mavic 3 Pro')], 24, 10, 'Light scuff on one propeller guard'],
      [bilal, [line('Sennheiser MKE 600 shotgun')], 6, 4],
    ];
    for (const [who, lines, hours, daysAgo, damage] of history) {
      await historicalRental(vendor, who, lines, { hours, daysAgo, damage });
    }
    console.log(`History: ${history.length} completed rentals over the past 8 weeks`);

    // Awaiting confirmation (two).
    await book(
      ayesha,
      [line('Sony FX3 Cinema Line'), line('Sony FE 24-70mm f/2.8 GM II')],
      hoursFromNow(72),
      hoursFromNow(120),
      { notes: 'Wedding shoot in Lahore, will collect in the morning.' },
    );
    await book(sana, [], hoursFromNow(96), hoursFromNow(120), {
      packages: [{ package: eventKit.slug, quantity: 1 }],
    });

    // Confirmed, upcoming.
    const confirmed = await book(
      bilal,
      [line('Canon EOS R5 C'), line('Canon RF 50mm f/1.2L')],
      hoursFromNow(120),
      hoursFromNow(168),
    );
    await vendor.post(`/vendor/reservations/${confirmed.id}/confirm`, {});

    // The only drone is booked for a weekend; a second customer joins the waitlist for it.
    const droneBooked = await book(
      omar,
      [line('DJI Mavic 3 Pro')],
      hoursFromNow(150),
      hoursFromNow(174),
    );
    await vendor.post(`/vendor/reservations/${droneBooked.id}/confirm`, {});
    await zara.post('/customer/waitlist', {
      startAt: hoursFromNow(150).toISOString(),
      endAt: hoursFromNow(174).toISOString(),
      items: [line('DJI Mavic 3 Pro')],
      packages: [],
    });

    // Rejected and cancelled.
    const rejected = await book(
      sana,
      [line('DJI Mavic 3 Pro')],
      hoursFromNow(48),
      hoursFromNow(72),
    );
    await vendor.post(`/vendor/reservations/${rejected.id}/reject`, {
      reason: 'Drone hire needs a valid operator licence on file.',
    });
    const cancelled = await book(
      ayesha,
      [line('Sennheiser MKE 600 shotgun')],
      hoursFromNow(150),
      hoursFromNow(174),
    );
    await ayesha.post(`/customer/reservations/${cancelled.reference}/cancel`, {
      reason: 'Shoot postponed',
    });

    // Active rental, extended by the customer.
    const active = await book(
      bilal,
      [line('Sony FX3 Cinema Line'), line('Rode Wireless PRO kit')],
      hoursFromNow(200),
      hoursFromNow(248),
    );
    await vendor.post(`/vendor/reservations/${active.id}/confirm`, {});
    await shift(active.id, new Date(Date.now() - 20 * HOUR), new Date(Date.now() + 28 * HOUR));
    await prepareAndCheckout(vendor, active.id, { payment: 22000, deposit: 95000 });
    const newEnd = new Date(Math.ceil((Date.now() + 40 * HOUR) / HOUR) * HOUR).toISOString();
    const { quote: extension } = await bilal.post(
      `/customer/reservations/${active.reference}/extension-quote`,
      { endAt: newEnd },
    );
    const { request: extensionRequest } = await bilal.post(
      `/customer/reservations/${active.reference}/extension-requests`,
      { endAt: newEnd, quoteVersion: extension.quoteVersion },
      idem(),
    );
    await vendor.post(`/vendor/extension-requests/${extensionRequest.id}/approve`, {});

    // Partial return: one of two items is back.
    const partial = await book(
      zara,
      [line('Sony FE 24-70mm f/2.8 GM II'), line('Sony NP-FZ100 battery')],
      hoursFromNow(380),
      hoursFromNow(404),
    );
    await vendor.post(`/vendor/reservations/${partial.id}/confirm`, {});
    await shift(partial.id, new Date(Date.now() - 22 * HOUR), new Date(Date.now() + 26 * HOUR));
    const outPartial = await prepareAndCheckout(vendor, partial.id, {
      payment: 4350,
      deposit: 39000,
    });
    const lens =
      outPartial.allocations.find((a) =>
        /24-70/.test(a.equipment?.name ?? a.equipmentName ?? ''),
      ) ?? outPartial.allocations[0];
    await vendor.post(
      `/vendor/reservations/${partial.id}/returns`,
      { units: [{ unit: lens.unit.id, returnedAccessories: [] }] },
      idem(),
    );

    // Overdue rental (partial payment, balance owed).
    const overdue = await book(
      sana,
      [line('Aputure LS 600d Pro')],
      hoursFromNow(260),
      hoursFromNow(284),
    );
    await vendor.post(`/vendor/reservations/${overdue.id}/confirm`, {});
    await shift(overdue.id, new Date(Date.now() - 30 * HOUR), new Date(Date.now() + 2 * HOUR));
    await prepareAndCheckout(vendor, overdue.id, { payment: 3000, deposit: 40000 });
    await shift(overdue.id, new Date(Date.now() - 30 * HOUR), new Date(Date.now() - 6 * HOUR));

    // Returned, awaiting inspection — the customer asked support about the deposit.
    const toInspect = await book(
      ayesha,
      [line('Canon RF 50mm f/1.2L')],
      hoursFromNow(300),
      hoursFromNow(324),
    );
    await vendor.post(`/vendor/reservations/${toInspect.id}/confirm`, {});
    await shift(toInspect.id, new Date(Date.now() - 26 * HOUR), new Date(Date.now() + 1 * HOUR));
    const outForInspect = await prepareAndCheckout(vendor, toInspect.id, {
      payment: 3500,
      deposit: 30000,
    });
    await returnAll(vendor, toInspect.id, outForInspect);
    const { issue } = await ayesha.post('/customer/support/issues', {
      category: 'return',
      description: 'I returned the 50mm lens this morning. When will my deposit be refunded?',
      reservation: toInspect.reference,
    });
    await vendor.post(`/vendor/support/issues/${issue.reference}/respond`, {
      message:
        'Thanks Ayesha — the lens is in the inspection queue; we refund the deposit once it passes.',
      status: 'in_progress',
    });

    // Failed inspection → maintenance opened automatically from the inspection.
    const damaged = await book(
      omar,
      [line('Manfrotto 504X video tripod')],
      hoursFromNow(420),
      hoursFromNow(444),
    );
    await vendor.post(`/vendor/reservations/${damaged.id}/confirm`, {});
    await shift(damaged.id, new Date(Date.now() - 28 * HOUR), new Date(Date.now() + 1 * HOUR));
    const outDamaged = await prepareAndCheckout(vendor, damaged.id, {
      payment: 1800,
      deposit: 12000,
    });
    const backDamaged = await returnAll(vendor, damaged.id, outDamaged);
    await vendor.post(
      `/vendor/reservations/${damaged.id}/units/${backDamaged.allocations[0].unit.id}/inspection`,
      {
        result: 'fail',
        conditionGrade: 'poor',
        damageDescription: 'Pan handle clamp cracked; fluid head drags when tilting',
        faultDescription: 'Tilt drag on the fluid head',
        recommendedAction: 'repair',
      },
    );

    // Completed and settled today.
    const done = await book(
      bilal,
      [line('Nanlite PavoTube II 30X kit', 2)],
      hoursFromNow(340),
      hoursFromNow(364),
    );
    await vendor.post(`/vendor/reservations/${done.id}/confirm`, {});
    await shift(done.id, new Date(Date.now() - 50 * HOUR), new Date(Date.now() + 1 * HOUR));
    const outDone = await prepareAndCheckout(vendor, done.id, { payment: 5000, deposit: 30000 });
    const back = await returnAll(vendor, done.id, outDone);
    for (const a of back.allocations) {
      await vendor.post(`/vendor/reservations/${done.id}/units/${a.unit.id}/inspection`, {
        result: 'pass',
        conditionGrade: 'good',
        checklist: [{ item: 'Tubes light on all colours', passed: true }],
      });
    }
    await vendor.post(
      `/vendor/reservations/${done.id}/ledger`,
      { type: 'deposit_refund', amount: 30000, method: 'bank_transfer' },
      idem(),
    );
    await vendor.post(`/vendor/reservations/${done.id}/complete`, { note: 'Returned clean.' });

    // Maintenance history: a microphone repaired and returned to service.
    const units = await vendor.get(
      `/vendor/equipment/${equipment['Sennheiser MKE 600 shotgun'].id}/units`,
    );
    const spare = (units.items ?? units.units ?? []).find((u) => u.status === 'available');
    if (spare) {
      const { maintenance } = await vendor.post('/vendor/maintenance', {
        unit: spare.id,
        fault: 'Crackle on the XLR output; capsule and connector need checking.',
        estimatedCost: 3000,
      });
      await vendor.post(`/vendor/maintenance/${maintenance.id}/start`, {});
      await vendor.post(`/vendor/maintenance/${maintenance.id}/notes`, {
        text: 'Re-soldered the XLR connector; capsule fine.',
      });
      await vendor.post(`/vendor/maintenance/${maintenance.id}/complete`, {
        conditionVerified: true,
        conditionGrade: 'good',
        outcome: 'restore',
        actualCost: 2500,
        notes: 'Tested on a recorder: clean signal.',
      });
    }

    // A resolved support request.
    const { issue: resolved } = await bilal.post('/customer/support/issues', {
      category: 'pickup',
      description: 'Can someone else collect my booking with my reference number?',
    });
    await vendor.post(`/vendor/support/issues/${resolved.reference}/respond`, {
      message: 'Yes — please send their name in advance; they show the reference and their CNIC.',
      status: 'resolved',
    });

    // Automation: events → in-app notifications and CAPTURED messages (nothing sent).
    for (let i = 0; i < 3; i += 1) {
      await runAutomationCycle({ env, providers: app.locals.providers, worker: 'demo-seed' });
    }

    const audit = await runIntegrityAudit();
    if (audit.summary.inconsistency > 0) {
      console.error(
        JSON.stringify(audit.findings.filter((f) => f.classification === 'inconsistency')),
      );
      fail(`integrity audit found ${audit.summary.inconsistency} inconsistencies`);
    }
    const db = mongoose.connection.db;
    const count = (c, f = {}) => db.collection(c).countDocuments(f);
    console.log(
      JSON.stringify({
        database: mongoose.connection.name,
        reservations: await count('reservations'),
        ledgerEntries: await count('ledgerentries'),
        inspections: await count('inspections'),
        maintenance: await count('maintenancerecords'),
        waitlist: await count('waitlistentries'),
        support: await count('supportissues'),
        notifications: await count('notifications'),
        capturedMessages: await count('capturedmessages'),
        jobs: await count('notificationjobs'),
        integrity: audit.summary,
      }),
    );
    console.log(`Vendor ${VENDOR.email}; customers ${CUSTOMERS.map((c) => c.email).join(', ')}`);
    if (generated) {
      await writeFile(
        CREDENTIALS_FILE,
        `# Local demo accounts (synthetic, git-ignored). Seeded ${new Date().toISOString()}\n` +
          `DEMO_PASSWORD=${DEMO_PASSWORD}\n`,
        { mode: 0o600 },
      );
      console.log(`Generated demo password (shown once): ${DEMO_PASSWORD}`);
      console.log(`Also saved to ${CREDENTIALS_FILE} (git-ignored).`);
    } else {
      console.log('Password: the DEMO_PASSWORD you set.');
    }
  } finally {
    await disconnectDatabase();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
