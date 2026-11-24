// Ports used only by the end-to-end stack, so it never collides with `npm run dev`.
export const E2E_API_PORT = 5100;
export const E2E_WEB_PORT = 5174;
export const E2E_CONTROL_PORT = 5101; // test-only control server (hold expiry)
export const E2E_API_URL = `http://localhost:${E2E_API_PORT}/api/v1`;
export const E2E_WEB_URL = `http://localhost:${E2E_WEB_PORT}`;

// Vendor account seeded into the throwaway e2e database on every run.
// Test-only values: the database lives in memory and is destroyed afterwards.
export const E2E_VENDOR = Object.freeze({
  email: 'e2e.vendor@rentflow.test',
  fullName: 'E2E Vendor',
  password: 'e2e-vendor-password-1',
});
