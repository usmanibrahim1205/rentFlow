# RentFlow Batch AI-6 verification

## Production release

Release `9c7a05da4c3e9e1dec150f6e5c8af12ff9b72a36` is live on Azure and Cloudflare Pages. Both deployments came from the same commit on `batches-a-e`. [GitHub release commit](https://github.com/usmanibrahim1205/rentFlow/commit/9c7a05da4c3e9e1dec150f6e5c8af12ff9b72a36) · [Cloudflare production deployment](https://dash.cloudflare.com/8019ab4ea9c0ba77bfbba7f6ab643353/pages/view/rentflow/fb5ed734-8fca-4638-bb6c-cb6e02dc143c)

| Acceptance check | Observed result |
| --- | --- |
| Backend | Full suite 1,423/1,424. The review-notification test timed out during the concurrent run. An isolated rerun of reviews and backup/restore passed 28/28, including that test. |
| Frontend | 405/405. |
| Playwright | 120/120 in one run against the final release commit, including both portals' accessibility, all six viewport widths, keyboard journeys and routing. |
| ESLint | Repository lint passed. |
| Production readiness and builds | 14/14 startup and recovery checks, 4/4 production-build browser checks, and successful standard and Cloudflare Pages builds. The Azure image imported the app as its unprivileged runtime user and matched the Git checkout's source. |
| n8n | 23/23 scenarios and 144/144 checks with real n8n and simulated providers. |

The merge reconciled customer Flo's overlapping assistant prompts and tool exposure with the upstream Chatwoot handoff and WhatsApp behavior. The storefront and vendor-host routing came through upstream. The Azure Node 22 container needed an IPv4 preference for the Vite prerender step. The adjustment was applied to the build only. The runtime image used the verified Git source and the existing two-network Compose configuration.

- **Cutover backup** · A fresh Atlas snapshot covered 60 collections, 2,591 documents, and 220 equipment uploads. A separate uploads archive, the PostgreSQL dump, n8n infrastructure configuration and the previous W0 export were included. The PostgreSQL dump passed archive parsing. The off-host age archive decrypted locally and matched all 280 manifest checksums. SHA-256 `ed034c8952d002bc6d03ea04f06a779d667054acda3c98ac66bdee7ca6b2c827`. The existing n8n key stayed separate.
- **Backend** · Healthy on Azure. The loopback and HTTPS readiness checks passed. All seven new collections and their 18 observed indexes were verified. Gemini remains configured as `gemini-3.5-flash-lite`. Chatwoot and WhatsApp Flo remain enabled, and n8n remains the delivery owner.
- **Frontend** · Cloudflare deployment `fb5ed734-8fca-4638-bb6c-cb6e02dc143c` succeeded on the existing production branch. The customer and vendor origins and API CSRF/CORS checks passed. The customer session, live catalogue, mini chatbot and full-page Flo loaded.
- **n8n** · W0 was updated in place to revision `82cd3c26-3850-460c-99cf-7213009d3b4d`. The one-off CLI execution initialized its Data Table module and used a separate task-broker port. The running n8n service stayed online. W0 registered `vendor_daily_briefing` as template 27. There are still 24 routing rules, and W3 and W4 kept their prior active revisions. Daily briefing delivery is disabled.
- **Production records and integrations** · Counts matched the cutover snapshot for existing users, rentals, equipment, units, financial records and stored AI conversations and messages. Both portals returned 200 on public route probes. Chatwoot, WAHA, n8n, PostgreSQL and Caddy reported healthy.
- **Authenticated vendor smoke** · The shared browser currently carries the customer session, which the vendor portal correctly rejects. The vendor dashboard briefing, Flo for Business, inventory intelligence, package builder and preparation screens still need the production vendor session. The full candidate Playwright run covered their deterministic behavior.
- **Remaining limits** · The accepted live Gemini HTTP 503 limitation remains. No new paid Gemini evaluation or real WhatsApp briefing test was run. A live WhatsApp briefing requires the owner's explicit recipient authorization.
- **Rollback** · Previous image `rentflow:covers-wa-6781277a99`, Pages deployment `8b219c29-0636-44ba-95e2-09090fd0aa45`, W0 revision `cf9d2e21-6138-451a-be5c-7841f566281a`. No rollback was required.

Release commits created during reconciliation include `cc53992`, `ddb2132`, `02030c9`, `7f7853f`, `c1cd590`, `e88d33a`, `0a876a8`, `0f4d8cc`, `6b36bf8`, `846e567`, `a0055d6`, `9866a00` and `9c7a05d`. The local package-pricing commit `eccc389` remains in history.

## Reconciliation checkpoint

The owner accepted the original local evidence and authorized release after merged-candidate verification. The original checkout remains intact. The release candidate includes local commit `eccc389` and the six upstream commits through `72edc73`. The customer Flo merge preserves Chatwoot handoff and WhatsApp prompts, and keeps the new rental-action tools on the web. The release candidate also carries the current `main` ancestry and preserves the `batches-a-e` production branch.

The release backup completed in Azure. It includes an Atlas logical snapshot of 60 collections and 2,592 documents, 220 equipment uploads, the n8n PostgreSQL dump and configuration, and W0 revision `cf9d2e21-6138-451a-be5c-7841f566281a`. The PostgreSQL dump passed archive parsing, and the encrypted off-host copy decrypted successfully and matched all 280 Atlas manifest checksums. The release uses a dedicated age identity held on the owner's workstation.

The rollback backend image is `rentflow:covers-wa-6781277a99`. The rollback Pages deployment is `8b219c29-0636-44ba-95e2-09090fd0aa45` on `batches-a-e` at `72edc73`. Production automatic deployment is enabled. The production branch advances only after the merged gates, backend readiness and W0 synchronization. The real WhatsApp briefing test still requires an explicitly authorized recipient.

## Pre-reconciliation regression and browser evidence

| Check | Observed result |
| --- | --- |
| Backend Vitest | 1,400/1,400 across 85 files on the full rerun. The first run was 1,396/1,400, including three timeouts and an expired-dismissal assertion run against a cached copy of the earlier implementation. The affected suites passed 212/212 and the final customer and briefing changes passed 47/47. |
| Frontend Vitest | 401/401 across 39 files on both full runs, including the final My Rentals accessibility assertion. The customer action, vendor action and briefing/insight suites passed 22/22 on the focused recheck. |
| Playwright | All 120 current tests passed across the full and focused runs. The first full run had 68 passed, 16 failed, 31 did not run. The second full run with three workers had 95 passed, 9 failed, 15 did not run. The nine failures and all 15 skipped entries passed in subsequent isolated browser runs. The new vendor history and comparison test also passed. A single fully green run is still due on the merged release candidate. |
| Browser accessibility | The standalone audit initially flagged two invalid list findings in My Rentals at 390 px and 1440 px. The full audit passed on the rerun after fixing the markup. |
| Browser responsiveness | The independent public, customer and vendor route matrix passed at 320, 390, 768, 1024, 1440 and 1920 px, including Flo for Business. |
| Browser keyboard and routing | 3/3 passed in the final focused run, covering both portals, deep links, history, error routes and redirects. |
| Production readiness | 14/14 passed. |
| Production build verification | 4/4 passed on each run, including after the accessibility fix. Both the normal and Cloudflare Pages builds succeeded. |

The browser verified customer mobile confirmation across mini chat and full view, including a single pending reservation and persistence after reload. It also verified available alternatives, a synthetic provider error recovery through Retry, and that notification preferences changed by keyboard survive reload. On desktop the vendor prepared both units through the manual and conversational entry points. Each rental stayed in preparation. In Flo the mascot moved to success immediately and the result survived reload. Vendor history could be searched and deleted, and the comparison displayed both exact server-returned periods. A package draft was refined and published only after confirmation. Tablet briefing settings loaded, and the mobile inventory filter displayed the resulting date interval without page-level horizontal overflow. Saved evidence shows the [customer proposal](batch-ai-6-screenshots/customer-mobile-proposal.png), the [vendor preparation card](batch-ai-6-screenshots/vendor-desktop-prepare.png), the [briefing settings](batch-ai-6-screenshots/vendor-tablet-briefing.png) and the [package draft](batch-ai-6-screenshots/vendor-desktop-package-draft.png).

The automated service journeys provide broader coverage than the browser checks. The browser runs above did not individually drive every vendor mutation or the complete customer revised-extension and package-request journeys. The deterministic HTTP suites exercised those paths with real services and synthetic records.

## Bounded Gemini evaluation

The configured model was used with synthetic records and isolated test accounts. The first pass used 17 requests, 86,189 input tokens and 697 output tokens. Eight requests returned HTTP 503. It verified the grounded briefing and exact comparison periods. The refinement produced a valid unpublished card with a degraded written summary. The retry ran only the three cases affected in the first pass. It used 9 requests, 33,314 input tokens and 673 output tokens, with five HTTP 503 responses. The retry verified both sufficient and insufficient inventory history with Gemini. The two live budget checks, including the Roman Urdu follow-up, remained unavailable. The deterministic intelligence suites exercise feasible and impossible budgets, fallback, package refinement and publication only on explicit confirmation.

## n8n briefing

The unfiltered n8n harness passed **23/23 scenarios and 144/144 checks** after an earlier credential import stopped during SQLite migrations. W0 passed all three sync checks, and the new briefing scenario passed all six checks against real n8n and simulated WAHA. The scenario checked disabled delivery, rejected an unverified recipient, queued one linked audit row and n8n job for the Karachi day, used the existing W4 checkpoint and sender, reported acceptance before a receipt, and prevented duplicates on repeat W3 ticks. The isolated staff recipient needed to be on the fixture’s existing WhatsApp allowlist. The deterministic suite checks the wrong delivery owner, stale day, and disabled settings at checkpoint. The full harness also passed the existing suppression, quiet-hours, pacing and provider receipt scenarios. Production template sync and live WhatsApp delivery remain release steps.

## Verification scope

The verification uses disposable MongoDB replica sets, synthetic sessions and catalogue records, and captured or simulated delivery. The live Gemini evaluation supplies only synthetic data. The approved nine features are the rows below. The handoff lists the AI-5 consistency pass separately, while this report covers the mascot and action wording with the related features.

| Feature | Main deterministic evidence |
| --- | --- |
| In-chat rental requests | Equipment, package and mixed proposals, editing, re-quoting, and pending reservation creation in `aiCustomerActions.test.js`. Customer browser coverage includes mini chat and full view. |
| Customer rental management | Rental status/details, cancellation, extension, revised terms, replays, ownership, and expiry in `aiCustomerActions.test.js` and `customerAiActions.test.jsx`. |
| Equipment substitution | Functional compatibility, real availability and prices, and re-quote on explicit replacement in `aiCustomerActions.test.js` and `customerAiActions.test.jsx`. |
| Flo for Business | Grounded metrics, charts and tables, precise periods, session and conversation access in `businessAi.test.js` and `businessAssistant.test.jsx`. |
| Vendor operational actions | Rental and extension decisions, equipment, pricing, inventory, maintenance, packages, payments, reminders and reviews in `businessActions.test.js` and `businessActions.test.jsx`. |
| Mark All as Prepared | Manual and conversational entry points, allocation state, idempotency and no automatic handover in the operations and business action tests. |
| Daily business briefing | Karachi calendar, dashboard facts, caching and refresh lease, fallback, verified recipients and scheduled delivery in `businessIntelligence.test.js` and `businessIntelligence.test.jsx`. |
| Inventory intelligence | Period selection, attribution, stock state, recommendations, and insufficient history in the same intelligence suites. |
| Intelligent package builder | Real items and availability, sum-of-items price, deposit, budget, refinement, stale price and explicit publication in the intelligence suites and the bounded live evaluation. |

Existing regression coverage checks that deposits stay out of rental revenue, historical financial records retain their original charges, extensions use recalculated terms with customer acceptance, and new customer requests require vendor approval. Vendor proposal tests check staff ownership, session binding, versions, expiry, idempotency and confirmation through the existing services. The model’s tool allowlists supply no refund, reversal, mass-messaging, or permanent-delete action.

## Confirmed changes

- Vendor Flo uses the confirmation card’s current state for its processing, success and failure poses. History still supplies the saved status when reopening a conversation.
- Customer closed cards describe the specific proposal. A dismissal can no longer turn an expired action into a dismissed one. A successfully executed action retains its result.
- The independent accessibility audit flagged invalid list markup on My Rentals at mobile and desktop widths. Each progress stage is now a list item, exposes its label to assistive technology on mobile, and marks the current stage with `aria-current="step"`.
- The daily briefing job and its Karachi-day audit row commit in one transaction. A stopped scheduler can retry before the commit without leaving a queued audit entry with no message.
- The briefing history shows WhatsApp acceptance until the provider reports delivery. The regenerated W0 workflow includes `vendor_daily_briefing`. The existing W3 reminder scheduler and W4 dispatcher handle the new template without a second sender.

## Production compatibility and configuration

- The seven new collections are `aiactionproposals`, `businessaiconversations`, `businessaimessages`, `vendoractionproposals`, `businessinsights`, `briefingdeliverysettings` and `briefingdeliveries`. Make sure their ownership/query indexes, unique proposal idempotency and day/cache indexes, and TTL indexes are ready before enabling production traffic. MongoDB Atlas supplies the transaction capability already needed elsewhere.
- The new routers and collections are additive. Briefing delivery defaults to disabled and the inventory cache is generated on demand. Existing rentals, financial records, catalogue records, users, conversations and integration settings require no rewrite. Keep the new collections during a binary rollback.
- Preserve the existing production Gemini settings. Confirm that the configured provider resolves a model and key and that encrypted System Settings use the current `AI_CONFIG_ENCRYPTION_KEY`. Check the configured request timeout and retry budget without printing values from secret files.
- Cloudflare Pages uses `npm run build:pages -w frontend`, output `frontend/dist`, and `frontend/.env.pages` points to `https://api.rentflow.software/api/v1`. Confirm the current Pages production branch, frontend aliases, Caddy upstream, Azure Compose env, and allowed origins before publishing.
- Confirm the live n8n owner and W4 channel settings using the existing integration controls. Use the current consent, quiet hours, suppression and pacing. Enabling the briefing requires an explicitly selected active vendor recipient with a WhatsApp-verified phone and a time in Asia/Karachi.

## Proposed Git organization

The initial working tree was unstaged. Local `eccc389` adds package recommendation/pricing. The tracked remote has six additional commits, including vendor-host routing, Chatwoot and WhatsApp behavior, and storefront polish. Both sides have changes in the customer AI area. Assemble a release candidate starting from the current upstream after approval, reconcile the local commit and AI expansion deliberately, and rerun the acceptance baseline on that candidate before pushing or rolling out.

1. Carry forward the local package recommendation/pricing commit where applicable, resolving overlapping AI-tools changes.
2. Add the customer Flo proposal, management and substitution changes with their tests and docs.
3. Add Flo for Business analytics and actions, including manual bulk preparation and mascot synchronization.
4. Add the briefing, inventory and package intelligence, W0 export, and verification evidence.
5. Review the existing catalogue import and cover assets, storefront/account polish, WhatsApp tone and verification work, and bounded backup/restore and runner changes as separately attributable changes. Preserve them in the working tree. Include any release dependency explicitly and require independent review before mixing unrelated changes into the release.

## Release procedure after written authorization

1. Fetch the current release branch and rehearse the merge in a clean checkout. Inventory the approved files, inspect overlap in routing, customer Flo, WhatsApp, catalogue and storefront changes, and repeat the full verification against the resulting SHA. Record the last known-good API image tag, Pages deployment and W0 workflow revision. Push the approved commits to a release candidate ref after review and verification. If Pages auto-publishes its production branch, advance that branch at step 6.
2. On the existing Azure VM, take an Atlas recovery point and back up the persistent uploads at `/srv/rentflow/data/uploads` using the existing access-controlled backup path. Export the active W0 and record its current template row/version. Verify backup completion and recoverability before changing the app. Keep the current env files and network.
   Where the existing VM backup runs with the service environment, use `npm run db:backup -w backend -- --out /srv/rentflow/backups`. This command also snapshots the configured uploads. Use the existing encrypted off-host copy and n8n PostgreSQL backup described in [the operations runbook](OPERATIONS-RUNBOOK.md).
3. From the approved checkout on Azure, run `RENTFLOW_IMAGE_TAG=<approved-sha> docker compose -f deploy/azure/compose.rentflow.yml --env-file deploy/azure/compose.env build rentflow`.
4. With that tag, run `RENTFLOW_IMAGE_TAG=<approved-sha> docker compose -f deploy/azure/compose.rentflow.yml --env-file deploy/azure/compose.env up -d --no-deps rentflow`. Startup awaits `Model.init()` for the registered models. Verify the seven collections and configured indexes, and wait for `/api/v1/health/ready` on the VM loopback and the public HTTPS API. Review startup, routing, CORS and proposal/briefing configuration using authorized read-only requests.
5. Update the existing W0 from `integrations/n8n/phase2/workflows/w0-config-sync.json` and run its manual config sync. Confirm the `vendor_daily_briefing` row in `rf_templates`. Keep existing W3, W4, WAHA sessions and provider settings. The simulated sync and delivery passed locally. Keep production daily delivery disabled until the recipient and real test are separately approved.
6. Deploy the Pages build through the existing production project from the same SHA. Verify customer and vendor origins, deep links, asset loads, session/CSRF paths, and read-only Flo and dashboard views. Use an explicitly authorized test recipient for a real WhatsApp briefing. Check acceptance and any later receipt separately and verify one job for the Karachi day.

## Rollback

1. If the issue affects briefing delivery, disable its setting through the existing vendor control and let the checkpoint suppress pending briefings. Preserve uncertain or accepted jobs for reconciliation.
2. Restore the prior Cloudflare Pages production deployment. Redeploy the previous API image with `RENTFLOW_IMAGE_TAG=<prior-tag> docker compose -f deploy/azure/compose.rentflow.yml --env-file deploy/azure/compose.env up -d --no-deps --no-build rentflow`. Restore the previous W0 revision if config sync introduced the fault. If the pre-release template table had no briefing row, remove that one row only after its pending jobs have been reconciled. W0 upserts templates.
3. Verify HTTPS, readiness, auth, storefront, vendor operations, and automation ownership after rollback. Leave production records, additive schema and indexes in place. Restore Atlas or uploads only for observed data loss through the approved recovery procedure, since point-in-time restore can discard later legitimate writes.
