// Phase 10D production-build browser check (own port; never collides with dev or e2e).
export const PROD_PORT = 5320;
export const PROD_URL = `http://localhost:${PROD_PORT}`;

// Test-only account in a throwaway in-memory database.
export const PROD_VENDOR = Object.freeze({
  email: 'prod.vendor@rentflow.test',
  fullName: 'Production Check Vendor',
  password: 'prod-check-vendor-password-1',
});
