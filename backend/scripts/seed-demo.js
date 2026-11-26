/**
 * Development-only DEMO DATA for a local RentFlow database.
 *
 *   npm run seed:demo -w backend
 *
 * Everything goes through the real API in-process (the same validation,
 * pricing, allocation, lifecycle and ledger rules as the app). The only
 * shortcut: to show rentals that are active, overdue or completed today, the
 * booked period of a few reservations is moved into the past directly in the
 * database (the same "time travel" the test suite uses).
 *
 * Demo accounts (LOCAL TEST CREDENTIALS — never use them anywhere real):
 *   vendor    demo.vendor@rentflow.test
 *   customers ayesha@rentflow.test, bilal@rentflow.test, sana@rentflow.test
 *   password  DEMO_PASSWORD below (same for all four)
 *
 * Safeguards: refuses NODE_ENV=production, refuses non-local MongoDB hosts,
 * and refuses to run twice (stops if the demo vendor already exists).
 * Notifications go to whatever providers backend/.env configures — by
 * default email is CAPTURED locally and WhatsApp/AI are disabled.
 * Product photos are generated drawings, not real photographs.
 */
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import sharp from 'sharp';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { connectDatabase, disconnectDatabase } from '../src/config/database.js';
import { loadEnv } from '../src/config/env.js';
import { Reservation } from '../src/modules/reservations/reservation.model.js';
import { User } from '../src/modules/users/User.model.js';
import { createUser } from '../src/modules/users/users.service.js';

const DEMO_PASSWORD = 'rentflow-demo-2026';
const VENDOR = { email: 'demo.vendor@rentflow.test', fullName: 'Hamza Qureshi' };
const CUSTOMERS = [
  { key: 'ayesha', email: 'ayesha@rentflow.test', fullName: 'Ayesha Khan' },
  { key: 'bilal', email: 'bilal@rentflow.test', fullName: 'Bilal Ahmed' },
  { key: 'sana', email: 'sana@rentflow.test', fullName: 'Sana Malik' },
];
const HOUR = 60 * 60 * 1000;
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

// ---- generated product drawings ---------------------------------------------
const SHAPES = {
  camera: `<rect x="250" y="250" width="700" height="420" rx="36" fill="#1d1d1d"/>
    <rect x="330" y="200" width="200" height="80" rx="14" fill="#2b2b2b"/>
    <circle cx="640" cy="460" r="170" fill="#2f2f2f"/><circle cx="640" cy="460" r="120" fill="#111"/>
    <circle cx="640" cy="460" r="60" fill="#30343a"/><circle cx="600" cy="420" r="18" fill="#5b6470"/>`,
  lens: `<rect x="330" y="300" width="540" height="300" rx="40" fill="#1d1d1d"/>
    <rect x="300" y="330" width="40" height="240" fill="#2c2c2c"/>
    <rect x="450" y="300" width="40" height="300" fill="#c8f34b"/>
    <ellipse cx="870" cy="450" rx="60" ry="150" fill="#2f2f2f"/><ellipse cx="870" cy="450" rx="38" ry="110" fill="#30343a"/>`,
  light: `<rect x="380" y="200" width="440" height="360" rx="20" fill="#1d1d1d"/>
    <rect x="410" y="230" width="380" height="300" rx="10" fill="#f4f1e6"/>
    <rect x="585" y="560" width="30" height="220" fill="#2b2b2b"/>
    <path d="M480 800 L600 760 L720 800" stroke="#2b2b2b" stroke-width="22" fill="none"/>`,
  audio: `<rect x="560" y="180" width="80" height="420" rx="40" fill="#1d1d1d"/>
    <rect x="575" y="200" width="50" height="160" rx="25" fill="#3a3a3a"/>
    <rect x="420" y="560" width="360" height="200" rx="24" fill="#262626"/>
    <circle cx="520" cy="660" r="34" fill="#c8f34b"/><rect x="600" y="630" width="130" height="18" fill="#555"/>`,
  drone: `<rect x="500" y="400" width="200" height="110" rx="24" fill="#1d1d1d"/>
    <path d="M520 420 L330 300 M680 420 L870 300 M520 490 L330 610 M680 490 L870 610" stroke="#2b2b2b" stroke-width="22"/>
    <ellipse cx="330" cy="300" rx="110" ry="18" fill="#3a3a3a"/><ellipse cx="870" cy="300" rx="110" ry="18" fill="#3a3a3a"/>
    <ellipse cx="330" cy="610" rx="110" ry="18" fill="#3a3a3a"/><ellipse cx="870" cy="610" rx="110" ry="18" fill="#3a3a3a"/>`,
};

