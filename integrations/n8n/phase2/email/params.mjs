/** Builds the exact parameter contract used by inline HTML and hosted Brevo templates. */
export function brandedEmailParams({
  title,
  greeting,
  lines,
  link,
  action,
  brand = {},
  details = [],
  highlight,
}) {
  const clean = (value) =>
    String(value ?? '')
      .replace(/\{\{|\}\}|\{%|%\}/g, '')
      .trim();
  const paragraphs = (lines ?? []).map(clean).filter(Boolean);
  const heading = clean(brand.heading || title);
  const actionLabel = clean(brand.action || action || 'Open in RentFlow');
  const rows = details.map(({ label, value }) => ({ label: clean(label), value: clean(value) }));
  return {
    heading,
    greeting: clean(greeting) || 'Hello,',
    preheader: paragraphs[0] || heading,
    paragraphs,
    status_label: brand.status || '',
    has_details: rows.length > 0,
    details: rows,
    highlight_label: highlight?.label || '',
    highlight_amount: highlight?.value || '',
    action_url: link || '',
    action_label: actionLabel,
    text_action: clean(brand.action || action || 'View'),
    note: brand.security ? '' : 'Times are Pakistan Standard Time (PKT).',
    current_year: new Date().getUTCFullYear(),
  };
}

/** Validate live click destinations before a provider checkpoint. */
export function validBrevoTemplateParams(params, securityTemplate) {
  if (!params?.heading || !params.preheader || !params.greeting || !params.paragraphs?.length)
    return false;
  // n8n's JavaScript task runner does not expose the WHATWG URL constructor.
  const match = /^https:\/\/rentflow\.software(\/(?!\/)[\w\-/.?=&%#]*)$/.exec(params.action_url);
  if (!match || match[0] !== params.action_url) return false;
  const path = match[1];
  if (!securityTemplate) return !path.includes('#');
  const route =
    securityTemplate === 'account_email_verification' ? '/verify-email' : '/reset-password';
  const prefix = route + '#token=';
  return path.startsWith(prefix) && /^[\w-]+$/.test(path.slice(prefix.length));
}
