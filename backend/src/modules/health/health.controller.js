import { getDatabaseStatus } from '../../config/database.js';

/**
 * Public health endpoints (Phase 10D, CFG-10A-04). They are unauthenticated,
 * so they expose only what a load balancer or uptime monitor needs: no
 * environment name, database name, host, connection string, path, version of
 * a dependency, uptime or topology. Operators read details from the server log.
 */

/** The database part of a public response: connection state only (never the name). */
function publicDatabase() {
  const { state, connected } = getDatabaseStatus();
  return { state, connected };
}

/**
 * Process state shared with server.js (app.locals.runtime):
 *   transactions  null until checked at startup, then true / false
 *   shuttingDown  true once graceful shutdown has begun
 */
function runtimeOf(req) {
  return req.app.locals.runtime ?? { transactions: null, shuttingDown: false };
}

/** Liveness: the process is up and answering. Always 200 while it can respond. */
export function getHealth(req, res) {
  res.set('Cache-Control', 'no-store');
  res.json({
    status: 'ok',
    service: 'rentflow-api',
    apiVersion: 'v1',
    timestamp: new Date().toISOString(),
    database: publicDatabase(),
  });
}

/**
 * Readiness: may this instance receive traffic? Ready only when MongoDB is
 * connected, multi-document transactions are available (reservations,
 * checkout, returns and the ledger depend on them) and the process is not
 * shutting down. `transactions` is unknown (`null`) in processes that did not
 * run the startup check (tests, scripts) and is then not held against them.
 */
export function getReadiness(req, res) {
  const runtime = runtimeOf(req);
  const database = publicDatabase();
  const checks = {
    database: database.connected ? 'ok' : 'unavailable',
    transactions:
      runtime.transactions === null ? 'unchecked' : runtime.transactions ? 'ok' : 'unavailable',
    accepting: runtime.shuttingDown ? 'shutting_down' : 'ok',
  };
  const ready =
    checks.database === 'ok' && checks.transactions !== 'unavailable' && checks.accepting === 'ok';
  res.set('Cache-Control', 'no-store');
  res.status(ready ? 200 : 503).json({
    status: ready ? 'ready' : 'unavailable',
    checks,
    database,
  });
}
