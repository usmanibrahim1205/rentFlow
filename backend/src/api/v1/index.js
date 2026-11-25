import { Router } from 'express';
import { createAuthenticate } from '../../middleware/auth.js';
import { createCsrf } from '../../middleware/csrf.js';
import { createAuthRoutes } from '../../modules/auth/auth.routes.js';
import healthRoutes from '../../modules/health/health.routes.js';
import { createCatalogRoutes } from '../../modules/inventory/catalog.routes.js';
import { createVendorInventoryRoutes } from '../../modules/inventory/vendor.routes.js';
import {
  createPublicPackageRoutes,
  createVendorPackageRoutes,
} from '../../modules/packages/packages.js';
import {
  createCustomerOperationsRoutes,
  createVendorOperationsRoutes,
} from '../../modules/operations/operations.routes.js';
import {
  createCustomerWaitlistRoutes,
  createNotificationRoutes,
  createPreferenceRoutes,
  createVendorAutomationRoutes,
} from '../../modules/automation/automation.routes.js';
import { createN8nRoutes } from '../../modules/automation/integrations.routes.js';
import { createPortalRoutes } from '../../modules/portals/portal.routes.js';
import { createCustomerAiRoutes, createVendorAiRoutes } from '../../modules/ai/ai.routes.js';
import { createAssistantService } from '../../modules/ai/assistant.service.js';
import { createVendorAiRoutes as createVendorIntelligenceRoutes } from '../../modules/vendorAi/vendorAi.routes.js';
import {
  createCustomerSupportRoutes,
  createVendorSupportRoutes,
} from '../../modules/support/support.js';
import {
  createCustomerReservationRoutes,
  createPublicReservationRoutes,
  createVendorReservationRoutes,
} from '../../modules/reservations/reservation.routes.js';
import { createReservationService } from '../../modules/reservations/reservations.service.js';
import { createUserRoutes } from '../../modules/users/users.routes.js';

export function createApiV1Router(
  env,
  { imageStorage, evidenceStorage, providers, aiProvider, vendorAiProviders },
) {
  const router = Router();
  const csrf = createCsrf(env);
  const authenticate = createAuthenticate(env);
  const reservations = createReservationService({ holdMinutes: env.RESERVATION_HOLD_MINUTES });
  const assistant = createAssistantService({
    env,
    provider: aiProvider,
    storage: imageStorage,
    reservations,
  });

  // Service-to-service integration (n8n). Not a browser endpoint: authenticated
  // with a service token + request signature instead of cookies/CSRF, so it is
  // mounted before the CSRF guard.
  router.use('/integrations/n8n', createN8nRoutes({ env }));

  // Every state-changing request (POST/PUT/PATCH/DELETE) must carry a valid CSRF token.
  router.use(csrf.protect);

  router.use('/health', healthRoutes);
  router.use('/auth', createAuthRoutes({ env, csrf, authenticate }));
  router.use('/users', createUserRoutes({ authenticate }));
  router.use('/users', createPreferenceRoutes({ authenticate }));
  router.use('/notifications', createNotificationRoutes({ authenticate }));

  // Public, read-only catalogue, packages, quotations and aggregate availability.
  router.use('/catalog', createCatalogRoutes({ imageStorage }));
  router.use('/catalog', createPublicPackageRoutes({ imageStorage }));
  router.use('/catalog', createPublicReservationRoutes({ reservations }));

  // Role-restricted areas. The role guard covers every route mounted inside them.
  const customer = createPortalRoutes('customer', { authenticate });
  customer.use(createCustomerReservationRoutes({ reservations }));
  customer.use(createCustomerOperationsRoutes());
  customer.use(createCustomerWaitlistRoutes());
  customer.use(createCustomerAiRoutes({ env, assistant }));
  customer.use(createCustomerSupportRoutes());
  router.use('/customer', customer);

  const vendor = createPortalRoutes('vendor', { authenticate });
  vendor.use(createVendorInventoryRoutes({ imageStorage }));
  vendor.use(createVendorPackageRoutes());
  vendor.use(createVendorReservationRoutes({ reservations }));
  // Mounted before operations: `/maintenance/intelligence` must not reach `/maintenance/:id`.
  vendor.use(
    createVendorIntelligenceRoutes({ env, providers: vendorAiProviders, evidenceStorage }),
  );
  vendor.use(createVendorOperationsRoutes({ evidenceStorage }));
  vendor.use(createVendorAutomationRoutes({ env, providers }));
  vendor.use(createVendorAiRoutes({ env, assistant }));
  vendor.use(createVendorSupportRoutes());
  router.use('/vendor', vendor);

  return router;
}
