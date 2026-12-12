import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { brandedEmailLayout, emailText } from './layout.mjs';

export const catalogue = JSON.parse(readFileSync(new URL('./catalogue.json', import.meta.url)));
const illustrations = JSON.parse(
  readFileSync(new URL('./hosted-illustrations.json', import.meta.url)),
);
const routing = JSON.parse(readFileSync(new URL('../data/routing-rules.json', import.meta.url)));
const base = new URL('./templates/', import.meta.url);
const manifestFile = new URL('./manifest.json', import.meta.url);
const priorEntries = existsSync(manifestFile)
  ? new Map(JSON.parse(readFileSync(manifestFile)).map((entry) => [entry.key, entry]))
  : new Map();
mkdirSync(base, { recursive: true });

const securityEvents = {
  account_email_verification: ['email_verification (signup, resend, change email)'],
  account_password_reset: ['password_reset'],
};
const entries = Object.entries(catalogue).map(([key, variant]) => {
  const template = key.split('.')[0];
  const item = { ...catalogue[template], ...variant };
  const illustration = illustrations[key];
  if (!illustration?.url?.startsWith('https://') || !illustration.alt) {
    throw new Error(`Missing public PNG or alt text for ${key}`);
  }
  const html = brandedEmailLayout(null, { hosted: true, tone: item.tone, illustration });
  const htmlFile = `${key}.html`;
  const textFile = `${key}.txt`;
  const templateName = `RentFlow | ${item.category} | ${item.event} | V1`;
  const prior = priorEntries.get(key);
  writeFileSync(new URL(htmlFile, base), html);
  writeFileSync(new URL(textFile, base), emailText(null, true));
  return {
    key,
    eventTypes:
      securityEvents[template] ??
      routing.rules
        .filter((rule) => rule.template === template && rule.channels.includes('email'))
        .map((rule) => rule.eventType),
    ...(template === 'document_issued' && key !== template && { documentType: key.split('.')[1] }),
    ...(key === 'waitlist_available.package' && { selection: 'includes packages' }),
    templateName,
    subject: item.subject,
    sender: { name: 'RentFlow', email: 'no-reply@rentflow.software' },
    replyTo: 'support@rentflow.software',
    security: Boolean(item.security),
    htmlFile,
    textFile,
    illustration,
    ...(prior?.templateName === templateName &&
      Number.isSafeInteger(prior.brevoTemplateId) && { brevoTemplateId: prior.brevoTemplateId }),
  };
});

if (entries.some(({ eventTypes }) => !eventTypes.length)) {
  throw new Error('Each branded template must have an existing email route');
}
for (const rule of routing.rules.filter(({ channels }) => channels.includes('email'))) {
  if (!Object.hasOwn(catalogue, rule.template))
    throw new Error(`Missing template for ${rule.eventType}`);
}
writeFileSync(manifestFile, JSON.stringify(entries, null, 2) + '\n');
console.log(`Generated ${entries.length} Brevo HTML and plain-text sources`);
