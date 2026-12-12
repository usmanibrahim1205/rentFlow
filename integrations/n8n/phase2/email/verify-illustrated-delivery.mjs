import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

const manifest = JSON.parse(readFileSync(new URL('./manifest.json', import.meta.url)));
const samples = JSON.parse(readFileSync(new URL('./preview/sample-params.json', import.meta.url)));
const key = process.env.BREVO_API_KEY;
const recipient = process.env.RF_LIVE_TEST_RECIPIENT;
assert.ok(key && recipient, 'Set the existing Brevo credential and approved test recipient.');
const chosen = ['reservation_received', 'reservation_confirmed', 'account_password_reset'];
const run = new Date()
  .toISOString()
  .replace(/[-:TZ.]/g, '')
  .slice(0, 14);
const headers = { 'api-key': key, 'content-type': 'application/json' };
const report = { tests: [], restoredInactive: [] };
const sent = [];
const recheck = [];
const approvedLogo = readFileSync(
  new URL('../../../../frontend/public/brand/rentflow-logo-inverse.png', import.meta.url),
);

async function api(path, { method = 'GET', body, pending = false } = {}) {
  const response = await fetch('https://api.brevo.com/v3/' + path, {
    method,
    headers,
    ...(body && { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(20_000),
    redirect: 'error',
  });
  if (pending && [404, 429].includes(response.status)) return null;
  assert.ok(response.ok, `Brevo ${method} ${path.split('?')[0]} returned ${response.status}`);
  return response.status === 204 ? null : response.json();
}

async function deliveredImage(html, alt, width) {
  const image = [...html.matchAll(/<img\b[^>]*>/gi)]
    .map(([tag]) => tag)
    .find((tag) => tag.includes(`alt="${alt}"`) || tag.includes(`alt='${alt}'`));
  assert.ok(image, `Missing delivered image with alt text ${alt}`);
  assert.equal(Number(image.match(/\bwidth=["']?(\d+)/i)?.[1]), width, alt);
  let url = new URL(image.match(/\bsrc=["']([^"']+)/i)[1].replaceAll('&amp;', '&'));
  const allowedHosts = [
    'rentflow.software',
    'img.mailinblue.com',
    'r.mail.rentflow.software',
    'img-cache.net',
  ];
  for (let redirect = 0; redirect < 4; redirect += 1) {
    assert.ok(
      url.protocol === 'https:' && allowedHosts.includes(url.hostname),
      'Unexpected media host',
    );
    const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(15_000) });
    const next = response.headers.get('location');
    if (next) {
      url = new URL(next, url);
      continue;
    }
    assert.ok(
      response.ok && response.headers.get('content-type')?.startsWith('image/png'),
      'Delivered asset was not a PNG',
    );
    return Buffer.from(await response.arrayBuffer());
  }
  throw new Error('Brevo media redirect did not resolve');
}

try {
  for (const name of chosen) {
    const entry = manifest.find(({ key }) => key === name);
    const id = entry.brevoTemplateId;
    const path = 'smtp/templates/' + id;
    const local = readFileSync(
      new URL('./templates/' + entry.htmlFile, import.meta.url),
      'utf8',
    ).trim();
    const template = await api(path);
    assert.equal(template.isActive, false, `Test draft ${id} must begin inactive`);
    assert.equal(template.htmlContent.replaceAll('\r\n', '\n').trim(), local);
    recheck.push(id);
    try {
      await api(path, { method: 'PUT', body: { isActive: true } });
      const result = await api('smtp/email', {
        method: 'POST',
        body: {
          to: [{ email: recipient, ...(entry.security && { contactPixelTrackingConsent: false }) }],
          templateId: id,
          params: samples[name],
          subject: `[Illustration test] ${entry.subject}`,
          tags: ['rentflow', 'illustrations-' + run],
        },
      });
      assert.ok(result.messageId, 'Brevo returned no accepted message ID');
      sent.push({ entry, messageId: result.messageId });
      console.log(`Accepted one approved illustration test for template ${id}`);
    } finally {
      await api(path, { method: 'PUT', body: { isActive: false } });
      assert.equal((await api(path)).isActive, false);
      report.restoredInactive.push(id);
    }
  }

  for (const { entry, messageId } of sent) {
    const deadline = Date.now() + 120_000;
    let delivered;
    while (Date.now() < deadline) {
      const query = new URLSearchParams({ messageId, limit: '10' });
      const list = await api('smtp/emails?' + query, { pending: true });
      const message = list?.transactionalEmails?.find((item) => item.messageId === messageId);
      const details =
        message &&
        (await api('smtp/emails/' + encodeURIComponent(message.uuid), { pending: true }));
      if (details?.events?.some(({ name }) => name === 'delivered')) {
        delivered = details;
        break;
      }
      await delay(8000);
    }
    assert.ok(delivered, `No delivered confirmation for template ${entry.brevoTemplateId}`);
    assert.equal(delivered.templateId, entry.brevoTemplateId);
    assert.equal(delivered.email.toLowerCase(), recipient.toLowerCase());
    assert.ok(delivered.body.includes(samples[entry.key].heading));
    assert.doesNotMatch(delivered.body, /\{\{|\{%/);
    assert.ok((await deliveredImage(delivered.body, 'RentFlow', 190)).equals(approvedLogo));
    const file = `rf-email-${entry.key.replaceAll(/[._]/g, '-')}.png`;
    const approvedIcon = readFileSync(new URL('./illustrations/' + file, import.meta.url));
    assert.ok(
      (await deliveredImage(delivered.body, entry.illustration.alt, 76)).equals(approvedIcon),
    );
    report.tests.push({
      templateId: entry.brevoTemplateId,
      messageRef: createHash('sha256').update(messageId).digest('hex').slice(0, 12),
      delivered: true,
      personalizedHeading: true,
      exactLogoAndIllustration: true,
    });
    console.log(
      `Verified delivered template ${entry.brevoTemplateId}, personalized heading and exact CDN images`,
    );
  }
} catch (error) {
  report.error = error.message.replaceAll(key, '[redacted]').replaceAll(recipient, '[recipient]');
  console.error(report.error);
  process.exitCode = 1;
} finally {
  for (const id of recheck.filter((id) => !report.restoredInactive.includes(id))) {
    const path = 'smtp/templates/' + id;
    try {
      await api(path, { method: 'PUT', body: { isActive: false } });
      if ((await api(path)).isActive === false) report.restoredInactive.push(id);
    } catch {
      console.error(`Check draft ${id} reached its original inactive state.`);
    }
  }
  writeFileSync(
    new URL('./preview/illustration-delivery-verification.json', import.meta.url),
    JSON.stringify(report, null, 2) + '\n',
  );
}
