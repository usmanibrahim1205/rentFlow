/**
 * Stable identifiers for the Phase 2 workflows and the credentials they reference
 * (names and ids only — never values). Shared by the builder and the test harness.
 */
export const WF = {
  S1: 'RfS1RentflowApi0',
  S2: 'RfS2RouteEvent00',
  S3: 'RfS3RenderMsg000',
  S4: 'RfS4SendBrevo000',
  S5: 'RfS5SendWaha0000',
  S6: 'RfS6ReportResult',
  W0: 'RfW0ConfigSync00',
  W1: 'RfW1EventIntake0',
  W2: 'RfW2EventSweep00',
  W3: 'RfW3Reminders000',
  W4: 'RfW4WaDispatch00',
  W5: 'RfW5Waitlist0000',
  W6: 'RfW6Recovery0000',
  W7: 'RfW7Health000000',
  W8: 'RfW8BrevoEvents0',
  W9: 'RfW9WahaEvents00',
  W12: 'RfW12ErrorHandle',
  // Milestone A: account-security delivery. W13 and copies of S1/S3/S4/S5 that keep NO
  // execution data (they carry one-time links and codes in memory only).
  W13: 'RfW13Security000',
  S1X: 'RfS1ApiSecure000',
  S3X: 'RfS3RenderSec000',
  S4X: 'RfS4BrevoSec0000',
  S5X: 'RfS5WahaSec00000',
  // Batch E: Flo on WhatsApp. F1 receives WAHA `message` webhooks, F2 recovers stuck
  // processing, F3 delivers Flo's replies. All three keep NO execution data (message text).
  F1: 'RfF1WaInbound000',
  F2: 'RfF2WaSweep00000',
  F3: 'RfF3WaReplies000',
  // Prepaid Phase 4: workflow 05, NayaPay notification emails (Gmail → RentFlow). Keeps NO
  // execution data (payment emails carry names and account details).
  P05: 'RfP05NayaPayIn00',
  T1: 'RfT1AuthProbe000',
  T2: 'RfT2RuleToggle00',
  T3: 'RfT3EnvProbe0000',
  T4: 'RfT4SettingSet00',
};
/** Credential references only — values are entered in n8n (never in this repository). */
export const CRED = {
  coreHmac: {
    type: 'crypto',
    id: 'RfCredCoreHmac01',
    name: 'RentFlow core – request signing (HMAC)',
  },
  coreBearer: { type: 'httpBearerAuth', id: 'RfCredCoreBear01', name: 'RentFlow core – bearer' },
  receiptsHmac: {
    type: 'crypto',
    id: 'RfCredRcptHmac01',
    name: 'RentFlow receipts – request signing (HMAC)',
  },
  receiptsBearer: {
    type: 'httpBearerAuth',
    id: 'RfCredRcptBear01',
    name: 'RentFlow receipts – bearer',
  },
  // Phase 2B: RentFlow signs each event push as a 60-second, single-use HS256 JWT; n8n's
  // Webhook node verifies it natively with this credential (passphrase = N8N_EVENT_WEBHOOK_TOKEN).
  eventWebhook: {
    type: 'jwtAuth',
    id: 'RfCredEvtJwt0001',
    name: 'RentFlow → n8n event push – JWT verification (HS256)',
  },
  brevoWebhook: {
    type: 'httpHeaderAuth',
    id: 'RfCredBrevoHook1',
    name: 'Brevo → n8n webhook token',
  },
  wahaWebhook: { type: 'httpHeaderAuth', id: 'RfCredWahaHook01', name: 'WAHA → n8n webhook token' },
  // Batch E: a separate header token for WAHA's `message` webhook (Flo inbound), so the
  // receipts webhook token cannot inject customer messages and vice versa.
  wahaInboundWebhook: {
    type: 'httpHeaderAuth',
    id: 'RfCredWahaMsgHk1',
    name: 'WAHA → n8n Flo inbound webhook token',
  },
  // Batch E: N8N_CONVERSATION_TOKEN — scope `conversation` only (WhatsApp intake/processing).
  conversationHmac: {
    type: 'crypto',
    id: 'RfCredConvHmac01',
    name: 'RentFlow conversation – request signing (HMAC)',
  },
  conversationBearer: {
    type: 'httpBearerAuth',
    id: 'RfCredConvBear01',
    name: 'RentFlow conversation – bearer',
  },
  // Prepaid Phase 4: N8N_PAYMENTS_TOKEN — scope `payments` only (NayaPay email intake).
  paymentsHmac: {
    type: 'crypto',
    id: 'RfCredPayHmac001',
    name: 'RentFlow payments – request signing (HMAC)',
  },
  paymentsBearer: {
    type: 'httpBearerAuth',
    id: 'RfCredPayBear001',
    name: 'RentFlow payments – bearer',
  },
  // The dedicated NayaPay mailbox (OAuth2, scope gmail.modify: read + label only).
  gmailPayments: {
    type: 'gmailOAuth2',
    id: 'RfCredGmailPay01',
    name: 'Gmail – NayaPay notifications mailbox (OAuth2)',
  },
  brevoApi: {
    type: 'sendInBlueApi',
    id: 'RfCredBrevoApi01',
    name: 'Brevo API (transactional e-mail)',
  },
  wahaApi: {
    type: 'httpHeaderAuth',
    id: 'RfCredWahaApi001',
    name: 'WAHA API key (simulated in Phase 2)',
  },
  testTrigger: {
    type: 'httpHeaderAuth',
    id: 'RfCredTestTrig01',
    name: 'TEST ONLY – harness trigger token',
  },
  wrongHmac: { type: 'crypto', id: 'RfCredWrongHmac1', name: 'TEST ONLY – unknown token (HMAC)' },
  wrongBearer: {
    type: 'httpBearerAuth',
    id: 'RfCredWrongBear1',
    name: 'TEST ONLY – unknown token (bearer)',
  },
};
