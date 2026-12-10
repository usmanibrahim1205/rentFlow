import { Cpu, KeyRound, LockKeyhole, PlugZap, ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { Skeleton } from '../../components/feedback/LoadingState.jsx';
import FormMessage from '../../components/form/FormMessage.jsx';
import PasswordField from '../../components/form/PasswordField.jsx';
import TextField from '../../components/form/TextField.jsx';
import Button from '../../components/ui/Button.jsx';
import Card, { CardHeader } from '../../components/ui/Card.jsx';
import ConfirmButton from '../../components/ui/ConfirmButton.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import Notice from '../../components/ui/Notice.jsx';
import SettingGroup from '../../components/ui/SettingGroup.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { formatDateTime } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';
import { aiConfigApi, CONFIG_SOURCE_LABELS } from './aiConfig.api.js';

const KEY_PATTERN = /^[A-Za-z0-9_.-]+$/;
const MODEL_PATTERN = /^[a-z0-9][a-z0-9.-]{2,80}$/;

/** Client-side checks mirror the server's (the server re-validates everything). */
function validate({ apiKey, model }) {
  const errors = {};
  const key = apiKey.trim();
  if (key && (key.length < 20 || key.length > 200)) {
    errors.apiKey = 'That does not look like a complete Gemini API key.';
  } else if (key && !KEY_PATTERN.test(key)) {
    errors.apiKey = 'An API key contains only letters, digits, - _ and . (no spaces).';
  }
  if (!MODEL_PATTERN.test(model.trim().toLowerCase())) {
    errors.model = 'Enter a model id such as gemini-3.5-flash-lite.';
  }
  return errors;
}

function activeBadge(active) {
  if (active.source === 'mock') return <StatusBadge tone="warning">Mock / test mode</StatusBadge>;
  if (!active.enabled) return <StatusBadge tone="neutral">Not configured</StatusBadge>;
  return <StatusBadge tone="positive">Active</StatusBadge>;
}

function TestResult({ test }) {
  if (!test) return <span className="text-muted">Not tested yet</span>;
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <StatusBadge tone={test.ok ? 'positive' : 'negative'} wrap>
        {test.ok ? 'Connected' : 'Failed'}
      </StatusBadge>
      <span className="text-muted tabular-nums">{formatDateTime(test.at ?? test.testedAt)}</span>
    </span>
  );
}

/** One label/value row of the read-only provider summary. */
function Row({ label, children }) {
  return (
    <div className="grid gap-1 py-2.5 sm:grid-cols-[9rem_minmax(0,1fr)] sm:gap-4">
      <dt className="text-[0.8125rem] text-muted">{label}</dt>
      <dd className="min-w-0 text-sm break-words text-ink">{children}</dd>
    </div>
  );
}

