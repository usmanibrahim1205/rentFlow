import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { openPayload } from '../../../../backend/src/modules/accountSecurity/secrets.js';
import { NotificationJob } from '../../../../backend/src/modules/automation/automation.models.js';
import { updateDeliveryControl } from '../../../../backend/src/modules/automation/control.js';
import { recordEvent } from '../../../../backend/src/modules/automation/events.js';
import { DeliveryReceipt } from '../../../../backend/src/modules/automation/n8n.models.js';
import { renderDocumentPdf } from '../../../../backend/src/modules/billing/pdf.js';
import { User } from '../../../../backend/src/modules/users/user.model.js';
import { WF } from '../ids.mjs';
import { startEnvironment, until } from './environment.mjs';
import { scenarios } from './scenarios.mjs';

const [, , runtimeDir, keyFile, recipient, reportFile, scope = 'all'] = process.argv;
if (!runtimeDir || !keyFile || !recipient || !reportFile) {
  throw new Error(
    'Usage: live-hosted-brevo.mjs <runtime dir> <key file> <approved recipient> <report file>',
  );
}
const key = readFileSync(keyFile, 'utf8').match(/xkeysib-[A-Za-z0-9_-]+/)?.[0];
assert.ok(key, 'Missing provisioning credential');
const templateIdsPath = fileURLToPath(new URL('../email/brevo-template-ids.json', import.meta.url));
const ids = JSON.parse(readFileSync(templateIdsPath, 'utf8'));
assert.ok(['all', 'invoice'].includes(scope), 'Scope must be all or invoice');
const keys =
  scope === 'invoice'
    ? ['document_issued.invoice']
    : ['account_email_verification', 'account_password_reset', 'document_issued.invoice'];
