/**
 * Offline catalogue report (no database): category distribution, package
 * component totals and the pricing manifest CSV.
 *
 *   node scripts/catalog/lahore/report.js
 *
 * Writes pricing-manifest.csv and prints a markdown summary.
 */
import { writeFileSync } from 'node:fs';
import { CATEGORIES } from './categories.js';
import { ITEMS } from './items.js';
import { PACKAGES } from './packages.js';

const csv = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
const rows = [
  ['slug', 'name', 'category', 'brand', 'model', 'units', 'daily_rate_pkr', 'deposit_pkr', 'pricing_unit', 'basis', 'reference', 'research_date'],
  ...ITEMS.map((i) => [i.slug, i.name, i.category, i.brand ?? '', i.model ?? '', i.units, i.daily, i.deposit, 'per rental day', i.basis, i.ref, '2026-12-13']),
];
writeFileSync(new URL('./pricing-manifest.csv', import.meta.url), rows.map((r) => r.map(csv).join(',')).join('\n') + '\n');

console.log('| Category | Listings | Units | Images |\n|---|---:|---:|---:|');
let t = [0, 0, 0];
for (const c of CATEGORIES) {
  const items = ITEMS.filter((i) => i.category === c.slug);
  const u = items.reduce((s, i) => s + i.units, 0);
  const im = items.reduce((s, i) => s + i.images.length, 0);
  t = [t[0] + items.length, t[1] + u, t[2] + im];
  console.log(`| ${c.name} | ${items.length} | ${u} | ${im} |`);
}
console.log(`| **Total** | **${t[0]}** | **${t[1]}** | **${t[2]}** |\n`);

const basis = ITEMS.reduce((m, i) => ((m[i.basis] = (m[i.basis] ?? 0) + 1), m), {});
console.log('Pricing basis:', basis, '\n');

const bySlug = new Map(ITEMS.map((i) => [i.slug, i]));
console.log('| Package | Lines | Items | Day rate (sum) | Deposit (sum) | Tightest stock |\n|---|---:|---:|---:|---:|---|');
for (const p of PACKAGES) {
  const lines = p.components.map(([s, q]) => ({ item: bySlug.get(s), q }));
  const day = lines.reduce((s, l) => s + l.item.daily * l.q, 0);
  const dep = lines.reduce((s, l) => s + l.item.deposit * l.q, 0);
  const tight = lines.map((l) => `${l.q}/${l.item.units} ${l.item.slug}`).sort((a, b) => {
    const r = (x) => Number(x.split(' ')[0].split('/')[0]) / Number(x.split(' ')[0].split('/')[1]);
    return r(b) - r(a);
  })[0];
  console.log(`| ${p.name} | ${lines.length} | ${lines.reduce((s, l) => s + l.q, 0)} | ${day.toLocaleString('en-US')} | ${dep.toLocaleString('en-US')} | ${tight} |`);
}

// Image provenance manifest (CSV view of images.json).
const IMAGES = JSON.parse((await import('node:fs')).readFileSync(new URL('./images.json', import.meta.url), 'utf8'));
const prov = [['listing', 'file', 'host', 'title', 'creator', 'license', 'license_url', 'source_page', 'download_url', 'original_size', 'usage_basis', 'adaptation', 'sha256']];
for (const [slug, list] of Object.entries(IMAGES)) for (const i of list) prov.push([slug, `images/${i.file}`, i.host, i.title, i.creator, i.license, i.licenseUrl, i.sourcePage, i.downloadUrl, `${i.originalWidth}x${i.originalHeight}`, i.usageBasis, i.adaptation, i.sha256]);
writeFileSync(new URL('./image-provenance.csv', import.meta.url), prov.map((r) => r.map(csv).join(',')).join('\n') + '\n');
const hosts = Object.values(IMAGES).flat().reduce((m, i) => ((m[`${i.host} · ${i.license}`] = (m[`${i.host} · ${i.license}`] ?? 0) + 1), m), {});
console.log('\nImage sources:', hosts);
