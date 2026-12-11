import { createDisabledAiProvider, createGeminiProvider } from '../providers.js';

/**
 * A provider whose Gemini key and model follow the AI configuration store
 * (portal setting first, then the environment). It satisfies the same
 * interface as every other adapter (`kind`, `model`, `describe`, `generate`),
 * so the customer assistant and the vendor AI features use the configured key
 * without knowing where it came from. The Gemini adapter is rebuilt only when
 * the configuration changes.
 *
 * `modelFor(config)` picks the model (the vendor image provider uses
 * GEMINI_INSPECTION_MODEL when it is set).
 */
export function createConfiguredAiProvider({
  env,
  store,
  modelFor = (config) => config.model,
  fetchImpl,
}) {
  const disabled = createDisabledAiProvider();
  let cached = { signature: null, provider: null };

  function current() {
    const config = store.effective();
    if (config.provider !== 'gemini') return { config, provider: disabled };
    const model = modelFor(config);
    const signature = `${config.version}|${model}`;
    if (cached.signature !== signature) {
      cached = {
        signature,
        provider: createGeminiProvider({
          apiKey: config.apiKey,
          model,
          baseUrl: env.GEMINI_API_BASE_URL,
          timeoutMs: env.AI_REQUEST_TIMEOUT_MS,
          maxRetries: env.AI_PROVIDER_MAX_RETRIES,
          ...(fetchImpl && { fetchImpl }),
        }),
      };
    }
    return { config, provider: cached.provider };
  }

  return {
    get kind() {
      return current().provider.kind;
    },
    get model() {
      return current().provider.model;
    },
    describe() {
      const { config, provider } = current();
      if (provider.kind === 'disabled') {
        return {
          provider: 'disabled',
          model: null,
          state: 'disabled',
          detail:
            'No AI key is configured. Add one in Settings → AI configuration. The rest of RentFlow works normally.',
        };
      }
      const where =
        config.source === 'portal'
          ? 'key saved in Settings → AI configuration'
          : 'key from the server environment';
      return {
        ...provider.describe(),
        detail: `Google Gemini (${provider.model}), ${where}. RentFlow reports live status only from real requests.`,
      };
    },
    async generate(request) {
      // A configuration changed by another API process is picked up here.
      await store.maybeRefresh();
      return current().provider.generate(request);
    },
  };
}
