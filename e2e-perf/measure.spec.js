import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { test } from '@playwright/test';
import { productImage } from '../backend/scripts/demo-images.js';
import { E2E_API_URL } from '../e2e/support/constants.js';
import {
  HOUR,
  apiPost,
  createEquipment,
  karachi,
  register,
  reserve,
  shiftPeriod,
  vendorLogin,
} from '../e2e/support/flows.js';

/**
 * Lab measurements of the production build (see playwright.perf.config.js).
 * Every load uses a NEW browser context (cold HTTP cache) that reuses only the
 * signed-in cookies. Two profiles:
 *   - "desktop": 1440×900, no throttling (localhost)
 *   - "throttled": 390×844, 4× CPU slowdown, 150 ms RTT, 1.6 Mbps down / 750 kbps up
 *     (CDP emulation, comparable to Lighthouse's mobile preset — still a lab result)
 * Metrics from browser APIs: FCP (paint), LCP (largest-contentful-paint, last
 * entry before input), CLS (layout-shift without recent input, summed), long
 * tasks after FCP (Σ(duration − 50 ms) — a TBT approximation, NOT INP),
 * transfer sizes from Resource/Navigation Timing, request count, and for one
 * page the longest Event Timing entry for a real click (lab interaction latency).
 */
const LABEL = process.env.PERF_LABEL || 'current';
const RUNS = Number(process.env.PERF_RUNS || 3);
const OUT = path.join('design-review', 'performance');
const day = 24 * HOUR;

const PROFILES = {
  desktop: { viewport: { width: 1440, height: 900 }, throttle: null },
  throttled: {
    viewport: { width: 390, height: 844 },
    throttle: {
      cpu: 4,
      network: {
        offline: false,
        latency: 150,
        downloadThroughput: (1.6 * 1024 * 1024) / 8,
        uploadThroughput: (750 * 1024) / 8,
      },
    },
  },
};

const OBSERVERS = () => {
  window.__perf = { lcp: 0, cls: 0, long: [], events: [] };
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) {
      window.__perf.lcp = e.startTime;
      const n = e.element;
      window.__perf.lcpElement = n ? `${n.tagName}.${String(n.className).slice(0, 50)}` : null;
    }
  }).observe({ type: 'largest-contentful-paint', buffered: true });
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) {
      if (e.hadRecentInput) continue;
      window.__perf.cls += e.value;
      window.__perf.shifts = window.__perf.shifts ?? [];
      window.__perf.shifts.push({
        value: Number(e.value.toFixed(3)),
        at: Math.round(e.startTime),
        sources: (e.sources ?? []).map((src) => {
          const n = src.node;
          const label =
            n?.nodeType === 1 ? `${n.tagName}.${String(n.className).slice(0, 60)}` : n?.nodeName;
          return `${label} ${Math.round(src.previousRect.y)}→${Math.round(src.currentRect.y)}`;
        }),
      });
    }
  }).observe({ type: 'layout-shift', buffered: true });
  new PerformanceObserver((list) => {
    for (const e of list.getEntries())
      window.__perf.long.push({ start: e.startTime, duration: e.duration });
  }).observe({ type: 'longtask', buffered: true });
  new PerformanceObserver((list) => {
    for (const e of list.getEntries())
      window.__perf.events.push({ name: e.name, duration: e.duration });
  }).observe({ type: 'event', buffered: true, durationThreshold: 16 });
};

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor((s.length - 1) / 2)] : null;
};

