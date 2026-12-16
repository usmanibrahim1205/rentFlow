import { Router } from 'express';

/**
 * Vendor portal → the support desk. The portal's Messages entry opens Chatwoot (the only place
 * the shop answers customers once the desk is on). Shop staff only (the vendor router's role
 * guard); Chatwoot has its own sign-in and inbox permissions.
 */
export function createVendorSupportDeskRoutes({ env, chatwoot }) {
  const router = Router();
  router.get('/support-desk', (req, res) => {
    const on = Boolean(chatwoot?.enabled && env.CHATWOOT_VENDOR_MESSAGES);
    res.json({
      supportDesk: {
        enabled: on,
        messagesUrl: on ? chatwoot.supportInboxUrl : null,
        dashboardUrl: on ? chatwoot.publicUrl : null,
      },
    });
  });
  return router;
}