async function productImage(shape, tone) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="900">
    <rect width="1200" height="900" fill="${tone}"/>
    <rect y="760" width="1200" height="140" fill="#000" opacity="0.06"/>${SHAPES[shape]}</svg>`;
  return sharp(Buffer.from(svg)).jpeg({ quality: 85 }).toBuffer();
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

// ---- main -------------------------------------------------------------------------
async function main() {
  const env = loadEnv(process.env);
  if (env.NODE_ENV === 'production') fail('refusing to run with NODE_ENV=production');
  if (!isLocal(env.MONGODB_URI)) fail('refusing to seed a non-local MongoDB host');

  await connectDatabase(env.MONGODB_URI);
  try {
    if (await User.exists({ email: VENDOR.email })) {
      fail(`demo data already exists (${VENDOR.email}); reset the local database to reseed`);
    }

    await createUser({ ...VENDOR, password: DEMO_PASSWORD }, 'vendor');
    for (const c of CUSTOMERS) {
      await createUser(
        { email: c.email, fullName: c.fullName, password: DEMO_PASSWORD },
        'customer',
      );
    }

    const app = createApp(env);
    const vendor = await signIn(app, VENDOR.email, 'vendor');
    const customers = {};
    for (const c of CUSTOMERS) customers[c.key] = await signIn(app, c.email, 'customer');

    // Catalogue: categories, equipment (with generated photos) and units.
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
          description: item.description,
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
    console.log(
      `Catalogue: ${Object.keys(equipment).length} items in ${CATALOGUE.length} categories`,
    );

    // Packages.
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

    const { ayesha, bilal, sana } = customers;
    const line = (name, quantity = 1) => ({ equipment: slug(name), quantity });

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

    // Active rental (out with the customer now).
    const active = await book(
      bilal,
      [line('Sony FX3 Cinema Line'), line('Rode Wireless PRO kit')],
      hoursFromNow(200),
      hoursFromNow(248),
    );
    await vendor.post(`/vendor/reservations/${active.id}/confirm`, {});
    await shift(active.id, new Date(Date.now() - 20 * HOUR), new Date(Date.now() + 28 * HOUR));
    await prepareAndCheckout(vendor, active.id, { payment: 22000, deposit: 95000 });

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

    // Returned, awaiting inspection.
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

    // Completed and settled.
    const done = await book(
      bilal,
      [line('Nanlite PavoTube II 30X kit', 2)],
      hoursFromNow(340),
      hoursFromNow(364),
    );
    await vendor.post(`/vendor/reservations/${done.id}/confirm`, {});
    await shift(done.id, new Date(Date.now() - 50 * HOUR), new Date(Date.now() + 1 * HOUR));
    const outDone = await prepareAndCheckout(vendor, done.id, {
      payment: 5000,
      deposit: 30000,
    });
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

    // A unit in maintenance (one with no upcoming bookings: the API refuses
    // otherwise unless a fault hold is confirmed).
    const units = await vendor.get(
      `/vendor/equipment/${equipment['Sennheiser MKE 600 shotgun'].id}/units`,
    );
    const unitList = units.items ?? units.units ?? [];
    const spare = unitList.find((u) => u.status === 'available');
    if (spare) {
      await vendor.post('/vendor/maintenance', {
        unit: spare.id,
        fault: 'Crackle on the XLR output; capsule and connector need checking.',
        estimatedCost: 3000,
      });
    }

    console.log('Reservations: 2 awaiting confirmation, 1 confirmed, 1 rejected, 1 cancelled,');
    console.log('              1 active, 1 overdue, 1 awaiting inspection, 1 completed');
    console.log(
      `Done. Vendor ${VENDOR.email}; customers ${CUSTOMERS.map((c) => c.email).join(', ')}`,
    );
    console.log('Password: see DEMO_PASSWORD in backend/scripts/seed-demo.js');
  } finally {
    await disconnectDatabase();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