const senderEmail = 'no-reply@rentflow.software';
const report = { startedAt: new Date().toISOString(), checked: [], messages: [] };
const check = (label, ok) => {
  report.checked.push({ label, ok: Boolean(ok) });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}`);
};
const shortHash = (value) => createHash('sha256').update(value).digest('hex').slice(0, 12);
const api = async (pathname, { method = 'GET', body, pending = false } = {}) => {
  const response = await fetch('https://api.brevo.com/v3/' + pathname, {
    method,
    headers: { 'api-key': key, 'content-type': 'application/json' },
    ...(body && { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(15_000),
    redirect: 'error',
  });
  if (pending && [404, 429].includes(response.status)) return null;
  if (!response.ok)
    throw new Error(`Brevo ${method} ${pathname.split('?')[0]} returned HTTP ${response.status}`);
  return response.status === 204 ? null : response.json();
};
const accepted = async (jobId, expectedKey) => {
  const job = await until(
    async () => {
      const row = await NotificationJob.findById(jobId).lean();
      return row && !['pending', 'processing'].includes(row.status) ? row : null;
    },
    { label: expectedKey + ' provider result', ms: 90_000 },
  );
  check(
    expectedKey + ' accepted once by Brevo',
    job.status === 'delivered' &&
      job.providerStatus?.state === 'accepted' &&
      Boolean(job.providerMessageId) &&
      job.attempts.filter((attempt) => attempt.providerCalledAt).length === 1,
  );
  if (!job.providerMessageId)
    throw new Error(`${expectedKey} returned ${job.status} / ${job.lastError?.code ?? 'unknown'}`);
  return job;
};
const observed = async (job, expectedKey) => {
  const messageId = job.providerMessageId;
  const query = new URLSearchParams({ messageId: `<${messageId}>`, limit: '10' });
  const details = await until(
    async () => {
      const list = await api('smtp/emails?' + query, { pending: true });
      const match = list?.transactionalEmails?.find(
        (sent) => sent.messageId.replace(/[<>]/g, '') === messageId,
      );
      return match ? api('smtp/emails/' + encodeURIComponent(match.uuid), { pending: true }) : null;
    },
    { label: expectedKey + ' personalized email', ms: 120_000, every: 10_000 },
  );
  const html = details.body ?? '';
  check(
    expectedKey + ' delivered HTML used mapped template, personalized greeting and logo',
    details.templateId === ids[expectedKey] &&
      html.includes('Hello Avery,') &&
      /<img\b(?=[^>]*\balt=["']RentFlow["'])(?=[^>]*\bwidth=["']?190\b)/i.test(html) &&
      /bgcolor=["']#153D2B["']/i.test(html) &&
      !/\{\{|\{%/.test(html),
  );
  const event = await until(
    async () => {
      const data = await api('smtp/statistics/events?' + query, { pending: true });
      return data?.events?.find(
        (item) => item.event === 'delivered' && item.messageId.replace(/[<>]/g, '') === messageId,
      );
    },
    { label: expectedKey + ' Brevo delivered event', ms: 120_000, every: 10_000 },
  );
  report.messages.push({
    key: expectedKey,
    templateId: details.templateId,
    messageRef: shortHash(messageId),
    event: event.event,
    attachmentCount: details.attachmentCount ?? 0,
  });
  check(expectedKey + ' delivered event from Brevo', true);
  return { html, event, attachmentCount: details.attachmentCount ?? 0 };
};
let ctx;
const restore = [];
const password = 'Isolated initial ' + randomBytes(10).toString('hex');
const newPassword = 'Isolated reset ' + randomBytes(10).toString('hex');
const sampleNumber = 'INV-2026-999900';
const sampleReference = 'RF-SAMPLE';
try {
  const pdf = await renderDocumentPdf({
    title: 'Test Invoice',
    number: sampleNumber,
    issuedAt: new Date(),
    seller: { name: 'RentFlow test shop' },
    customer: { name: 'Avery Sample' },
    rental: { reference: sampleReference },
    lines: [],
    summary: [],
    total: 25000,
  });
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  console.log('Starting isolated mapped n8n instance');
  ctx = await startEnvironment({
    runtimeDir,
    live: {
      senderEmail,
      recipient,
      apiKey: key,
      templateIdsPath,
      invoicePdf: pdf.toString('base64'),
    },
    publishOnly: [
      'S1',
      'S6',
      'S3',
      'S4',
      'S1X',
      'S3X',
      'S4X',
      'S5X',
      'S2',
      'W12',
      'W0',
      'W1',
      'W2',
      'W8',
    ],
  });
  await scenarios
    .find((scenario) => scenario.name === 'setup-config-sync')
    .run({ ...ctx, check: () => {}, log: () => {}, until, shared: {} });
  for (const name of keys) {
    const id = ids[name];
    const initial = await api('smtp/templates/' + id);
    assert.equal(initial.isActive, false, `${name} must begin in draft state`);
    restore.push(id);
    await api('smtp/templates/' + id, { method: 'PUT', body: { isActive: true } });
  }
  check('only selected test drafts temporarily enabled in Brevo', true);

  const customer = ctx.client();
  const activateW13 = async () => {
    const workflow = await ctx.restCall('GET', '/workflows/' + WF.W13);
    await ctx.restCall('POST', '/workflows/' + WF.W13 + '/activate', {
      versionId: workflow.versionId,
    });
  };
  const deliverSecurity = async (purpose, pathname) => {
    const user = await User.findOne({ email: recipient }).lean();
    const job = await until(
      () =>
        NotificationJob.findOne({
          recipient: user._id,
          origin: 'security',
          'security.purpose': purpose,
        })
          .select('+secret')
          .lean(),
      { label: purpose + ' queued' },
    );
    const expectedPath = openPayload(ctx.env, job.secret).path;
    assert.ok(
      expectedPath.startsWith(pathname + '#token='),
      'Expected token fragment in issued link',
    );
    if (scope === 'all') {
      await activateW13();
      await ctx.trigger('security-delivery');
      const sent = await accepted(job._id, job.template);
      const delivered = await observed(sent, job.template);
      const link = 'https://rentflow.software' + expectedPath;
      const cta = [...delivered.html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)].find((match) =>
        /^(Verify my email|Reset password)$/.test(match[2].replace(/<[^>]*>/g, '').trim()),
      );
      const href = cta?.[1]?.match(/\bhref=["']([^"']+)/i)?.[1]?.replaceAll('&amp;', '&');
      let destination = href;
      if (href?.startsWith('https://r.mail.rentflow.software/')) {
        const response = await fetch(href, {
          redirect: 'manual',
          signal: AbortSignal.timeout(10_000),
        });
        destination = response.headers.get('location');
      }
      check(
        job.template + ' delivered CTA preserves the exact destination and token',
        destination === link,
      );
      report.checked.push({
        label: job.template + ' CTA bypasses click tracking',
        ok: href === link,
      });
      const stored = await NotificationJob.findById(job._id).select('+secret').lean();
      check(job.template + ' sealed delivery token cleared', !stored.secret);
      await ctx.restCall('POST', '/workflows/' + WF.W13 + '/deactivate');
    }
    return decodeURIComponent(expectedPath.split('#token=')[1]);
  };
  assert.equal(
    (
      await customer.post('/auth/register', {
        fullName: 'Avery Sample',
        email: recipient,
        password,
      })
    ).status,
    201,
  );
  const verifyToken = await deliverSecurity('email_verification', '/verify-email');
  const verifyOnce = await customer.post('/auth/email/verify', { token: verifyToken });
  const verifyTwice = await customer.post('/auth/email/verify', { token: verifyToken });
  check(
    'isolated email verification challenge succeeds once',
    verifyOnce.status === 200 && verifyTwice.status >= 400,
  );

  assert.equal((await customer.post('/auth/password/forgot', { email: recipient })).status, 202);
  const resetToken = await deliverSecurity('password_reset', '/reset-password');
  const resetCheck = await customer.post('/auth/password/reset/check', { token: resetToken });
  const resetOnce = await customer.post('/auth/password/reset', {
    token: resetToken,
    password: newPassword,
  });
  const resetTwice = await customer.post('/auth/password/reset', {
    token: resetToken,
    password: newPassword,
  });
  const login = await customer.post('/auth/login', { email: recipient, password: newPassword });
  check(
    'isolated reset link validates, changes password once and permits login',
    resetCheck.status === 200 &&
      resetOnce.status === 200 &&
      resetTwice.status >= 400 &&
      login.status === 200,
  );

  const user = await User.findOne({ email: recipient }).lean();
  await updateDeliveryControl(
    { channels: { email: { allowlist: [String(user._id)] } } },
    { env: ctx.env, by: 'hosted-brevo-test' },
  );
  const event = await recordEvent(null, {
    type: 'document.issued',
    customer: user._id,
    actorType: 'system',
    data: {
      reference: sampleReference,
      documentType: 'invoice',
      documentLabel: 'Invoice',
      number: sampleNumber,
      amount: 25000,
    },
  });
  const claims = { eventId: String(event._id), type: 'document.issued' };
  const push = () => ctx.postPush(claims, ctx.signPush(claims));
  await push();
  const documentJob = await until(
    () => NotificationJob.findOne({ event: event._id, channel: 'email' }).lean(),
    { label: 'document job queued' },
  );
  const docSent = await accepted(documentJob._id, 'document_issued.invoice');
  const doc = await observed(docSent, 'document_issued.invoice');
  check(
    'invoice included actual sample data and one PDF attachment',
    doc.html.includes(sampleNumber) && doc.html.includes('Rs 25,000') && doc.attachmentCount === 1,
  );

  const mid = docSent.providerMessageId;
  const ts = Math.floor(new Date(doc.event.date).getTime() / 1000);
  const webhook = (eventName, timestamp) =>
    ctx.postWebhook('brevo-events', 'X-RentFlow-Webhook-Token', ctx.secrets.brevoWebhook, {
      event: eventName,
      'message-id': `<${mid}>`,
      ts_event: timestamp,
      ts_epoch: timestamp * 1000,
    });
  await webhook('delivered', ts);
  await webhook('delivered', ts);
  await webhook('request', ts - 1);
  const tracked = await until(
    async () => {
      const job = await NotificationJob.findById(documentJob._id).lean();
      return job.providerStatus?.state === 'delivered' ? job : null;
    },
    { label: 'delivered receipt via W8' },
  );
  check(
    'actual Brevo delivery replayed through isolated W8, deduplicated and monotonic',
    Boolean(tracked.confirmedDeliveredAt) &&
      (await DeliveryReceipt.countDocuments({ providerMessageId: mid, status: 'delivered' })) === 1,
  );
  await push();
  await push();
  await ctx.trigger('event-sweep');
  const jobs = await NotificationJob.find({ event: event._id, channel: 'email' }).lean();
  check(
    'replayed event kept one job and one live provider call',
    jobs.length === 1 && jobs[0].attempts.filter((item) => item.providerCalledAt).length === 1,
  );
} catch (error) {
  report.error = String(error.message)
    .replaceAll(key, '[redacted]')
    .replaceAll(recipient, '[recipient]');
  console.error(report.error);
} finally {
  for (const id of restore) {
    try {
      await api('smtp/templates/' + id, { method: 'PUT', body: { isActive: false } });
      check(
        `test draft ${id} restored to inactive`,
        (await api('smtp/templates/' + id)).isActive === false,
      );
    } catch {
      check(`test draft ${id} restored to inactive`, false);
    }
  }
  if (ctx) {
    await ctx.stop();
    ctx.cleanupN8nFolder();
  }
  report.finishedAt = new Date().toISOString();
  writeFileSync(reportFile, JSON.stringify(report, null, 2) + '\n');
  process.exitCode = report.error || report.checked.some(({ ok }) => !ok) ? 1 : 0;
}
