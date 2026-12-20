import { Router } from 'express';
import { createAuthenticate } from '../../middleware/auth.js';
import { createCsrf } from '../../middleware/csrf.js';
import { createAuthRoutes } from '../../modules/auth/auth.routes.js';
import { createGoogleAuthRoutes } from '../../modules/auth/google/google.routes.js';
import healthRoutes from '../../modules/health/health.routes.js';
import { createCustomerBrowsingRoutes } from '../../modules/browsing/browsing.routes.js';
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
import { createVendorAiConfigRoutes } from '../../modules/ai/aiConfig/aiConfig.routes.js';
import { createBusinessAiRoutes } from '../../modules/businessAi/businessAi.routes.js';
import { createBusinessAssistantService } from '../../modules/businessAi/service.js';
import { createBriefingService } from '../../modules/businessAi/intelligence/briefing.js';
import { createInventoryInsightService } from '../../modules/businessAi/intelligence/inventory.js';
import { createBusinessIntelligenceRoutes } from '../../modules/businessAi/intelligence/intelligence.routes.js';
import { configureBusinessIntelligence } from '../../modules/businessAi/intelligence/runtime.js';
import { createBusinessMockProvider } from '../../modules/businessAi/businessMock.js';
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
import { createCheckoutService } from '../../modules/payments/checkout.service.js';
import {
  createCustomerAutopilotRoutes,
  createVendorAutopilotRoutes,
} from '../../modules/autopilot/autopilot.routes.js';
import { createPaymentMatcher } from '../../modules/payments/matching.service.js';
import { createReconciliationService } from '../../modules/payments/reconciliation.service.js';
import { createVendorReconciliationRoutes } from '../../modules/payments/reconciliation.routes.js';
import { paymentSettings } from '../../modules/payments/payment.config.js';
import { createUserRoutes } from '../../modules/users/users.routes.js';
import {
  createCustomerDocumentRoutes,
  createVendorDocumentRoutes,
} from '../../modules/billing/documents.routes.js';
import {
  createCustomerReviewRoutes,
  createPublicReviewRoutes,
  createVendorReviewRoutes,
} from '../../modules/reviews/reviews.routes.js';
import { createReviewService } from '../../modules/reviews/reviews.service.js';
import { createMessagingRoutes } from '../../modules/messaging/messaging.routes.js';
import { createMessagingService } from '../../modules/messaging/messaging.service.js';
import { createModerationRoutes } from '../../modules/moderation/moderation.routes.js';
import { createWhatsappService } from '../../modules/whatsapp/whatsapp.service.js';
import { createCustomerWhatsappRoutes } from '../../modules/whatsapp/whatsapp.routes.js';
import { DISABLED_CHATWOOT } from '../../modules/chatwoot/chatwoot.service.js';
import { createSupportDesk } from '../../modules/chatwoot/supportDesk.js';
import { createVendorSupportDeskRoutes } from '../../modules/chatwoot/chatwoot.routes.js';