async function measureOnce(browser, profile, storageState, url, ready, interact) {
  const context = await browser.newContext({ viewport: profile.viewport, storageState });
  const page = await context.newPage();
  await page.addInitScript(OBSERVERS);
  const cdp = await context.newCDPSession(page);
  if (profile.throttle) {
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', profile.throttle.network);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: profile.throttle.cpu });
  }
  await page.goto(url, { waitUntil: 'load' });
  await ready(page);
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(800);
  const m = await page.evaluate(() => {
    const fcp = performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? null;
    const nav = performance.getEntriesByType('navigation')[0];
    const resources = performance.getEntriesByType('resource');
    const js = resources.filter((r) => /\.m?js(\?|$)/.test(r.name));
    const tbt = window.__perf.long
      .filter((t) => fcp === null || t.start >= fcp)
      .reduce((s, t) => s + Math.max(0, t.duration - 50), 0);
    return {
      fcp,
      lcp: window.__perf.lcp || null,
      cls: window.__perf.cls,
      tbtApprox: tbt,
      jsTransferKB: js.reduce((s, r) => s + r.transferSize, 0) / 1024,
      jsDecodedKB: js.reduce((s, r) => s + r.decodedBodySize, 0) / 1024,
      totalTransferKB:
        (resources.reduce((s, r) => s + r.transferSize, 0) + (nav?.transferSize ?? 0)) / 1024,
      requests: resources.length + 1,
      apiRequests: resources.filter((r) => r.name.includes('/api/v1/')).length,
      fonts: resources.filter((r) => r.name.endsWith('.woff2')).map((r) => r.name.split('/').pop()),
      shifts: window.__perf.shifts ?? [],
      lcpElement: window.__perf.lcpElement ?? null,
      api: resources
        .filter((r) => r.name.includes('/api/v1/'))
        .map((r) => new URL(r.name).pathname.replace('/api/v1', '')),
    };
  });
  // Interaction after the load metrics, so resources it triggers (e.g. the lazily
  // loaded chart chunk) are not counted as part of the initial page load.
  let interaction = null;
  if (interact) {
    await page.evaluate(() => {
      window.__perf.events = [];
    });
    await interact(page);
    await page.waitForTimeout(800);
    interaction = await page.evaluate(() =>
      Math.round(Math.max(0, ...window.__perf.events.map((e) => e.duration))),
    );
  }
  await context.close();
  return { ...m, interaction };
}

