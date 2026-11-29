/**
 * Phase 10A — prints every registered API endpoint (method + full path),
 * recorded from the real router while the app is built. No database or
 * network is used. Used to keep docs/API-SECURITY-MATRIX.md complete:
 *
 *   node scripts/api-inventory.js
 */
import { createApp } from '../src/app.js';
import { loadEnv } from '../src/config/env.js';
import { recordRoutes } from '../tests/support/routeInventory.js';

const env = loadEnv({
  NODE_ENV: 'test',
  MONGODB_URI: 'mongodb://127.0.0.1:9/unused',
  JWT_SECRET: 'inventory-only-jwt-secret-not-used-0123456789',
  CSRF_SECRET: 'inventory-only-csrf-secret-not-used-0123456789',
  // Enables the n8n router so its endpoints are listed too.
  N8N_SERVICE_TOKEN: 'inventory-only-service-token-not-used-0123456789',
});
const { routes } = recordRoutes(() => createApp(env));
for (const route of routes) console.log(`${route.method.padEnd(6)} ${route.path}`);
console.log(`\n${routes.length} endpoints`);
process.exit(0);
