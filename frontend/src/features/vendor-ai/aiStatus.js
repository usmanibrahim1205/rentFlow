import { useResource } from '../../lib/useResource.js';
import { vendorAiApi } from './vendorAi.api.js';

/** Vendor AI provider state helpers (Phase 9E). Reading the status sends nothing to a provider. */
const PROVIDER_STATES = {
  disabled: 'Disabled',
  mock: 'Mock / test mode — not real AI',
  configured: 'Live provider configured — status not verified',
  misconfigured: 'Misconfigured',
};
export const providerStateLabel = (state) => PROVIDER_STATES[state] ?? state;
export const PROVIDER_STATE_TONES = {
  disabled: 'neutral',
  mock: 'warning',
  configured: 'info',
  misconfigured: 'negative',
};

/** `/vendor/ai/vendor-status` (text and image providers). Loaded once per screen; sends nothing. */
export function useVendorAiStatus() {
  return useResource((signal) => vendorAiApi.status({ signal }), 'vendor-ai-status');
}

/** True when the provider cannot take requests (the button is disabled and explained). */
export const providerUnavailable = (provider) =>
  provider ? ['disabled', 'misconfigured'].includes(provider.state) : false;
