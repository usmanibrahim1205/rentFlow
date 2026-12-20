import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { validBrevoTemplateParams } from './params.mjs';

const load = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url)));
const captureScreenshots = !process.argv.includes('--params-only');
const manifest = load('./manifest.json');
await Promise.all(
  manifest.map(async ({ key, illustration }) => {
    const response = await fetch(illustration.url, { signal: AbortSignal.timeout(15000) });
    assert.equal(response.status, 200, key);
    assert.equal(response.headers.get('content-type'), 'image/png', key);
    const data = Buffer.from(await response.arrayBuffer());
    const filename = `rf-email-${key.replaceAll(/[._]/g, '-')}.png`;
    assert.ok(
      data.equals(readFileSync(new URL(`./illustrations/${filename}`, import.meta.url))),
      key,
    );
  }),
);
const templates = load('../data/message-templates.json');
const renderFrom = (name) => {
  const workflow = load(`../workflows/${name}.json`);
  return new Function(
    '$',
    '$json',
    workflow.nodes.find(({ name }) => name === 'Render').parameters.jsCode,
  );
};
const standard = renderFrom('s3-render-message');
const security = renderFrom('s3x-render-message-security');
const logoUrl = 'https://rentflow.software/brand/rentflow-logo-inverse.png';
const host = 'https://rentflow.software';
const logo = await fetch(logoUrl, { signal: AbortSignal.timeout(15000) });
assert.equal(logo.headers.get('content-type'), 'image/png');
const digest = (buffer) => createHash('sha256').update(buffer).digest('hex');
assert.equal(
  digest(Buffer.from(await logo.arrayBuffer())),
  digest(
    readFileSync(
      new URL('../../../../frontend/public/brand/rentflow-logo-inverse.png', import.meta.url),
    ),
  ),
);

const vars = {
  reference: 'RF-SAMPLE',
  equipment:
    'Two cinema lighting panels, a Sony Alpha A7 IV and a wireless microphone kit with a long descriptive name',
  startAt: '2026-12-20T10:00:00Z',
  endAt: '2026-12-22T10:00:00Z',
  requestedEndAt: '2026-12-24T10:00:00Z',
  holdUntil: '2026-12-23T10:00:00Z',
  deadline: '2026-12-20T09:30:00Z',
  paymentPath: '/checkout/RF-SAMPLE',
  equipmentName: 'Sony Alpha A7 IV',
  kindLabel: 'not returned',
  remaining: 1500,
  deposit: 10000,
  amount: 25000,
  balance: 12345,
  charge: 6000,
  refunded: 14000,
  deducted: 1000,
  unitsReturned: 2,
  unitsOut: 1,
  outstanding: 2000,
  number: 'RF-DOC-SAMPLE',
  conversationId: 'a00000000000000000000000',
  message: 'The receipt image is blurred; please upload a clearer copy.',
  refundReference: 'NP-REFUND-SAMPLE',
};

