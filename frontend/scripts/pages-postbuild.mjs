/**
 * Batch F — prepares frontend/dist for Cloudflare Pages (split hosting: the SPA on
 * https://rentflow.software, the API on https://api.rentflow.software).
 *
 * - Writes `_headers`: on Pages, the API's Helmet headers no longer cover the HTML, so the
 *   same protections are declared here (CSP limited to the API origin, no framing, …).
 * - Keeps SPA routing for pages and gives missing build assets a scoped 404.
 * - Refuses to finish when the bundle does not point at the expected API origin, or when it
 *   contains something that looks like a server-side secret.
 *
 *   node scripts/pages-postbuild.mjs [distDir]
 */
/* global console */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const dist = path.resolve(process.argv[2] ?? path.join(HERE, '..', 'dist'));
const API_ORIGIN = 'https://api.rentflow.software';
const ADMIN_ORIGIN = 'https://admin.rentflow.software';

const fail = (message) => {
  console.error(`pages-postbuild: ${message}`);
  process.exit(1);
};

if (!existsSync(path.join(dist, 'index.html'))) fail(`${dist}/index.html is missing`);
if (existsSync(path.join(dist, '404.html'))) {
  fail('dist/404.html exists: Cloudflare Pages would stop serving index.html for app routes');
}

const files = [];
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full);
    else if (/\.(js|html|css|json|txt)$/.test(name)) files.push(full);
  }
};
walk(dist);
const bundle = files.map((f) => readFileSync(f, 'utf8')).join('\n');
if (!bundle.includes(`${API_ORIGIN}/api/v1`)) {
  fail(`the bundle does not use ${API_ORIGIN}/api/v1 (build with --mode pages)`);
}
if (!bundle.includes(ADMIN_ORIGIN)) {
  fail(`the bundle does not know the vendor portal's host ${ADMIN_ORIGIN} (VITE_ADMIN_ORIGIN)`);
}
const SECRET_PATTERNS = [
  /AIza[0-9A-Za-z_-]{35}/, // Google API key (Gemini)
  /GOCSPX-[0-9A-Za-z_-]{20,}/, // Google OAuth client secret
  /xkeysib-[0-9a-f]{40,}/i, // Brevo API key
  /mongodb(\+srv)?:\/\/[^\s"'`]*:[^\s"'`]*@/, // a connection string with credentials
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b(JWT_SECRET|CSRF_SECRET|N8N_SERVICE_TOKEN|WAHA_API_KEY|GEMINI_API_KEY)\b/,
];
for (const pattern of SECRET_PATTERNS) {
  if (pattern.test(bundle)) fail(`the bundle matches a secret pattern (${pattern}); refusing`);
}

const csp = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
  "script-src 'self'",
  // Inline style attributes are used by components (same as Helmet's default).
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self' data:",
  // Catalogue images are served by the API (/uploads/equipment); QR codes are data: URLs;
  // PDFs and previews are blob: URLs.
  `img-src 'self' data: blob: ${API_ORIGIN}`,
  `connect-src 'self' ${API_ORIGIN}`,
  "frame-src 'self' blob:",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  'upgrade-insecure-requests',
].join('; ');

const headers = `/*
  Content-Security-Policy: ${csp}
  Strict-Transport-Security: max-age=31536000; includeSubDomains
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
  Referrer-Policy: strict-origin-when-cross-origin
  Cross-Origin-Opener-Policy: same-origin
  Permissions-Policy: camera=(self), microphone=(), geolocation=(), payment=(), usb=()

/index.html
  Cache-Control: no-cache

${ADMIN_ORIGIN}/*
  X-Robots-Tag: noindex, nofollow
`;
writeFileSync(path.join(dist, '_headers'), headers);

// A missing script must never cache the SPA document under its asset URL.
writeFileSync(
  path.join(dist, 'app-assets', '404.html'),
  '<!doctype html><title>Asset not found</title>',
);

// Split hosting: the vendor portal is served at the root of the admin host
// (src/lib/portalHosts.js). Old /vendor links on either host go there. Pages applies
// _redirects before the SPA fallback; the admin host's own addresses never start with /vendor.
const redirects = `/vendor ${ADMIN_ORIGIN}/ 302
/vendor/* ${ADMIN_ORIGIN}/:splat 302
`;
writeFileSync(path.join(dist, '_redirects'), redirects);
console.log(`pages-postbuild: ${dist} ready for Cloudflare Pages (API ${API_ORIGIN})`);
