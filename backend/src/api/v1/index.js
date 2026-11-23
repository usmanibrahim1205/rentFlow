import { Router } from 'express';
import { createAuthenticate } from '../../middleware/auth.js';
import { createCsrf } from '../../middleware/csrf.js';
import { createAuthRoutes } from '../../modules/auth/auth.routes.js';
import healthRoutes from '../../modules/health/health.routes.js';
import { createCatalogRoutes } from '../../modules/inventory/catalog.routes.js';
import { createVendorInventoryRoutes } from '../../modules/inventory/vendor.routes.js';
import { createPortalRoutes } from '../../modules/portals/portal.routes.js';
import { createUserRoutes } from '../../modules/users/users.routes.js';

export function createApiV1Router(env, { imageStorage }) {
  const router = Router();
  const csrf = createCsrf(env);
  const authenticate = createAuthenticate(env);

  // Every state-changing request (POST/PUT/PATCH/DELETE) must carry a valid CSRF token.
  router.use(csrf.protect);

  router.use('/health', healthRoutes);
  router.use('/auth', createAuthRoutes({ env, csrf, authenticate }));
  router.use('/users', createUserRoutes({ authenticate }));

  // Public, read-only equipment catalogue.
  router.use('/catalog', createCatalogRoutes({ imageStorage }));

  // Role-restricted areas. The role guard covers every route mounted inside them.
  router.use('/customer', createPortalRoutes('customer', { authenticate }));

  const vendor = createPortalRoutes('vendor', { authenticate });
  vendor.use(createVendorInventoryRoutes({ imageStorage }));
  router.use('/vendor', vendor);

  return router;
}