test('lab performance of the production build', async ({ browser }) => {
  test.setTimeout(1_800_000);
  await mkdir(OUT, { recursive: true });

  // ---- seeded synthetic dataset (same API as the e2e suite) --------------------------
  const vendor = await (await browser.newContext()).newPage();
  await vendorLogin(vendor);
  const tag = Date.now().toString(36).slice(-4);
  const slug = await createEquipment(vendor, {
    category: `Perf cameras ${tag}`,
    name: 'Perf Sony FX3',
    codes: [`PF-${tag}-1`, `PF-${tag}-2`, `PF-${tag}-3`],
    daily: 9000,
    deposit: 80000,
  });
  const { csrfToken } = await (await vendor.request.get(`${E2E_API_URL}/auth/csrf`)).json();
  const found = await (
    await vendor.request.get(`${E2E_API_URL}/vendor/equipment?search=Perf%20Sony%20FX3`)
  ).json();
  await vendor.request.post(`${E2E_API_URL}/vendor/equipment/${found.items[0].id}/images`, {
    headers: { 'X-CSRF-Token': csrfToken },
    multipart: {
      image: {
        name: 'fx3.jpg',
        mimeType: 'image/jpeg',
        buffer: await productImage('camera', '#e9e7e1'),
      },
    },
  });
  const customer = await (await browser.newContext()).newPage();
  await register(customer, 'Perf Customer', 'perf-9f');
  const start = Date.now() + 9 * day;
  const ref = await reserve(customer, slug, { start: karachi(start), end: karachi(start + day) });
  const id = (
    await (
      await vendor.request.get(`${E2E_API_URL}/vendor/reservations?status=all&search=${ref}`)
    ).json()
  ).items[0].id;
  await apiPost(vendor, `/vendor/reservations/${id}/confirm`, {});
  await shiftPeriod(vendor, ref, 30, 300);
  await apiPost(vendor, `/vendor/reservations/${id}/preparation/start`, {});
  const r = (await (await vendor.request.get(`${E2E_API_URL}/vendor/reservations/${id}`)).json())
    .reservation;
  for (const a of r.allocations) {
    await apiPost(vendor, `/vendor/reservations/${id}/units/${a.unit.id}/prepare`, {
      accessoriesVerified: [],
    });
  }
  await apiPost(vendor, `/vendor/reservations/${id}/preparation/ready`, {});
  await apiPost(
    vendor,
    `/vendor/reservations/${id}/checkout`,
    {
      units: r.allocations.map((a) => ({
        unit: a.unit.id,
        conditionGrade: 'good',
        accessories: [],
      })),
      customerAcknowledged: true,
    },
    { 'Idempotency-Key': randomUUID() },
  );
  const vendorState = await vendor.context().storageState();
  const customerState = await customer.context().storageState();

  const h1 = (page) => page.getByRole('heading', { level: 1 }).first().waitFor();
  const PAGES = [
    ['Customer homepage', '/', null, h1],
    ['Catalogue', '/equipment', null, h1],
    ['Equipment details', `/equipment/${slug}`, null, h1],
    ['Rental cart', '/rental', customerState, h1],
    ['Customer rental detail', `/account/reservations/${ref}`, customerState, h1],
    [
      'Ask RentFlow',
      '/assistant',
      customerState,
      (p) => p.getByLabel('Message the assistant').waitFor(),
    ],
    ['Vendor dashboard', '/vendor', vendorState, h1],
    ['Reservations list', '/vendor/reservations?status=all', vendorState, h1],
    ['Vendor reservation detail', `/vendor/reservations/${id}`, vendorState, h1],
    [
      'Analytics',
      '/vendor/analytics?preset=30d',
      vendorState,
      (p) => p.getByRole('tab', { name: 'Financials' }).waitFor(),
      (p) => p.getByRole('tab', { name: 'Financials' }).click(),
    ],
    ['Automation', '/vendor/automation', vendorState, h1],
    ['Maintenance', '/vendor/maintenance', vendorState, h1],
  ];

  // PERF_DEBUG=1: one throttled run per page, printing layout-shift sources and fonts.
  if (process.env.PERF_DEBUG) {
    for (const [name, url, state, ready] of PAGES) {
      const m = await measureOnce(browser, PROFILES.throttled, state, url, ready);
      console.log(`## ${name} CLS ${m.cls.toFixed(3)} LCP ${Math.round(m.lcp)}ms ${m.lcpElement} fonts: ${m.fonts.join(', ')}
   api: ${m.api.join(' ')}`);
      for (const sh of m.shifts)
        console.log(`   ${sh.value} @${sh.at}ms ${sh.sources.join(' | ')}`);
    }
    return;
  }

  const results = {};
  for (const [profileName, profile] of Object.entries(PROFILES)) {
    results[profileName] = {};
    for (const [name, url, state, ready, interact] of PAGES) {
      const runs = [];
      for (let i = 0; i < RUNS; i += 1) {
        runs.push(await measureOnce(browser, profile, state, url, ready, interact));
      }
      const pick = (k) => median(runs.map((x) => x[k]).filter((x) => x !== null));
      results[profileName][name] = {
        url,
        runs: runs.length,
        fcpMs: Math.round(pick('fcp')),
        lcpMs: Math.round(pick('lcp')),
        cls: Number(pick('cls').toFixed(3)),
        tbtApproxMs: Math.round(pick('tbtApprox')),
        jsTransferKB: Number(pick('jsTransferKB').toFixed(1)),
        jsDecodedKB: Number(pick('jsDecodedKB').toFixed(1)),
        totalTransferKB: Number(pick('totalTransferKB').toFixed(1)),
        requests: pick('requests'),
        apiRequests: pick('apiRequests'),
        ...(interact && { interactionMs: pick('interaction') }),
      };
    }
  }

  let commit = 'unknown';
  try {
    commit = execSync('git rev-parse --short HEAD').toString().trim();
  } catch {
    /* not a git checkout */
  }
  const report = {
    label: LABEL,
    measuredAt: new Date().toISOString(),
    commit,
    dirtyTree: (() => {
      try {
        return execSync('git status --porcelain').toString().trim().length > 0;
      } catch {
        return null;
      }
    })(),
    browser: `Chromium ${browser.version()} (Playwright, headless)`,
    os: `${os.type()} ${os.release()} (${os.arch()}), ${os.cpus()[0]?.model}, ${os.cpus().length} logical CPUs`,
    node: process.version,
    cache: 'cold (new browser context per load)',
    dataset:
      'synthetic e2e dataset: 1 vendor, 1 customer, 1 equipment (3 units, 1 image), 1 active rental',
    runsPerPage: RUNS,
    profiles: {
      desktop: '1440×900, no throttling',
      throttled: '390×844, CPU 4×, 150 ms RTT, 1.6 Mbps down / 750 kbps up',
    },
    results,
  };
  await writeFile(path.join(OUT, `${LABEL}.json`), `${JSON.stringify(report, null, 2)}\n`);
});
