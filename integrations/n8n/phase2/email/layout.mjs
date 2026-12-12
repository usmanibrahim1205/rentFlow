/** Shared by the Brevo template generator and the n8n inline delivery path. */
export function brandedEmailLayout(
  params,
  { hosted = false, tone = 'neutral', illustration } = {},
) {
  const escape = (value) =>
    String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  const field = (name) => (hosted ? '{{ params.' + name + ' }}' : escape(params[name]));
  const when = (name, content) =>
    hosted ? `{% if params.${name} %}${content}{% endif %}` : params[name] ? content : '';
  const each = (name, render) =>
    hosted
      ? `{% for item in params.${name} %}${render(null)}{% endfor %}`
      : (params[name] ?? []).map(render).join('');
  const paragraph = (value) =>
    `<p style="margin:0 0 16px;color:#606860;font-size:15px;line-height:24px;overflow-wrap:anywhere">${value}</p>`;
  const row = (item) => {
    const label = hosted ? '{{ item.label }}' : escape(item.label);
    const value = hosted ? '{{ item.value }}' : escape(item.value);
    return `<tr><th scope="row" align="left" width="36%" style="padding:10px 12px;border-bottom:1px solid #E2E7DE;color:#606860;font-weight:400">${label}</th>
    <td align="left" style="padding:10px 12px;border-bottom:1px solid #E2E7DE;overflow-wrap:anywhere;font-weight:600">${value}</td></tr>`;
  };
  const colors = {
    neutral: ['#E8EFE3', '#153D2B'],
    success: ['#E8EFE3', '#276749'],
    warning: ['#FAEFDD', '#754B12'],
    error: ['#FBE9E7', '#B42318'],
  };
  const [badgeBackground, badgeText] = colors[tone] ?? colors.neutral;
  const illustrationHtml = illustration
    ? `<table role="presentation" align="center" cellspacing="0" cellpadding="0" border="0">
    <tr><td align="center" style="padding:0 0 18px">
      <img src="${escape(illustration.url)}" alt="${escape(illustration.alt)}" class="event-illustration" width="76" height="76" style="display:block;width:76px;height:76px;border:0;border-radius:50%;color:#153D2B;font:12px Arial,Helvetica,sans-serif">
    </td></tr>
  </table>`
    : '';
  return `<!doctype html>
<html lang="en"><head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${field('heading')}</title>
<style>
  @media only screen and (max-width:620px) {
    .outer { padding:12px !important }
    .content { padding:24px !important }
    .heading { font-size:26px !important }
    .button { display:block !important; text-align:center !important }
  }
</style>
</head>
<body style="margin:0;padding:0;background-color:#F6F5EF;color:#18251D;font-family:Inter,Arial,Helvetica,sans-serif;-webkit-text-size-adjust:100%">
<div style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;mso-hide:all">${field('preheader')}</div>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#F6F5EF">
<tr><td class="outer" align="center" style="padding:32px 16px">
<!--[if mso]><table role="presentation" width="600" align="center" cellspacing="0" cellpadding="0" border="0"><tr><td><![endif]-->
<table role="presentation" align="center" width="100%" cellspacing="0" cellpadding="0" border="0" style="width:100%;max-width:600px">
<!-- RentFlow header -->
<tr><td align="center" bgcolor="#153D2B" style="padding:32px 24px;background-color:#153D2B;border-radius:16px 16px 0 0">
  <img src="https://rentflow.software/brand/rentflow-logo-inverse.png" alt="RentFlow" width="190" height="35" style="display:block;margin:0 auto;width:190px;max-width:100%;height:auto;border:0;color:#FFFFFF;font:700 18px Arial,Helvetica,sans-serif">
</td></tr>
<tr><td class="content" bgcolor="#FFFFFF" style="padding:36px 40px;background-color:#FFFFFF">
  ${illustrationHtml}
  <h1 class="heading" align="center" style="margin:0 0 20px;text-align:center;color:#153D2B;font:700 30px/1.25 Manrope,Arial,Helvetica,sans-serif;overflow-wrap:anywhere">${field('heading')}</h1>
  ${when('status_label', `<table role="presentation" align="center" cellspacing="0" cellpadding="0" border="0" style="margin:0 auto 20px"><tr><td bgcolor="${badgeBackground}" style="padding:7px 12px;border-radius:24px;font-size:13px;font-weight:700;color:${badgeText}">${field('status_label')}</td></tr></table>`)}
  <p style="margin:0 0 12px;font-size:15px;line-height:24px;overflow-wrap:anywhere">${field('greeting')}</p>
  ${each('paragraphs', (item) => paragraph(hosted ? '{{ item }}' : escape(item)))}
  ${when('has_details', `<table width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#F6F5EF" style="table-layout:fixed;margin:8px 0 20px;border:1px solid #E2E7DE;border-radius:12px;font-size:14px;line-height:21px">${each('details', row)}</table>`)}
  ${when('highlight_amount', `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:0 0 20px"><tr><td align="center" bgcolor="#E8EFE3" style="padding:20px;border-radius:12px;color:#153D2B"><p style="margin:0 0 6px;font-size:13px">${field('highlight_label')}</p><p style="margin:0;font-size:30px;font-weight:700">${field('highlight_amount')}</p></td></tr></table>`)}
  ${when('action_url', `<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:24px 0"><tr><td bgcolor="#153D2B" style="border-radius:40px;mso-padding-alt:14px 24px"><a class="button" href="${field('action_url')}" style="display:inline-block;padding:14px 24px;mso-padding-alt:0;border-radius:40px;color:#FFFFFF;font-size:15px;font-weight:700;text-decoration:none">${field('action_label')}</a></td></tr></table>`)}
  ${when('note', paragraph(field('note')))}
  <p style="margin:24px 0 0;padding-top:20px;border-top:1px solid #E2E7DE;font-size:14px;color:#606860">Need a hand? <a href="mailto:support@rentflow.software" style="color:#153D2B">support@rentflow.software</a></p>
</td></tr>
<tr><td align="center" bgcolor="#E8EFE3" style="padding:24px;border-radius:0 0 16px 16px;color:#606860;font-size:12px;line-height:20px">
  Everything your event needs.<br>
  <a href="https://rentflow.software" style="color:#153D2B">Website</a> &middot;
  <a href="https://rentflow.software/privacy" style="color:#153D2B">Privacy</a> &middot;
  <a href="https://rentflow.software/terms" style="color:#153D2B">Terms</a><br>
  &copy; ${field('current_year')} RentFlow. All rights reserved.
</td></tr>
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table>
</body></html>
`;
}

export function emailText(params, hosted = false) {
  if (hosted) {
    return `{{ params.heading }}

{{ params.greeting }}

{% for item in params.paragraphs %}{{ item }}
{% endfor %}
{% if params.status_label %}{{ params.status_label }}
{% endif %}{% for item in params.details %}{{ item.label }}: {{ item.value }}
{% endfor %}{% if params.highlight_amount %}{{ params.highlight_label }}: {{ params.highlight_amount }}
{% endif %}{% if params.action_url %}{{ params.action_label }}: {{ params.action_url }}
{% endif %}{% if params.note %}{{ params.note }}
{% endif %}
RentFlow | support@rentflow.software
`;
  }
  return [
    params.greeting,
    '',
    ...params.paragraphs,
    ...(params.status_label ? [params.status_label] : []),
    ...params.details.map(({ label, value }) => `${label}: ${value}`),
    ...(params.highlight_amount ? [`${params.highlight_label}: ${params.highlight_amount}`] : []),
    '',
    ...(params.action_url ? [`${params.text_action}: ${params.action_url}`, ''] : []),
    ...(params.note ? [params.note, ''] : []),
    'RentFlow | support@rentflow.software',
  ].join('\n');
}
