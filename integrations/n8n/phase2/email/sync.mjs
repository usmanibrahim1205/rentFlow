import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const manifest = JSON.parse(readFileSync(new URL('./manifest.json', import.meta.url)));
const mode = process.argv[2] ?? 'list';
const activationKeys = new Set(process.argv.slice(3));
const apiKey = process.env.BREVO_API_KEY;
const previewEmail = process.env.RF_LIVE_TEST_RECIPIENT;
const priorSources = process.env.RF_PREVIOUS_EMAIL_SOURCES;
// These two dashboard drafts predate provisioning and use the sender's default reply address.
const originalDrafts = { reservation_received: 1, reservation_confirmed: 2 };
if (!['list', 'create', 'update', 'preview', 'activate'].includes(mode) || !apiKey) {
  console.error(
    'Use list, create, update, preview or activate with the existing authenticated BREVO_API_KEY.',
  );
  process.exit(2);
}
if (
  mode === 'activate' &&
  (!activationKeys.size || [...activationKeys].some((key) => !manifest.some((e) => e.key === key)))
) {
  console.error('Specify the catalogue keys to preview and activate.');
  process.exit(2);
}
if (['preview', 'activate'].includes(mode) && !previewEmail) {
  console.error('Set RF_LIVE_TEST_RECIPIENT to the approved preview contact.');
  process.exit(2);
}

async function request(path, body, method = body ? 'POST' : 'GET') {
  const response = await fetch('https://api.brevo.com/v3/' + path, {
    method,
    headers: { 'api-key': apiKey, accept: 'application/json', 'content-type': 'application/json' },
    ...(body && { body: JSON.stringify(body) }),
    redirect: 'error',
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    throw new Error(`Brevo ${method} ${path.split('?')[0]} returned HTTP ${response.status}`);
  }
  return response.status === 204 ? null : response.json();
}

const normalized = (html) => html?.replaceAll('\r\n', '\n').trim();
try {
  const samples = ['preview', 'activate'].includes(mode)
    ? JSON.parse(readFileSync(new URL('./preview/sample-params.json', import.meta.url)))
    : null;
  const existing = new Map();
  const limit = 100;
  for (let offset = 0; ; offset += limit) {
    const page = await request(`smtp/templates?limit=${limit}&offset=${offset}`);
    const templates = page.templates ?? [];
    for (const template of templates) {
      const matches = existing.get(template.name) ?? [];
      matches.push(template);
      existing.set(template.name, matches);
    }
    if (templates.length < limit) break;
  }

  const verified = [];
  for (const entry of manifest) {
    const matches = existing.get(entry.templateName) ?? [];
    if (matches.length > 1) throw new Error(`Multiple templates named ${entry.templateName}`);
    const htmlContent = readFileSync(
      new URL(`./templates/${entry.htmlFile}`, import.meta.url),
      'utf8',
    );
    const id = matches[0]?.id;
    if (entry.brevoTemplateId != null && entry.brevoTemplateId !== id) {
      throw new Error(`Recorded template ID no longer matches ${entry.templateName}`);
    }
    const activate = mode === 'activate' && activationKeys.has(entry.key);
    const checkPreview = mode === 'preview' || activate;
    if ((checkPreview || mode === 'update') && id == null) {
      throw new Error(`Missing draft for ${entry.templateName}`);
    }
    let needsUpdate = false;
    let needsActivation = false;
    if (id != null) {
      const remote = await request(`smtp/templates/${id}`);
      needsActivation = activate && remote.isActive !== true;
      const metadataMatches =
        remote.subject === entry.subject &&
        remote.sender?.email?.toLowerCase() === entry.sender.email &&
        remote.sender?.name === entry.sender.name &&
        (remote.replyTo === entry.replyTo || (originalDrafts[entry.key] === id && !remote.replyTo));
      const htmlMatches = normalized(remote.htmlContent) === normalized(htmlContent);
      if (!metadataMatches || (!htmlMatches && mode !== 'update')) {
        throw new Error(`Review existing template ${id} for ${entry.templateName} before reuse`);
      }
      if (mode === 'update') {
        if (remote.isActive !== false || id !== entry.brevoTemplateId) {
          throw new Error(`Update requires a recorded inactive draft ID for ${entry.templateName}`);
        }
        needsUpdate = !htmlMatches;
        if (
          needsUpdate &&
          (!priorSources ||
            normalized(remote.htmlContent) !==
              normalized(readFileSync(join(priorSources, entry.htmlFile), 'utf8')))
        ) {
          throw new Error(`Draft ${id} differs from the reviewed previous template HTML`);
        }
      }
      if (checkPreview) {
        const params = samples[entry.key];
        const preview = await request('smtp/template/preview', {
          templateId: id,
          email: previewEmail,
          params,
        });
        if (
          preview.subject !== entry.subject ||
          !preview.html?.includes('https://rentflow.software/brand/rentflow-logo-inverse.png') ||
          !preview.html.includes(params.heading) ||
          !preview.html.includes(params.action_url) ||
          !preview.html.includes(entry.illustration.url) ||
          /\{\{|\{%/.test(preview.html)
        ) {
          throw new Error(`Brevo preview verification failed for template ${id}`);
        }
      }
    }
    verified.push({ entry, id, htmlContent, needsUpdate, needsActivation });
  }

  const ids = {};
  for (const { entry, id: existingId, htmlContent, needsUpdate, needsActivation } of verified) {
    let id = existingId;
    if (id == null && mode === 'create') {
      const { sender, replyTo, subject, templateName } = entry;
      ({ id } = await request('smtp/templates', {
        sender,
        replyTo,
        subject,
        templateName,
        htmlContent,
        isActive: false,
      }));
      if (!Number.isSafeInteger(id) || id <= 0) {
        throw new Error(`Missing ID for ${entry.templateName}`);
      }
    }
    if (needsUpdate) {
      await request(`smtp/templates/${id}`, { htmlContent }, 'PUT');
      const stored = await request(`smtp/templates/${id}`);
      if (stored.isActive !== false || normalized(stored.htmlContent) !== normalized(htmlContent)) {
        throw new Error(`Read-back check failed for draft ${id}`);
      }
    }
    if (needsActivation) {
      await request(`smtp/templates/${id}`, { isActive: true }, 'PUT');
      const stored = await request(`smtp/templates/${id}`);
      if (stored.isActive !== true) throw new Error(`Activation read-back failed for ${id}`);
    }
    if (id != null) ids[entry.key] = id;
    console.log(`${entry.key}  ${id ?? 'missing'}`);
  }
  // Write the complete map from read-back verification, never from a create response alone.
  if (mode !== 'create' && Object.keys(ids).length === manifest.length) {
    writeFileSync(
      new URL('./manifest.json', import.meta.url),
      JSON.stringify(
        manifest.map((entry) => ({ ...entry, brevoTemplateId: ids[entry.key] })),
        null,
        2,
      ) + '\n',
    );
    writeFileSync(
      new URL('./brevo-template-ids.json', import.meta.url),
      JSON.stringify(ids, null, 2) + '\n',
    );
  }
} catch (error) {
  console.error(error.message);
  console.error(
    'After resolving the error, rerun list to reconcile template names and IDs before trying create again.',
  );
  process.exitCode = 1;
}
