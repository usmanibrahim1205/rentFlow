import { Router } from 'express';
import { requireRole } from '../../middleware/auth.js';

/**
 * Role-restricted API area for one portal (`/api/v1/customer`, `/api/v1/vendor`).
 *
 * The role guard is applied to the whole router, so every customer- or
 * vendor-only endpoint added in later phases is protected by default.
 * For now it only exposes an access check the frontend and tests can use.
 */
export function createPortalRoutes(role, { authenticate }) {
  const router = Router();

  router.use(authenticate, requireRole(role));

  router.get('/access', (req, res) => {
    res.json({ portal: role, user: req.user });
  });

  return router;
}
