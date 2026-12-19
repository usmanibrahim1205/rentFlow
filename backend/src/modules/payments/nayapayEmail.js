import { createHash } from 'node:crypto';
import { sanitizeText } from '../ai/responses.js';
import { normalizeTxnId } from './audit.js';
import {
  normalizeAccount,
  normalizeAmount,
  normalizeCurrency,
  normalizeDateTime,
  normalizeInstitution,
  normalizeName,
} from './receiptExtraction.js';

/**
 * NayaPay notification emails: who sent them (authentication) and what they say
 * (deterministic parsing). No AI is involved, and nothing here decides a match.
 */

// ---- authentication ---------------------------------------------------------------------

/** Gmail's own verdicts are recorded under this authserv-id. Anything else is ignored. */
export const GMAIL_AUTHSERV_ID = 'mx.google.com';

const headerValues = (headers, name) =>
  headers.filter((h) => h.name.toLowerCase() === name).map((h) => h.value);

/** Removes RFC 5322 comments, e.g. "(p=REJECT sp=REJECT dis=NONE)". */
const stripComments = (value) => {
  let out = value;
  for (let i = 0; i < 5 && /\([^()]*\)/.test(out); i += 1) out = out.replace(/\([^()]*\)/g, ' ');
  return out;
};

/** Parses one Authentication-Results header into { authservId, results: [{ method, result, props }] }. */
export function parseAuthenticationResults(value) {
  const parts = stripComments(String(value))
    .replace(/\s+/g, ' ')
    .split(';')
    .map((p) => p.trim())
    .filter(Boolean);
  const authservId = (parts.shift() ?? '').split(' ')[0].toLowerCase();
  const results = parts.map((part) => {
    const [head, ...rest] = part.split(' ');
    const [method, result] = head.toLowerCase().split('=');
    const props = {};
    for (const token of rest) {
      const eq = token.indexOf('=');
      if (eq > 0)
        props[token.slice(0, eq).toLowerCase()] = token.slice(eq + 1).replace(/^"|"$/g, '');
    }
    return { method, result: result ?? null, props };
  });
  return { authservId, results };
}

/** The single address of a From header, or null when absent / several / malformed. */
export function fromAddress(value) {
  if (!value) return null;
  const addresses = String(value).match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) ?? [];
  const unique = [...new Set(addresses.map((a) => a.toLowerCase()))];
  return unique.length === 1 ? unique[0] : null;
}

const domainOf = (value) =>
  String(value ?? '')
    .toLowerCase()
    .replace(/^.*@/, '')
    .replace(/[>\s]/g, '') || null;
