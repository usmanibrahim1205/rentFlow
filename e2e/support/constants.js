// Ports used only by the end-to-end stack, so it never collides with `npm run dev`.
export const E2E_API_PORT = 5100;
export const E2E_WEB_PORT = 5174;
export const E2E_CONTROL_PORT = 5101; // test-only control server (hold expiry)
// Test-only stand-in for the Gemini API (Settings → AI configuration connection tests).
export const E2E_FAKE_GEMINI_PORT = 5102;
// Keys the fake Gemini accepts start with this prefix; anything else is "API key not valid".
export const E2E_FAKE_GEMINI_KEY_PREFIX = 'AIzaE2E-accepted-';
export const E2E_API_URL = `http://localhost:${E2E_API_PORT}/api/v1`;
export const E2E_WEB_URL = `http://localhost:${E2E_WEB_PORT}`;

// Vendor account seeded into the throwaway e2e database on every run.
// Test-only values: the database lives in memory and is destroyed afterwards.
export const E2E_VENDOR = Object.freeze({
  email: 'e2e.vendor@rentflow.test',
  fullName: 'E2E Vendor',
  password: 'e2e-vendor-password-1',
});

// A second vendor for specs that make their own AI requests (Phase 9F test isolation):
// vendor AI allowances are per account, so parallel specs no longer share one counter.
export const E2E_VENDOR_ADVANCED = Object.freeze({
  email: 'e2e.vendor.advanced@rentflow.test',
  fullName: 'E2E Advanced Vendor',
  password: 'e2e-vendor-password-2',
});
