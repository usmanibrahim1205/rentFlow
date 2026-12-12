# RentFlow transactional email

The [manifest](manifest.json) lists every Brevo name, subject, sender and existing event mapping. [Catalogue metadata](catalogue.json), the [shared layout](layout.mjs), and the existing [notification copy and format rules](../data/message-templates.json) produce the HTML and plain-text sources in [templates](templates/).

## Brevo drafts and verification

| Name                                                  | Brevo ID                                          | Verification                                                                                                                                                                                                                                |
| ----------------------------------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| RentFlow \| Rental Requests \| Request Received \| V1 | [1](https://app.brevo.com/templates/email/edit/1) | Inactive. Brevo desktop and phone previews displayed the full logo and substituted the sample greeting, badge, detail rows and action.                                                                                                      |
| RentFlow \| Rental Requests \| Rental Approved \| V1  | [2](https://app.brevo.com/templates/email/edit/2) | Inactive. Brevo preview rendered the sample correctly. One dashboard test delivered to the approved Gmail inbox and displayed the logo. The dashboard send omitted the preview JSON, so the inbox result verifies branding and sender only. |
| Remaining manifest entries                            | 3–29                                              | Created programmatically from the approved sources. The manifest records each ID.                                                                                                                                                           |

The production logo URL returns the same transparent 1,627 × 299 PNG as the [approved inverse asset](../../../../frontend/public/brand/rentflow-logo-inverse.png), at 47,608 bytes. The shared header displays it centered at 190 × 35 px with 32 px vertical padding over Forest Green. The Authentication Experience, Notifications and Availability Alerts, and Invoices and Receipts design locks informed the security copy, status badges and structured details. The current inverse symbol and wordmark come from the storefront asset.

The local browser rendered all 29 email keys at desktop and mobile widths using the exported n8n Code nodes. It checked identical headers, image decode and centering, long names, multiple equipment names, currency formatting, action URLs, missing optional data, and an image-blocked case. The [preview folder](preview/) contains screenshots and synthetic parameters. The backend suite passed 106 tests across the Brevo adapter, automation, document notifications and n8n workflows. The approved logo was visible in the delivered desktop Gmail test and in Brevo's generated previews for Outlook.com, Outlook 2007 and iPhone 11 Mail. The generated inbox previews used the raw template and verified branding only.

## Event illustrations

Every existing email key has a Lucide outline illustration, a semantic colour, and accessible alt text. The circular background and 36 px outline are baked into a transparent 304 × 304 PNG, displayed at 76 px. The illustration and centered heading sit below the original 190 px logo header. The notification message and CTA remain available as text when images are blocked.

[Artwork definitions](illustrations.json) → [PNG assets](illustrations/) → [Brevo CDN URLs](hosted-illustrations.json). All 29 public PNG URLs returned the exact generated file. The generator uses the project's installed Lucide React and Sharp packages without loading either library in email. To change the artwork, regenerate the PNGs, upload the changed files to Brevo Media and record their new URLs before rebuilding.

The in-place update kept all 29 template IDs and their metadata. Brevo previewed all 29 using the existing parameter contract. All 58 desktop and mobile screenshots are in [preview](preview/), with an additional image-blocked example. The parameterized test deliveries for Request Received, Rental Approved and Password Reset confirmed the exact logo and event PNG bytes, centered heading markup and resolved sample headings. The three drafts returned to inactive following the tests. The illustration rendered in the delivered Gmail message and in Brevo's iPhone 11 Mail, Outlook.com dark mode and Outlook 2007 previews. [Delivered test evidence](preview/illustration-delivery-verification.json)

## Hosted verification

Brevo read-back matched all 29 template names, subjects and HTML sources, with one ID per template and all templates inactive after testing. Drafts #1 and #2 were preserved with their existing reply-to settings. All 29 rendered with the synthetic payloads through Brevo's API preview. The preview endpoint required the approved existing contact as well as the sample parameters.

Three parameterized n8n sends reached the approved test inbox. Brevo recorded invoices on #21, verification on #28 and password reset on #29 as delivered. Each had one matching provider message. The secure workflow carried the security messages with its existing isolated execution settings. Brevo's image cache served bytes identical to the approved logo for all three. The delivered invoice included the sample reference, formatted amount and one PDF attachment. Both account challenges worked once against the isolated RentFlow application. Replaying the invoice event kept one provider send. Replaying the Brevo delivery through isolated W8 kept one delivered receipt and ignored the older acceptance event. The delivered security buttons redirected to the correct routes with token fragments intact. [Security delivery audit](preview/security-delivery-audit.json) · [Invoice, account flows and receipt replay](preview/live-n8n-invoice-verification.json)

Brevo still wraps the security links in tracking redirects under the account's current settings, despite the request for recipient-level opt-out. The redirects work, but disabling them is pending an account setting or Brevo support. The test used only the provisioning credential in a disposable n8n instance. Production delivery continues to use its existing credential. [Brevo tracking consent](https://help.brevo.com/hc/en-us/articles/37113920427922-About-email-tracking-pixels-and-the-CNIL-recommendation-in-Brevo)

The isolated retry harness passed all 12 checks, including simulated rate limits, timeouts, provider authentication errors and duplicate responses. [n8n retry evidence](preview/n8n-retry-verification.json)

## How events map

- The 24 email-eligible entries in [routing-rules.json](../data/routing-rules.json) resolve to 22 base templates. Account verification and password reset add two security entries. Four issued document types and the package waitlist variant bring the catalogue to 29.
- The existing `document.issued` event distinguishes invoice, supplementary invoice, billing adjustment and deposit refund receipt. Older jobs with an absent or unknown document type get the generic document template. A payment receipt is available through the account as part of the existing payment flow. The billing service emits no separate receipt notification.
- Equipment and package availability both use the existing `waitlist.available` event and account waitlist link. The package variant uses the waitlist selection already stored by RentFlow. Queued jobs that predate the added package variable use the equipment variant.
- The planner delivers vendor and support notices in-app. Extension requested is vendor-only and phone verification uses WhatsApp. Welcome and password-changed emails have no external route in the current registry.
- Financial emails offer authenticated document downloads using the existing rental link. The isolated hosted test also exercises Brevo attachment delivery with a synthetic invoice. The PDF fixture and injection are test-only.

## Parameters

| Parameter                                        | Source                                                                                                                                                                  |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `heading`, `greeting`, `preheader`, `paragraphs` | The email catalogue and existing event formatter. The greeting uses the recipient's first name or “Hello,” and the preheader uses the first body paragraph.             |
| `status_label`                                   | Optional catalogue copy. The colour and accessible badge wording are set by the template.                                                                               |
| `details`, `has_details`                         | Optional label/value rows from existing event or reservation records. Missing data is omitted. Equipment summary includes recorded quantities.                          |
| `highlight_label`, `highlight_amount`            | Optional formatted PKR amount from the dispatched job. Payment, deposit and document data stay distinct.                                                                |
| `action_url`, `action_label`                     | Existing authenticated route with event-specific CTA copy. Hosted requests check the production origin. Security jobs must carry the expected route and token fragment. |
| `note`, `current_year`                           | Optional PKT note and the application-generated year.                                                                                                                   |

Brevo auto-escaping stays enabled. The HTML uses documented conditional and loop syntax. All example payloads are synthetic. [Brevo Template Language](https://help.brevo.com/hc/en-us/articles/360000946299-Personalize-your-messages-with-dynamic-content-Brevo-Template-Language)

## Build and provision

Run from the repository root. The verification command uses the Playwright Chromium already installed for the project.

```text
node integrations/n8n/phase2/email/build-illustrations.mjs
node integrations/n8n/phase2/email/build.mjs
node integrations/n8n/phase2/build-workflows.mjs
node integrations/n8n/phase2/email/verify.mjs
```

The provisioning script uses an existing template-management credential supplied as `BREVO_API_KEY` in the process environment. The key remains in the process and in Brevo's HTTPS request header. The dedicated provisioning credential successfully listed, created, and previewed templates. The existing production delivery credential stays in n8n. List first, then create inactive missing drafts. Exact-name matches are verified and reused. Duplicate names or existing content mismatches stop the run for review. After an uncertain create, rerun list before another create. The preview command uses the read-only Brevo preview action with synthetic parameters. Set RF_LIVE_TEST_RECIPIENT to an existing approved Brevo contact for that preview call. Preview sends no email. [List templates](https://developers.brevo.com/reference/get-smtp-templates) · [Create template](https://developers.brevo.com/reference/create-smtp-template) · [Transactional preview](https://developers.brevo.com/reference/post-preview-smtp-email-templates)

```text
node integrations/n8n/phase2/email/sync.mjs list
node integrations/n8n/phase2/email/sync.mjs create
node integrations/n8n/phase2/email/sync.mjs preview
```

After read-back verification, the script records every provider ID in the manifest and writes brevo-template-ids.json for the staged workflow build. The checked-in plain-text alternatives are available for review. Brevo's create-template endpoint accepts HTML and the hosted send API ignores inline `textContent` alongside `templateId`. Confirm the actual multipart content in the approved test inbox. The inline fallback continues to render its local plain-text body. [Create template](https://developers.brevo.com/reference/create-smtp-template) · [Send transactional email](https://developers.brevo.com/reference/send-transac-email)

For in-place visual updates, keep a copy of the previous HTML before rebuilding and set RF_PREVIOUS_EMAIL_SOURCES to that directory. Run sync.mjs update and then sync.mjs preview. Update requires the recorded inactive ID, matching metadata, and either the previous or current expected HTML. It issues only an HTML update for changed drafts.

## Cutover and rollback

1. Verify Brevo renders every provisioned template. Use an isolated n8n run and only approved inboxes for parameterized sends. Inspect the subject, preheader, text MIME part, tracking, desktop and mobile branding, authenticated actions, acceptance and delivery receipts.
2. Keep the security cutover gated until the RentFlow Brevo account can deliver unwrapped verification and reset links. The test verified both redirect destinations and one-time application behavior. If account-level tracking is changed, repeat the approved isolated send and verify the delivered href directly before promotion.
3. Obtain explicit production cutover approval. Export current S3, S3X, S4 and S4X for rollback. Build staged replacements with the verified map and activate the RentFlow Brevo drafts for transactional use at the approved cutover. Deploy the planner change with the approved cutover for future package availability jobs. Import S3 and S3X before S4 and S4X so each sender has the hosted parameters when it switches. Retain the existing workflow IDs, delivery credential and settings.
4. Monitor accepts and receipts separately and check the application audit. Both send paths use the existing provider checkpoint, correlation metadata, and uncertain-outcome handling. The checked-in workflow exports build with hosted sending off. The map switches live-mode requests to hosted templates before the checkpoint, and missing or invalid mappings stop before the provider call.
5. For rollback, restore the saved S4 and S4X first, then restore S3 and S3X. To keep the branded inline layout, rebuild the four workflows without the map and reimport in the same rollback order. Keep deduplication, claims and receipts in place. Preserve provider-accepted and uncertain jobs for reconciliation and avoid resending them.

```text
node integrations/n8n/phase2/build-workflows.mjs --out "path to staged workflows" --brevo-template-ids integrations/n8n/phase2/email/brevo-template-ids.json
```
