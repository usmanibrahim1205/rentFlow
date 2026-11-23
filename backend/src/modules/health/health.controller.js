import { getDatabaseStatus } from '../../config/database.js';

/** Liveness: the process is up and serving requests. */
export function getHealth(req, res) {
  res.json({
    status: 'ok',
    service: 'rentflow-api',
    apiVersion: 'v1',
    environment: req.app.get('env'),
    uptimeSeconds: Math.round(process.uptime()),
    timestamp: new Date().toISOString(),
    database: getDatabaseStatus(),
  });
}

/** Readiness: the API can serve requests that depend on MongoDB. */
export function getReadiness(req, res) {
  const database = getDatabaseStatus();
  res.status(database.connected ? 200 : 503).json({
    status: database.connected ? 'ready' : 'unavailable',
    database,
  });
}