export function createApiV1Router(
  env,
  {
    imageStorage,
    evidenceStorage,
    receiptStorage = null,
    providers,
    aiProvider,
    vendorAiProviders,
    businessAiProvider,
    aiConfig,
    eventNotifier = null,
    googleProvider = null,
    messagingHub = null,
    chatwoot = DISABLED_CHATWOOT,
  },
) {
  const router = Router();
  const csrf = createCsrf(env);
  const authenticate = createAuthenticate(env);
  // Payment-based confirmation: BOOKING_CONFIRMATION_MODE=manual keeps vendor approval.
  const payments = paymentSettings(env);
  const reservations = createReservationService({
    holdMinutes: env.RESERVATION_HOLD_MINUTES,
    payments,
  });
  // Phase 5: deterministic matching (email ⇄ receipt) and automatic confirmation.
  let checkout = null;
  const paymentMatcher = createPaymentMatcher({
    settings: payments,
    receipts: () => checkout?.receipts,
  });
  checkout = createCheckoutService({
    env,
    reservations,
    payments,
    matcher: paymentMatcher,
    storage: receiptStorage,
    provider: vendorAiProviders?.image ?? null,
  });
  // Batch C: verified reviews and customer ↔ shop messaging (one service each, shared by
  // the public, customer, vendor and moderation routers).
  const reviews = createReviewService({ env });
  // Chatwoot support desk: customer ↔ shop messages and support requests are answered there.
  const deskHooks = {};
  const messaging = createMessagingService({ hub: messagingHub, hooks: deskHooks });
  const desk = createSupportDesk({ env, chatwoot, messaging });
  deskHooks.afterSend = (conversation, message, options) =>
    desk.mirrorMessage(conversation, message, { fromChatwoot: options?.fromChatwoot });
  deskHooks.customerRead = (conversation, seq) => desk.customerRead(conversation, seq);
  deskHooks.moderated = (conversation, locked) => desk.moderated(conversation, locked);
  if (desk.enabled && !env.isTest) {
    // Existing conversations and support requests, copied once (idempotent; nothing deleted).
    setTimeout(() => {
      desk
        .backfill()
        .catch((error) => console.error(`[chatwoot] history copy failed: ${error?.message}`));
    }, 15_000).unref();
  }
  const assistant = createAssistantService({
    env,
    provider: aiProvider,
    storage: imageStorage,
    reservations,
    chatwoot,
    payments,
  });

  // Service-to-service integration (n8n). Not a browser endpoint: authenticated
  // with a service token + request signature instead of cookies/CSRF, so it is
  // mounted before the CSRF guard.
  // Batch E: Flo on WhatsApp shares the assistant (one AI engine, two channels).
  const whatsapp = createWhatsappService({ env, assistant, chatwoot });
  router.use(
    '/integrations/n8n',
    createN8nRoutes({ env, notifier: eventNotifier, whatsapp, paymentMatcher }),
  );
  // Chatwoot → RentFlow webhooks: HMAC-signed by Chatwoot (per inbox), not a browser endpoint.
  if (chatwoot.enabled) router.use('/chatwoot', chatwoot.webhookRoutes());

  // Every state-changing request (POST/PUT/PATCH/DELETE) must carry a valid CSRF token.
  router.use(csrf.protect);

  router.use('/health', healthRoutes);
  router.use('/auth', createAuthRoutes({ env, csrf, authenticate }));
  router.use(
    '/auth',
    createGoogleAuthRoutes({ env, csrf, authenticate, provider: googleProvider }),
  );
  router.use('/users', createUserRoutes({ authenticate }));
  router.use('/users', createPreferenceRoutes({ authenticate, env }));
  router.use('/notifications', createNotificationRoutes({ authenticate }));

  // Public, read-only catalogue, packages, quotations and aggregate availability.
  router.use('/catalog', createCatalogRoutes({ imageStorage }));
  router.use('/catalog', createPublicPackageRoutes({ imageStorage }));
  router.use('/catalog', createPublicReservationRoutes({ reservations }));
  router.use('/catalog', createPublicReviewRoutes({ reviews, env }));

  // Role-restricted areas. The role guard covers every route mounted inside them.
  const customer = createPortalRoutes('customer', { authenticate });
  customer.use(createCustomerReservationRoutes({ reservations, checkout }));
  customer.use(createCustomerOperationsRoutes({ payments }));
  // Phase 2/4: online payments of what is owed, and the digital handover acknowledgement.
  customer.use(
    createCustomerAutopilotRoutes({
      env,
      payments,
      storage: receiptStorage,
      provider: vendorAiProviders?.image ?? null,
      matcher: paymentMatcher,
    }),
  );
  // Batch B: invoices and receipts of the customer's own rentals.
  customer.use(createCustomerDocumentRoutes({ env }));
  // Batch E: connect / disconnect WhatsApp (Flo) — session + CSRF, own link only.
  customer.use(createCustomerWhatsappRoutes({ env, whatsapp }));
  customer.use(createCustomerWaitlistRoutes());
  // Batch A: wishlist and recently viewed listings (own lists only).
  customer.use(createCustomerBrowsingRoutes({ imageStorage }));
  // AI status reflects a configuration changed by another API process (cached ≤ 30 s).
  const aiFresh = (req, res, next) =>
    aiConfig ? aiConfig.maybeRefresh().then(() => next(), next) : next();
  customer.use('/ai', aiFresh);
  customer.use(createCustomerAiRoutes({ env, assistant }));
  customer.use(createCustomerSupportRoutes({ desk }));
  customer.use(createCustomerReviewRoutes({ reviews, env }));
  customer.use(createMessagingRoutes({ role: 'customer', messaging, hub: messagingHub, env }));
  router.use('/customer', customer);

  const vendor = createPortalRoutes('vendor', { authenticate });
  vendor.use(createVendorInventoryRoutes({ imageStorage }));
  vendor.use(createVendorPackageRoutes());
  vendor.use(createVendorReservationRoutes({ reservations }));
  // Phase 6: payment reconciliation (verified NayaPay money ⇄ bookings, refunds).
  vendor.use(
    createVendorReconciliationRoutes({
      reconciliation: createReconciliationService({
        settings: payments,
        reservations,
        storage: receiptStorage,
      }),
    }),
  );
  // Mounted before operations: `/maintenance/intelligence` must not reach `/maintenance/:id`.
  const vendorIntelligence = createVendorIntelligenceRoutes({
    env,
    providers: vendorAiProviders,
    evidenceStorage,
  });
  vendor.use(vendorIntelligence);
  vendor.use(createVendorOperationsRoutes({ evidenceStorage }));
  // The autopilot sweep runs queued automatic inspection analyses with this assistant.
  router.inspectionAssistant = vendorIntelligence.inspection;
  // Lifecycle autopilot: policy & emergency pause, exceptions queue, refunds, loss, drafts.
  vendor.use(createVendorAutopilotRoutes({ settings: payments }));
  vendor.use(createVendorDocumentRoutes({ env }));
  vendor.use(createVendorAutomationRoutes({ env, providers }));
  vendor.use('/ai', aiFresh);
  vendor.use(createVendorAiRoutes({ env, assistant }));
  // Batch AI-2: Flo for Business — the same configured provider as the vendor AI features
  // (System Settings → AI configuration); its own read-only tools, conversations and rules.
  vendor.use('/business-ai', aiFresh);
  const businessProvider =
    businessAiProvider ??
    (env.AI_PROVIDER === 'mock' && !env.isProduction
      ? createBusinessMockProvider()
      : vendorAiProviders.text);
  // Batch AI-4: cached daily briefing + inventory insights (same provider), also reached by
  // the scheduled reminder run for the daily WhatsApp briefing.
  const intelligence = configureBusinessIntelligence({
    env,
    briefing: createBriefingService({ env, provider: businessProvider }),
    inventory: createInventoryInsightService({ env, provider: businessProvider }),
  });
  vendor.use(createBusinessIntelligenceRoutes({ env, ...intelligence }));
  vendor.use(
    createBusinessAiRoutes({
      env,
      service: createBusinessAssistantService({
        env,
        provider: businessProvider,
        imageStorage,
      }),
    }),
  );
  // System Settings → AI configuration (vendor administrators only; masked status).
  if (aiConfig) vendor.use(createVendorAiConfigRoutes({ env, store: aiConfig }));
  vendor.use(createVendorSupportRoutes({ desk }));
  // Where the shop answers customers now (Chatwoot), for the portal's Messages entry.
  vendor.use(createVendorSupportDeskRoutes({ env, chatwoot }));
  vendor.use(createVendorReviewRoutes({ reviews, env }));
  vendor.use(createMessagingRoutes({ role: 'vendor', messaging, hub: messagingHub, env }));
  router.use('/vendor', vendor);

  // Batch C: review and conversation moderation (staff with the moderator capability only).
  router.use('/moderation', createModerationRoutes({ authenticate, reviews, messaging, env }));

  // The server starts the matcher's recovery sweep (app.locals.paymentMatcher).
  router.paymentMatcher = paymentMatcher;
  router.paymentSettings = payments;
  return router;
}