/** Relaxed alignment: equal, or one a subdomain of the other. */
const aligned = (a, b) =>
  Boolean(a && b) && (a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`));
const trusted = (domain, list) => list.some((d) => domain === d || domain.endsWith(`.${d}`));

/**
 * Decides whether an email really comes from NayaPay, from the verdicts Gmail
 * recorded when it received the message (the topmost Authentication-Results by
 * mx.google.com; lower ones can be forged by the sender). The From address alone
 * is never enough.
 *
 *   pass       From domain is trusted, an aligned DKIM signature passed, and DMARC
 *              passed for that domain (or, where DMARC is absent, aligned SPF passed);
 *              delivered to the configured mailbox; not a forward.
 *   fail       an explicit failure (DMARC/DKIM/SPF fail, untrusted or invalid From).
 *   uncertain  anything else. Both fail and uncertain go to review, never to matching.
 */
export function authenticateEmail(headers, { trustedDomains = [], mailbox = null } = {}) {
  const reasons = [];
  const from = fromAddress(headerValues(headers, 'from')[0]);
  const fromDomain = domainOf(from);
  const top = headerValues(headers, 'authentication-results')[0];
  const ar = top ? parseAuthenticationResults(top) : null;
  const gmail = ar?.authservId === GMAIL_AUTHSERV_ID ? ar : null;
  const of = (method) => gmail?.results.filter((r) => r.method === method) ?? [];
  const dkims = of('dkim');
  const spf = of('spf')[0] ?? null;
  const dmarc = of('dmarc')[0] ?? null;
  const dkimDomain = (r) => domainOf(r.props['header.d'] ?? r.props['header.i']);
  const alignedDkim = dkims.find((r) => r.result === 'pass' && aligned(dkimDomain(r), fromDomain));
  const spfAligned =
    spf?.result === 'pass' && aligned(domainOf(spf.props['smtp.mailfrom']), fromDomain);

  let verdict = 'pass';
  const failWith = (reason) => {
    verdict = 'fail';
    reasons.push(reason);
  };
  const doubt = (reason) => {
    if (verdict === 'pass') verdict = 'uncertain';
    reasons.push(reason);
  };

  if (!trustedDomains.length) doubt('trusted_domains_not_configured');
  if (headerValues(headers, 'from').length !== 1 || !from) failWith('from_invalid');
  else if (trustedDomains.length && !trusted(fromDomain, trustedDomains))
    failWith('from_untrusted');
  if (!gmail) doubt('gmail_verdict_missing');
  if (dmarc?.result === 'fail') failWith('dmarc_fail');
  if (dkims.some((r) => r.result === 'fail' && aligned(dkimDomain(r), fromDomain)) && !alignedDkim)
    failWith('dkim_fail');
  if (spf?.result === 'fail' && !alignedDkim) failWith('spf_fail');
  if (gmail && !alignedDkim) doubt('dkim_not_aligned');
  if (gmail) {
    if (dmarc?.result === 'pass') {
      if (domainOf(dmarc.props['header.from']) !== fromDomain) doubt('dmarc_domain_mismatch');
    } else if (!spfAligned) doubt('dmarc_missing_and_spf_not_aligned');
  }
  if (mailbox) {
    const delivered = headerValues(headers, 'delivered-to').map((v) => v.trim().toLowerCase());
    if (!delivered.includes(mailbox)) doubt('wrong_mailbox');
  }
  if (/^\s*(fwd?|fw)\s*:/i.test(decodeMimeWords(headerValues(headers, 'subject')[0] ?? '')))
    doubt('forwarded');

  return {
    verdict,
    verified: verdict === 'pass',
    reasons,
    from: from ?? '',
    fromDomain,
    dkim: alignedDkim ? `pass:${dkimDomain(alignedDkim)}` : (dkims[0]?.result ?? null),
    spf: spf?.result ?? null,
    dmarc: dmarc?.result ?? null,
  };
}

// ---- parsing ------------------------------------------------------------------------------

/**
 * The NayaPay incoming-payment email, as observed in a genuine notification
 * (synthetic regression fixture: tests/fixtures/nayapay/incoming-raast.json):
 *
 *   From     NayaPay <service@nayapay.com>   (DKIM d=nayapay.com, SPF and DMARC p=REJECT pass)
 *   Subject  "You got Rs. <amount> from <sender name> 🎉"   (RFC 2047 encoded)
 *   Body     HTML only (the text/plain part is blank). A summary card prints the sender name,
 *            "<bank>-<last 4>", the transaction time ("19 Dec 2026, 12:47 AM", no label) and the
 *            amount; then label/value rows: Amount Received, Service Fee (Incl. Tax), Total
 *            Amount, Transaction ID, Source Acc. Title, Source Bank, Raast ID / IBAN (masked
 *            "●●●●1234"), Destination Acc. Title, Channel. No destination account number.
 *
 * Only that shape from that sender is an incoming payment. Anything else that still looks like
 * one ("You got …" or an "Amount Received" row) is kept for review rather than ignored, so a
 * changed layout can never silently drop money; other NayaPay mail (promotions, statements,
 * outgoing or failed transfers, none of which carry these markers) is ignored.
 *
 * Shape: { version, kinds: [{ kind, from?, subject?, body? }] (first match wins),
 *          labels: { <field>: RegExp[] }, unlabelled: { <field>: { line, before } } }
 */
const INCOMING_WORDING =
  /^(?!.*\b(?:sent|send|failed|declined|reversed|unsuccessful)\b)(?=.*\bRs\.?\s?\d)(?=.*\b(?:got|received|credited|incoming|deposited)\b)/i;
const ROW = (label) => new RegExp(`^${label}$`, 'i');
export const NAYAPAY_EMAIL_FORMAT = Object.freeze({
  version: 'nayapay-incoming-2026-12',
  kinds: [
    {
      kind: 'incoming_payment',
      from: /^service@nayapay\.com$/,
      subject: /^You got Rs\.? ?[\d,]+(?:\.\d{1,2})? from \S/i,
      body: /^Amount Received$/im,
    },
    { kind: 'unknown', subject: /^You got\b/i },
    { kind: 'unknown', body: /^Amount Received$/im },
    // Safety net if NayaPay rewords its mail: anything that still reads like money coming IN
    // (an Rs amount with received/credited wording, or such a body row) goes to review, so a
    // new subject or layout can never silently drop a payment. Outgoing/failed stay out.
    { kind: 'unknown', subject: INCOMING_WORDING },
    {
      kind: 'unknown',
      body: /^(?:Amount Credited|Received Amount|Credited Amount|Money Received)\b/im,
    },
    { kind: 'other' },
  ],
  labels: {
    amount: [ROW('Amount Received')],
    serviceFee: [ROW('Service Fee(?: \\(Incl\\. Tax\\))?')],
    totalAmount: [ROW('Total Amount')],
    providerTxnId: [ROW('Transaction ID')],
    senderAccountTitle: [ROW('Source Acc\\. Title')],
    sourceInstitution: [ROW('Source Bank')],
    senderAccount: [ROW('Raast ID / IBAN')],
    destinationAccountTitle: [ROW('Destination Acc\\. Title')],
    destinationAccount: [ROW('Destination (?:Raast ID / IBAN|Account(?: Number)?)')],
    channel: [ROW('Channel')],
  },
  unlabelled: {
    // The card's time line, before the first section heading.
    transactionAt: {
      line: /^\d{1,2} [A-Za-z]{3} \d{4}, \d{1,2}:\d{2} ?[AP]M$/i,
      before: /^AMOUNT DETAILS$/i,
    },
  },
});

export const EMAIL_FIELDS = Object.freeze([
  'amount',
  'currency',
  'serviceFee',
  'totalAmount',
  'providerTxnId',
  'senderAccountTitle',
  'sourceInstitution',
  'senderAccount',
  'destinationAccountTitle',
  'destinationAccount',
  'channel',
  'transactionAt',
]);
export const REQUIRED_EMAIL_FIELDS = Object.freeze(['amount', 'providerTxnId']);

const ENTITIES = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'" };

/** Email HTML → plain lines (table cells separated by a tab, rows by a newline). */
export function htmlToText(html) {
  return String(html ?? '')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(head|style|script|title)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h[1-6]|table|section)>/gi, '\n')
    .replace(/<\/(td|th)>/gi, '\t')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(#\d+|#x[0-9a-f]+|[a-z0-9]+);/gi, (m, e) => {
      if (e[0] === '#') {
        const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
        return Number.isFinite(code) && code > 0 && code < 0x110000
          ? String.fromCodePoint(code)
          : ' ';
      }
      return ENTITIES[e.toLowerCase()] ?? ' ';
    });
}

/** Trimmed, non-empty lines with inner whitespace collapsed (tabs kept as cell breaks). */
export function emailLines(text) {
  return String(text ?? '')
    .replace(/\r/g, '')
    .split('\n')
    .map((line) =>
      line
        .replace(/[ \u00a0\f\v]+/g, ' ')
        .replace(/ ?\t[ \t]*/g, '\t')
        .replace(/^\t+|\t+$/g, '')
        .trim(),
    )
    .filter(Boolean);
}

const clean = (value) => sanitizeText(value).replace(/\s+/g, ' ').slice(0, 160) || null;

/** The value printed after `label`: on the same line (after ":" / "-" / a cell break) or the next line. */
function valueAfter(lines, patterns) {
  for (let i = 0; i < lines.length; i += 1) {
    for (const pattern of patterns) {
      const m = lines[i].match(pattern);
      if (!m || m.index !== 0) continue;
      const rest = lines[i]
        .slice(m[0].length)
        .replace(/^[\s:：\-–—\t]+/, '')
        .trim();
      if (rest) return rest.split('\t')[0];
      if (lines[i + 1]) return lines[i + 1].split('\t')[0];
    }
  }
  return null;
}

/** Digest of the visible text (forwarded-copy detection, audit). */
export const contentDigestOf = (lines) =>
  createHash('sha256').update(lines.join('\n')).digest('hex');

/**
 * Parses a NayaPay notification deterministically. Unavailable fields are null,
 * never inferred; printed text is kept beside the normalised value.
 * Returns { kind, parserVersion, fields: { raw, normalized }, missingFields, problems }.
 */
/** Decodes RFC 2047 encoded words (UTF-8, Q or B), e.g. NayaPay's encoded subject. */
export function decodeMimeWords(value) {
  return String(value ?? '')
    .replace(/\?=\s+=\?/g, '?==?')
    .replace(/=\?utf-8\?([qb])\?([^?]*)\?=/gi, (m, enc, data) => {
      try {
        if (enc.toLowerCase() === 'b') return Buffer.from(data, 'base64').toString('utf8');
        const bytes = data
          .replace(/_/g, ' ')
          .replace(/=([0-9a-f]{2})/gi, (x, h) => String.fromCharCode(parseInt(h, 16)));
        return Buffer.from(bytes, 'latin1').toString('utf8');
      } catch {
        return m;
      }
    });
}

/** A line matching `line` that appears before the first line matching `before`. */
function unlabelledValue(lines, { line, before }) {
  for (const candidate of lines) {
    if (before.test(candidate)) return null;
    if (line.test(candidate)) return candidate;
  }
  return null;
}

/** "●●●●1234" / "****1234" → "XXXX1234" (masking kept visible, never filled in). */
const maskedAccount = (raw) => (raw ? normalizeAccount(raw.replace(/[●•*]/g, 'X')) : null);
const money = (raw) => normalizeAmount(raw);

export function parseNayapayEmail(
  { subject = '', from = '', text = '' },
  format = NAYAPAY_EMAIL_FORMAT,
) {
  const lines = emailLines(text);
  if (!format) {
    return {
      kind: 'unknown',
      parserVersion: null,
      fields: null,
      missingFields: [...EMAIL_FIELDS],
      problems: ['format_not_configured'],
      lines,
    };
  }
  const body = lines.join('\n');
  const kind =
    format.kinds.find(
      (k) =>
        (!k.from || k.from.test(from)) &&
        (!k.subject || k.subject.test(subject)) &&
        (!k.body || k.body.test(body)),
    )?.kind ?? 'unknown';
  const raw = Object.fromEntries(
    EMAIL_FIELDS.map((f) => {
      if (format.labels[f]) return [f, clean(valueAfter(lines, format.labels[f]))];
      if (format.unlabelled?.[f]) return [f, clean(unlabelledValue(lines, format.unlabelled[f]))];
      return [f, null];
    }),
  );
  const normalized = {
    amount: money(raw.amount),
    currency: normalizeCurrency(raw.currency, raw.amount),
    serviceFee: money(raw.serviceFee),
    totalAmount: money(raw.totalAmount),
    providerTxnId: normalizeTxnId(raw.providerTxnId),
    senderAccountTitle: normalizeName(raw.senderAccountTitle),
    sourceInstitution: normalizeInstitution(raw.sourceInstitution),
    senderAccount: maskedAccount(raw.senderAccount),
    destinationAccountTitle: normalizeName(raw.destinationAccountTitle),
    destinationAccount: maskedAccount(raw.destinationAccount),
    channel: raw.channel ? raw.channel.toLowerCase() : null,
    transactionAt: normalizeDateTime(raw.transactionAt),
  };
  const problems = [];
  for (const f of EMAIL_FIELDS) {
    if (raw[f] && normalized[f] === null) problems.push(`${f}_unreadable`);
  }
  if (normalized.amount !== null && !Number.isSafeInteger(normalized.amount))
    problems.push('amount_not_whole');
  // A fee, or a total that differs from the amount, makes "what was credited" ambiguous.
  if (normalized.serviceFee) problems.push('service_fee_charged');
  if (
    normalized.totalAmount !== null &&
    normalized.amount !== null &&
    normalized.totalAmount !== normalized.amount
  )
    problems.push('total_differs_from_amount');
  // The subject repeats the amount; a disagreement means the layout is not what we expect.
  const stated = subject.match(/Rs\.? ?([\d,]+(?:\.\d{1,2})?)/i);
  if (kind === 'incoming_payment' && stated && money(stated[1]) !== normalized.amount)
    problems.push('subject_amount_mismatch');
  return {
    kind,
    parserVersion: format.version,
    fields: { raw, normalized },
    missingFields: EMAIL_FIELDS.filter((f) => normalized[f] === null),
    problems,
    lines,
  };
}
