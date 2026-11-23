import { Router } from 'express';
import { createAuthenticate } from '../../middleware/auth.js';
import { createCsrf } from '../../middleware/csrf.js';
import { createAuthRoutes } from '../../modules/auth/auth.routes.js';
import healthRoutes from '../../modules/health/health.routes.js';
import { createPortalRoutes } from '../../modules/portals/portal.routes.js';
import { createUserRoutes } from '../../modules/users/users.routes.js';

export function createApiV1Router(env) {
  const router = Router();
  const csrf = createCsrf(env);
  const authenticate = createAuthenticate(env);

  // Every state-changing request (POST/PUT/PATCH/DELETE) must carry a valid CSRF token.
  router.use(csrf.protect);

  router.use('/health', healthRoutes);
  router.use('/auth', createAuthRoutes({ env, csrf, authenticate }));
  router.use('/users', createUserRoutes({ authenticate }));

  // Role-restricted areas. Later-phase customer and vendor endpoints mount here.
  router.use('/customer', createPortalRoutes('customer', { authenticate }));
  router.use('/vendor', createPortalRoutes('vendor', { authenticate }));

  return router;
}