function ConfigForm({ configuration, onChange }) {
  const { active, saved, environment, provider, recommendedModel } = configuration;
  const initialModel = saved?.model ?? environment.model ?? recommendedModel;
  const [apiKey, setApiKey] = useState('');
  const [model, setModel] = useState(initialModel);
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(null); // 'save' | 'test' | null
  const [result, setResult] = useState(null); // { tone, text }

  const key = apiKey.trim();
  const cleanModel = model.trim().toLowerCase();
  const modelChanged = Boolean(saved) && cleanModel !== saved.model;
  const canSave = Boolean(key) || modelChanged;
  const canTest = Boolean(key) || active.enabled;

  async function run(kind, call) {
    setBusy(kind);
    setResult(null);
    try {
      return await call();
    } catch (error) {
      const field = error.details?.find?.((d) => d.path)?.path;
      if (error.code === 'VALIDATION_ERROR' && field) {
        setErrors({ [field]: error.details.find((d) => d.path === field).message });
      } else {
        setResult({ tone: 'error', text: error.message });
      }
      return null;
    } finally {
      setBusy(null);
    }
  }

  async function save(event) {
    event.preventDefault();
    const found = validate({ apiKey, model });
    setErrors(found);
    if (Object.keys(found).length || !canSave) return;
    const response = await run('save', () =>
      aiConfigApi.save({ ...(key && { apiKey: key }), model: cleanModel }),
    );
    if (response) {
      setApiKey(''); // the key never stays in the page after it is saved
      onChange(response.configuration);
      setResult({
        tone: 'success',
        text:
          response.configuration?.active?.source === 'portal'
            ? `${response.test.message} The configuration is saved and in use.`
            : `${response.test.message} The configuration is saved.`,
      });
    }
  }

  async function test() {
    const found = key ? validate({ apiKey, model }) : {};
    setErrors(found);
    if (Object.keys(found).length) return;
    const response = await run('test', () =>
      aiConfigApi.test(key ? { apiKey: key, model: cleanModel } : {}),
    );
    if (response) {
      onChange(response.configuration);
      setResult({
        tone: response.test.ok ? 'success' : 'error',
        text: key
          ? `${response.test.message} ${response.test.ok ? 'This key is not saved yet.' : 'Nothing was saved.'}`
          : response.test.message,
      });
    }
  }

  async function remove() {
    const response = await run('remove', () => aiConfigApi.remove());
    if (response) {
      onChange(response.configuration);
      setModel(response.configuration.environment.model ?? recommendedModel);
      setResult({
        tone: 'success',
        text: response.configuration.active.enabled
          ? 'Saved key removed. RentFlow now uses the key from the server environment.'
          : 'Saved key removed. AI features are off until a key is configured.',
      });
    }
  }

  const lastTest = active.source === 'environment' ? environment.lastTest : saved?.lastTest;

  return (
    <form aria-label="AI configuration" onSubmit={save} noValidate>
      <SettingGroup
        icon={Cpu}
        legend="Provider"
        description="RentFlow’s assistant, inspection, maintenance and analytics AI all use this provider."
      >
        <dl className="-my-2.5 divide-y divide-line">
          <Row label="Provider">
            {provider.name}
            <span className="block text-xs text-muted">{provider.api}</span>
          </Row>
          <Row label="In use">
            <span className="inline-flex flex-wrap items-center gap-2">
              {activeBadge(active)}
              <span>{CONFIG_SOURCE_LABELS[active.source] ?? active.source}</span>
            </span>
          </Row>
          {active.model && (
            <Row label="Model">
              <span className="font-mono text-[0.8125rem]">{active.model}</span>
              {active.inspectionModel && active.inspectionModel !== active.model && (
                <span className="block text-xs text-muted">
                  Image analysis: <span className="font-mono">{active.inspectionModel}</span>
                </span>
              )}
            </Row>
          )}
          <Row label="Saved key">
            {saved ? (
              <>
                <span className="font-mono tracking-wider" data-testid="ai-key-hint">
                  {saved.keyHint}
                </span>
                <span className="block text-xs text-muted">
                  Updated {formatDateTime(saved.updatedAt)}
                  {saved.updatedBy && ` by ${saved.updatedBy}`}
                </span>
              </>
            ) : (
              <span className="text-muted">None saved</span>
            )}
          </Row>
          {(active.enabled || saved) && (
            <Row label="Last test">
              <TestResult test={lastTest} />
            </Row>
          )}
        </dl>
        {saved && !saved.readable && (
          <Notice tone="warning" icon={LockKeyhole}>
            The saved key can no longer be decrypted on this server (the encryption secret changed).
            Enter the API key again to restore it.
          </Notice>
        )}
        {active.source === 'mock' && (
          <Notice tone="warning">
            AI_PROVIDER=mock is set on the server: the deterministic test assistant answers, and a
            saved key is not used until that setting is removed.
          </Notice>
        )}
      </SettingGroup>

      <SettingGroup
        icon={KeyRound}
        legend={saved ? 'Replace or update' : 'API key'}
        description={`Create a key in ${provider.keyConsole}. Saving tests it with Google first — a key Google rejects is never saved.`}
      >
        <PasswordField
          label={saved ? 'New API key' : 'API key'}
          name="apiKey"
          value={apiKey}
          onChange={(e) => {
            setApiKey(e.target.value);
            setErrors((x) => ({ ...x, apiKey: undefined }));
          }}
          error={errors.apiKey}
          hint={
            saved
              ? 'Leave empty to keep the saved key and only change the model.'
              : 'Stored encrypted on the server. It is never shown again — only its last four characters.'
          }
          autoComplete="off"
          spellCheck={false}
          autoCapitalize="off"
          placeholder={saved ? `Current key ${saved.keyHint}` : 'AIza…'}
        />
        <TextField
          label="Model"
          name="model"
          value={model}
          onChange={(e) => {
            setModel(e.target.value);
            setErrors((x) => ({ ...x, model: undefined }));
          }}
          error={errors.model}
          hint={`Recommended: ${recommendedModel}. Use a stable model id from Google’s model list.`}
          autoComplete="off"
          spellCheck={false}
          autoCapitalize="off"
        />
      </SettingGroup>

      <div className="space-y-3 border-t border-line px-4 py-4 sm:px-5">
        <Notice icon={ShieldCheck}>
          Keys are encrypted on the server ({configuration.encryption.algorithm}) and never sent
          back to the browser. Only shop administrators can change them.
        </Notice>
        {result && (
          <div aria-live="polite">
            <FormMessage tone={result.tone}>{result.text}</FormMessage>
          </div>
        )}
        <div className="flex flex-wrap items-center justify-end gap-3">
          {saved && (
            <div className="mr-auto">
              <ConfirmButton
                variant="danger"
                prompt={
                  environment.configured
                    ? 'Fall back to the server environment key?'
                    : 'AI features will turn off.'
                }
                confirmLabel="Remove saved key"
                onConfirm={remove}
                disabled={Boolean(busy)}
              >
                Remove saved key
              </ConfirmButton>
            </div>
          )}
          <Button
            variant="secondary"
            icon={PlugZap}
            onClick={test}
            loading={busy === 'test'}
            disabled={!canTest || Boolean(busy && busy !== 'test')}
          >
            {key ? 'Test this key' : 'Test connection'}
          </Button>
          <Button
            type="submit"
            loading={busy === 'save'}
            disabled={!canSave || Boolean(busy && busy !== 'save')}
          >
            {saved ? 'Update configuration' : 'Save configuration'}
          </Button>
        </div>
      </div>
    </form>
  );
}

/**
 * System Settings → AI configuration: Google Gemini key and model for every
 * RentFlow AI feature. Shows masked status only; tests and saves run on the
 * server (a rejected key never replaces a working one).
 */
export default function AiConfigPanel() {
  const resource = useResource(
    (signal) => aiConfigApi.get({ signal }).then((r) => r.configuration),
    'vendor-ai-config',
  );
  if (resource.status === 'error') {
    return <LoadError error={resource.error} onRetry={resource.reload} what="AI configuration" />;
  }
  if (!resource.data) {
    return (
      <div aria-busy="true">
        <p role="status" className="sr-only">
          Loading AI configuration…
        </p>
        <Skeleton className="h-96 w-full rounded-xl" />
      </div>
    );
  }
  return (
    <Card aria-labelledby="ai-config-heading">
      <CardHeader
        id="ai-config-heading"
        title="AI configuration"
        description="The API key and model RentFlow uses for Google Gemini."
        badge={activeBadge(resource.data.active)}
        className="border-b border-line px-4 pt-4 pb-3 sm:px-5"
      />
      <ConfigForm configuration={resource.data} onChange={resource.setData} />
    </Card>
  );
}
