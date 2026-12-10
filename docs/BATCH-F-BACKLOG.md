# Batch F — outstanding items (recorded, not started)

Batch E (Flo WhatsApp Assistant) has been accepted as complete. Its live integration has not
been verified yet. The items below were recorded on 2026-12-11 for Batch F. None of them has
been implemented. Batch F starts only with explicit authorisation.

1. **A dedicated conversational WhatsApp delivery policy**, separate from proactive
   notifications. Flo replies currently inherit the proactive limits: quiet hours, the
   30-second gap, 40 per hour, 200 per day and 5 per recipient per day. See
   `docs/BATCH-E-REPORT.md` §10 and `backend/src/modules/whatsapp/conversationPolicy.js`.
2. **Actual n8n workflow execution with simulated WAHA**: F1–F3 plus the regenerated
   S1/S1X/S3/S3X/W0, run through the local Phase 2 harness.
3. **Supervised live WhatsApp verification** with authorised test numbers only.
4. **A bounded Gemini evaluation** of WhatsApp answers, including Roman Urdu.
5. **WAHA LID compatibility.** Senders identified by privacy IDs without a phone number are
   currently ignored. Investigate whether they can be supported.
6. **The sharp dependency and the production startup guard disagree.** Resolve this without
   weakening security.
7. **Hosting compatibility**: verify the frontend on Cloudflare Pages and the backend on
   Azure.
8. **A comprehensive audit**: functional, security, concurrency and deployment readiness.

Out of scope until authorised: deployment, Azure or Cloudflare infrastructure changes,
activating live workflows, changes to automation ownership, and sending real notifications.