const output = new URL('./preview/', import.meta.url);
mkdirSync(output, { recursive: true });
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
let header;
const sampleParams = {};
try {
  for (const entry of manifest) {
    const template = entry.key.split('.')[0];
    const definition = templates.templates[template];
    const fixture = {
      ...vars,
      ...(entry.selection && { packages: 'Wedding Package Premium' }),
      ...(entry.documentType && {
        documentType: entry.documentType,
        documentLabel: entry.templateName.split(' | ')[2].replace(/ Available$/, ''),
      }),
      ...(entry.security && {
        expiresIn: template.includes('reset') ? '30 minutes' : '24 hours',
        path: `/${template.includes('reset') ? 'reset-password' : 'verify-email'}#token=sample-only`,
      }),
    };
    const job = {
      template,
      channel: 'email',
      security: entry.security,
      vars: fixture,
      recipient: { firstName: 'Ayesha ' + 'Sample'.repeat(11) + ' <demo>' },
    };
    const select = (node) => ({
      item: { json: { Input: job, Settings: { app_base_url: host } }[node] },
    });
    const result = (entry.security ? security : standard)(select, {
      template,
      version: definition.version,
      definition: JSON.stringify({ ...definition, userContent: templates.userContent }),
    }).render;
    const { params, htmlContent, textContent, subject } = result.email;
    sampleParams[entry.key] = params;
    assert.equal(result.emailKey, entry.key);
    assert.equal(subject, entry.subject);
    assert.equal(validBrevoTemplateParams(params, entry.security ? template : null), true);
    assert.doesNotMatch(htmlContent, /\{\{|\{%|<demo>/);
    assert.match(textContent, /support@rentflow\.software/);
    assert.ok(textContent.includes(params.action_url));
    if (entry.security)
      assert.doesNotMatch(htmlContent.replace(/href="[^"]*"/g, ''), /sample-only/);
    if (entry.key === 'payment_received') assert.equal(params.highlight_amount, 'Rs 25,000');
    if (entry.key === 'payment_correction_requested') {
      assert.equal(params.action_url, `${host}/checkout/RF-SAMPLE`);
      assert.ok(params.paragraphs[0].endsWith(vars.message));
      assert.equal(params.highlight_amount, '');
    }
    if (entry.key === 'payment_refund_due') assert.equal(params.highlight_amount, 'Rs 25,000');
    if (entry.key === 'payment_refunded') {
      assert.equal(params.highlight_amount, 'Rs 25,000');
      assert.deepEqual(
        params.details.map(({ value }) => value),
        ['RF-SAMPLE', 'NP-REFUND-SAMPLE'],
      );
    }
    if (entry.key === 'deposit_settled') {
      assert.deepEqual(
        params.details.slice(1).map(({ value }) => value),
        ['Rs 14,000', 'Rs 1,000'],
      );
    }
    const source = readFileSync(new URL(`./templates/${entry.htmlFile}`, import.meta.url), 'utf8');
    const getHeader = (html) => html.match(/<!-- RentFlow header -->[\s\S]*?<\/td><\/tr>/)?.[0];
    header ??= getHeader(source);
    assert.ok(header.includes(logoUrl));
    assert.equal(getHeader(source), header);
    assert.equal(getHeader(htmlContent), header);
    assert.ok(source.includes(entry.illustration.url));
    assert.doesNotMatch(source, /<svg|<script/i);

    for (const width of [720, 375]) {
      await page.setViewportSize({ width, height: 990 });
      await page.setContent(htmlContent);
      const image = page.getByAltText('RentFlow', { exact: true });
      await image.evaluate((element) => element.decode());
      const box = await image.boundingBox();
      assert.equal(box.width, 190);
      assert.ok(Math.abs(box.x + box.width / 2 - width / 2) <= 1);
      const icon = page.getByAltText(entry.illustration.alt, { exact: true });
      await icon.evaluate((element) => element.decode());
      assert.equal(await icon.getAttribute('src'), entry.illustration.url);
      assert.equal(await icon.evaluate((element) => element.naturalWidth), 304);
      const iconBox = await icon.boundingBox();
      assert.equal(iconBox.width, 76);
      assert.equal(iconBox.height, 76);
      assert.ok(Math.abs(iconBox.x + iconBox.width / 2 - width / 2) <= 1);
      const heading = page.locator('h1');
      const headingBox = await heading.boundingBox();
      assert.ok(box.y + box.height < iconBox.y && iconBox.y + iconBox.height < headingBox.y);
      assert.equal(await heading.getAttribute('align'), 'center');
      assert.ok(
        await page
          .locator('html')
          .evaluate((element) => element.scrollWidth <= element.clientWidth),
      );
      assert.equal(await page.locator('h1').textContent(), params.heading);
      assert.equal(
        await page
          .getByRole('link', { name: params.action_label, exact: true })
          .getAttribute('href'),
        params.action_url,
      );
      if (captureScreenshots) {
        await page.screenshot({
          path: fileURLToPath(new URL(`${entry.key}-${width}.png`, output)),
          fullPage: true,
        });
      }
    }
  }

  await page.route(logoUrl, (route) => route.abort());
  for (const { illustration } of manifest) {
    await page.route(illustration.url, (route) => route.abort());
  }
  const omitted = standard(
    (node) => ({
      item: {
        json: {
          Input: { template: 'message_unread', channel: 'email', vars: {} },
          Settings: { app_base_url: host },
        }[node],
      },
    }),
    {
      template: 'message_unread',
      version: '1',
      definition: JSON.stringify(templates.templates.message_unread),
    },
  ).render.email;
  await page.setContent(omitted.htmlContent);
  assert.equal(await page.getByAltText('RentFlow').evaluate((image) => image.naturalWidth), 0);
  assert.equal(
    await page.locator('.event-illustration').evaluate((image) => image.naturalWidth),
    0,
  );
  assert.equal(await page.locator('h1').textContent(), 'A new message is waiting');
  assert.equal(omitted.params.has_details, false);
  assert.equal(omitted.params.highlight_amount, '');
  if (captureScreenshots) {
    await page.screenshot({
      path: fileURLToPath(new URL('message-unread-images-blocked.png', output)),
    });
  }
  writeFileSync(
    new URL('sample-params.json', output),
    JSON.stringify(sampleParams, null, 2) + '\n',
  );
} finally {
  await browser.close();
}
console.log(
  `Verified ${manifest.length} n8n email renders at desktop and mobile widths plus an image-blocked render.`,
);
