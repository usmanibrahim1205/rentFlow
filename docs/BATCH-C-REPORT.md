# Batch C: Verified reviews, ratings and customer–shop messaging (completion report)

Date: 2026-12-10. Progress log: [BATCH-C-PROGRESS.md](BATCH-C-PROGRESS.md).

Nothing was committed, pushed, hosted or deployed. No production data or infrastructure was
touched, no real notification was sent (capture / simulated providers only), n8n workflows were
regenerated as local files only (not imported or activated) and delivery ownership was not
changed. Items marked **not verified** below have not been exercised in a real browser, behind a
real proxy or with real providers, and are not declared production-ready.

## 1. Audit findings

Summarised from the progress log (§1):

- Roles are `customer` and `vendor` only; there is **one shop**, every vendor account is its
  staff, and listings have no owner. "Vendor isolation" therefore means customer ↔ customer and
  customer ↔ staff isolation. There was no administrator role.
- `completed` is the only terminal state that proves a finished rental; it is reached only
  through the rental completion flow.
- No reviews, ratings or messaging existed. Support requests (tickets with a status workflow)
  and Flo AI conversations are different jobs and were left unchanged and separate.
- The event → planner → in-app notification / `NotificationJob` outbox pipeline, the shared
  `suppressionReason()` check and the n8n routing data were reusable as they are.
- One Node process behind Caddy or nginx, MongoDB replica set, no Redis, no WebSocket/SSE.

## 2. Reused components and patterns

| Need                         | Reused                                                                                          |
| ---------------------------- | ----------------------------------------------------------------------------------------------- |
| Sessions, roles, CSRF        | `authenticate`, portal routers (`/customer`, `/vendor`), global CSRF middleware                 |
| Validation and errors        | Zod `validate()`, `ApiError`, `op()` (`mongoose.trusted`) for server-built operators            |
| Atomicity / idempotency      | `runTransaction`, unique (partial) indexes, conditional updates                                 |
| Rate limits                  | `express-rate-limit` keyed by user, as in earlier batches                                       |
| Listings                     | `catalogService.getEquipment`, `packagesService.getPublic` to resolve public targets            |
| Notifications and automation | `recordEvent`, planner `ROUTES`, `NotificationJob`, `suppressionReason()`, templates, n8n data  |
| Shop identity                | `BUSINESS_NAME` (Batch B)                                                                       |
| Frontend                     | `useResource`/TanStack Query, cache clearing on user change, Button/Dialog/ConfirmDialog/       |
|                              | EmptyState/LoadError/Pagination/StatusBadge/TextAreaField/SelectField, Account/Workspace header |
| Tests                        | backend `testApp`/`signedIn` helpers and rental lifecycle; frontend `mockApi`, `renderApp`      |

No second notification system, user model, auth path or HTTP stack was added.

## 3. Review eligibility and rating rules

- Only the customer's own reservation with status **`completed`** qualifies (anything else:
  `409 RENTAL_NOT_COMPLETED`; another customer's reference: `404`).
- Targets: each **equipment** in the rental, each **package** booked, and the **shop**
  (service). Ratings for each are separate; the shop rating is never mixed into product ratings.
- One review per rental + target type + target: a unique index over **all** review records
  (including deleted ones) makes duplicates impossible under concurrency; the losing request gets
  `409 REVIEW_EXISTS`. A customer-deleted review can be re-published on the same record; one hidden
  by moderation cannot be re-created (`409 REVIEW_MODERATED`).
- Rating: integer 1–5 (strict). Text: 10–2000 characters after cleaning (control and bidi
  characters removed, line endings normalised); markup is stored verbatim and always rendered as
  text. No attachments.
- Customers can edit (not when hidden) and delete (soft delete: text and the shop's response are
  cleared). Every change is recorded in the append-only `ReviewAudit` (no text copied).
- Public display: first name + last initial, "Verified rental", date, "edited", the shop's
  response. Average (one decimal), count and 1–5 distribution are computed live from published
  records via a covering index (no cached counters to drift). Sorting (recent / highest / lowest),
  rating filter and pagination are server-side and bounded (limit ≤ 20, page ≤ 100). An honest
  "No reviews yet" state is shown when there are none.

## 4. Vendor response and moderation architecture

- **Responses:** shop staff can create, edit or remove one public response per review. Staff
  cannot change or delete a customer's review. Each response action is audited; the customer gets
  an in-app notification when a response is first published.
- **Reports:** customers and staff can report a review (fixed reasons, optional note ≤ 500, not
  their own, one open report per reporter); participants can report a conversation or a message.
  Reports record reporter, role, reason, time and status (`open` / `actioned` / `dismissed`).
- **Moderators:** a `moderator` capability on a vendor account, granted or revoked only by an
  operator on the server (`npm run moderator -w backend -- --email … --grant|--revoke
--confirm-database`, audited to `backend/logs/moderator-capability.log`). No API grants it.
- **Review moderation:** hide (requires an open report by someone else; fixed reason) and
  restore; hidden reviews leave the public list and aggregates immediately. Reports can be
  dismissed. Reviews are **never hidden automatically**, never because of a low rating, and no AI
  moderation is used.
- **Conversation moderation:** a moderator can open a conversation only if it has a report, and
  must give a reason; every view is recorded in the append-only `ModerationAccess`. Moderators can
  hide a message, lock and unlock a conversation (a locked conversation answers
  `423 CONVERSATION_LOCKED` to new messages). Report lists contain no message text.

## 5. Messaging transport architecture

- **REST is authoritative:** sending, reading, history and read state are ordinary authenticated
  REST calls (CSRF, validation, limits). A message is persisted in a transaction before the
  response is sent.
- **Ordering and recovery:** each conversation has a monotonic `seq` assigned by an atomic `$inc`
  in the send transaction. Clients fetch `after=<lastSeq>` (≤ 100 per call) on reconnect, so
  missed messages are recovered from MongoDB; history pages backwards with `before` (≤ 50).
- **Idempotency:** each send carries a `clientId`; a unique `{conversation, sender, clientId}`
  index means a retried send returns the stored message (`200`, `replayed: true`) instead of a
  duplicate. The UI reuses the id on "Retry".
- **Live hints:** Server-Sent Events (`GET /{portal}/messages/stream`) over the existing Express
  stack — no new dependency, no Redis, no paid service. The channel is derived from the session
  (customer → own channel, staff → shop channel); query parameters cannot widen it. Hints carry
  only ids and sequence numbers, never text. Heartbeat every 25 s re-checks the session and
  account; a signed-out or disabled account's stream is closed. Limits: 5 streams per account
  (oldest replaced: multi-tab safe), 500 per process (`503 STREAM_CAPACITY`).
- **Fallback:** without EventSource or after repeated stream errors the page polls every 20 s
  while visible; unread badges poll every 30 s while visible (like the notification bell).
- **Single-instance limitation:** the hub is in process memory. With more than one Node instance,
  a hint published on one instance does not reach streams on another; clients still see new
  messages on their next poll/reconnect/visibility refresh. A shared bus (e.g. MongoDB change
  streams or Redis pub/sub) would be needed before scaling out; it is not required today.
- Proxies: Caddy flushes `text/event-stream`; nginx honours the per-response
  `X-Accel-Buffering: no` header and its 90 s read timeout exceeds the heartbeat, so no proxy
  configuration change was needed (**not verified behind a real proxy**).

## 6. Authorization and privacy controls

- Every conversation query is scoped on the server: customers to their own conversations, staff
  to the shop's; reviews for customers to their own. Other ids answer `404` (IDOR tests).
- Starting a conversation checks its context: a public listing or the customer's own rental;
  staff can start one only for an existing reservation. Existing conversations are reused (unique
  `{customer, contextKey}`), including under concurrency.
- Read state: each side can move only its own read marker, clamped to the conversation.
- Staff are never identified to customers (messages show the shop name). Customers see no staff
  ids; public reviews show no customer ids or reservation references.
- Disabled accounts are refused on every route (existing `resolveSession`) and their streams are
  closed at the next heartbeat.
- Stored XSS: all text is stored as plain text and rendered by React as text (`whitespace-pre-line`);
  tests check that `<script>` and `<img onerror>` payloads are displayed, not executed.
- Frontend cache leakage: every query is cleared when the signed-in user changes (existing
  `useClearQueriesOnUserChange`); unread counts are keyed by account; streams close on sign-out.
  A frontend test signs one customer out and another in on the same device.
- Logs: request logs contain method, path and status only; message and review text is never
  logged or copied into events, notifications, audits or n8n payloads.
- Messages are private between the customer and the shop but are **not end-to-end encrypted**;
  the UI says so. Moderators read a conversation only through the audited, report-gated view.
- Flo AI has no tool or query over conversations, messages or reviews; Flo chats and human
  messages are separate models and pages.

## 7. Notification behaviour

| Event                   | Recipient | Channel                             | Dedupe / relevance                                                     |
| ----------------------- | --------- | ----------------------------------- | ---------------------------------------------------------------------- |
| `review.created`        | shop      | in-app                              | per review                                                             |
| `review.responded`      | customer  | in-app only                         | first response only                                                    |
| `message.inquiry`       | shop      | in-app                              | one per new customer conversation                                      |
| `message.vendor_unread` | shop      | in-app                              | one per conversation per read episode                                  |
| `message.unread`        | customer  | in-app + **email** (delayed 15 min) | one per conversation per read episode; email dropped if read or locked |

External messages contain the context label and a link to the conversation, never message or
review text. Existing consent, quiet hours, limits, pacing, retry and audit logic apply unchanged
(the new events go through the same planner and jobs). WhatsApp is not used for messages. The n8n
routing data (version `2026-12-10.2`) gained only `message.unread → message_unread` (email).

## 8. Models, indexes and migrations

New collections (all additive; no existing document is changed, no migration script is needed):

| Model              | Key indexes                                                                                                                                                                                                                             |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Review`           | unique `{reservation, targetType, target}`; `{targetType, target, status, publishedAt, _id}`; `{targetType, target, status, rating, publishedAt}`; `{customer, createdAt}`; `{status, publishedAt}`; partial `{openReports, updatedAt}` |
| `ReviewAudit`      | append-only (updates/deletes refused)                                                                                                                                                                                                   |
| `Conversation`     | unique `{customer, contextKey}`; inbox `{shop, lastMessageAt}` / `{customer, lastMessageAt}`; partial unread indexes                                                                                                                    |
| `Message`          | unique `{conversation, seq}`; unique `{conversation, sender, clientId}`; `{conversation, senderRole, seq}`                                                                                                                              |
| `Report`           | unique partial `{subjectType, subject, reporter}` where `status: open`                                                                                                                                                                  |
| `ModerationAccess` | append-only audit                                                                                                                                                                                                                       |

`User.capabilities` is a new optional field (absent by default). There are no unbounded arrays:
messages and audits are separate documents and every list is paginated.

## 9. API endpoints

Listed with authorization, CSRF and limits in
[API-SECURITY-MATRIX.md § Batch C additions](API-SECURITY-MATRIX.md#batch-c-additions-verified-reviews-messaging-moderation).
In short: public review lists and shop summary under `/catalog`; customer reviews under
`/customer/reviews`; staff reviews and responses under `/vendor/reviews`; conversations,
messages, read, report, unread and stream under both `/customer` and `/vendor`; moderation under
`/moderation`. New environment variables (with defaults): `MESSAGE_RATE_LIMIT_PER_MINUTE` (20),
`MESSAGE_NEW_CONVERSATIONS_PER_HOUR` (10), `MESSAGING_HEARTBEAT_SECONDS` (25),
`MESSAGING_MAX_STREAMS` (500).

## 10. Files

**New (backend):** `src/modules/reviews/{review.model,reviews.service,reviews.routes}.js`,
`src/modules/messaging/{messaging.models,hub,messaging.service,messaging.routes}.js`,
`src/modules/moderation/{report.model,moderation.routes}.js`, `src/utils/text.js`,
`scripts/moderator.js`, `tests/{batchCHelpers,reviews.test,messaging.test}.js`.

**Modified (backend):** `src/api/v1/index.js`, `src/app.js`, `src/config/env.js`,
`src/modules/users/user.model.js` (capabilities), `src/modules/automation/{events,planner,dispatch,worker,templates}.js`,
`package.json` (`moderator` script), `.env.example`, `tests/securityApiMatrix.test.js`
(new `/moderation` protection area).

**New (frontend):** `src/features/reviews/{reviews.api,StarRating,ListingReviews,ReportReviewDialog,ShopCard,MyReviewsPage,VendorReviewsPage,ModerationPage}.jsx|js`,
`src/features/messaging/{messaging.api,useMessaging,MessagesPage,ContactShopButton,MessageCustomerButton}.jsx|js`,
routes `account/messages/{index,$conversationId}`, `account/reviews`,
`vendor/_staff/messages/{index,$conversationId}`, `vendor/_staff/reviews`,
`vendor/_staff/moderation`, `tests/batchC.test.jsx`.

**Modified (frontend):** `features/catalog/EquipmentPage.jsx`, `features/rental/PackagePage.jsx`
(reviews section and shop card), `features/rental/ReservationDetailPage.jsx` (message the shop,
review prompt), `features/vendor-reservations/VendorReservationDetailPage.jsx` (message
customer), `features/account/AccountLayout.jsx`, `components/layout/vendor/VendorShell.jsx`
(nav items and unread badges; Moderation only for moderators), `routeTree.gen.ts` (generated),
`tests/customerAccount.test.jsx`, `tests/vendorWorkspace.test.jsx` (nav inventories).

**Other:** `integrations/n8n/phase2/data/{routing-rules,message-templates}.json` and the
regenerated workflow files, `deploy/env/rentflow.production.env.example`,
`docs/{API-SECURITY-MATRIX,AUTOMATION-N8N-PHASE2,BATCH-C-PROGRESS,BATCH-C-REPORT}.md`.

## 11. Regression results

| Check                                 | Result                                                                                                                                   |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Backend full suite (isolated test DB) | **1105 / 1105 passed**, 77 files (baseline 1058; +47 Batch C)                                                                            |
| Frontend full suite                   | **335 / 335 passed**, 31 files (baseline 324; +11 Batch C)                                                                               |
| ESLint                                | backend and frontend: no errors                                                                                                          |
| Prettier                              | every Batch C file created or changed is formatted                                                                                       |
| Production frontend build             | `npm run build` succeeds (route tree regenerated)                                                                                        |
| Earlier run                           | first full backend run: 2 failures, the route inventory (fixed: new `/moderation` area) and the intermittent reservation race test (§12) |

Existing tests were changed only where they list destinations on purpose: the route inventory
(new protection area) and the account and vendor nav inventories (new Messages / Reviews items).
No assertion was weakened, no test skipped and no timeout raised.

## 12. Security and concurrency findings

- Concurrent first reviews for the same rental + target: exactly one is created (unique index).
- Concurrent conversation starts for the same context: one conversation (upsert on a unique key).
- Concurrent sends: distinct, gap-free sequence numbers; duplicate `clientId` replays the stored
  message. Read vs send race: unread counts stay consistent (forced write conflict in `markRead`).
- Cross-account access, impersonation via body/query fields, unauthorized stream subscription,
  self-reporting, hiding without a report, and unreported conversation access are all refused
  (tests).
- **Pre-existing, outside Batch C:** `concurrencyAudit` › "confirm vs reject vs cancel" failed once
  in the first full run (2 successful transitions) and passed in 4 isolated and 3 whole-file
  reruns. `confirmed → cancelled` is a valid transition, so when the vendor's confirm commits
  before the customer's cancel even reads the reservation, both succeed **sequentially** — the
  test assumes all three requests overlap. This is a timing assumption in the test, not a double
  transition; it was left unchanged (tests are not weakened in this batch) and is recommended for
  a follow-up that makes the race deterministic.

## 13. Infrastructure requirements

None new. MongoDB replica set (already mandatory), one Node process, Caddy or nginx as today.
Free tiers remain sufficient. Scaling to several Node instances would need a shared hint bus for
live updates (§5); correctness does not depend on it.

## 14. Known limitations and deferred verification

- **Not verified in a real browser:** the live stream (EventSource reconnects, multiple tabs,
  background tabs), scroll preservation when loading older messages, keyboard and screen-reader
  behaviour of the new pages, responsive layouts. Frontend tests run in jsdom (no EventSource:
  the polling fallback is what is exercised there). Screenshot/Playwright checks were deferred as
  instructed.
- **Not verified behind a real proxy:** SSE through Caddy/nginx in production.
- **Not verified with real providers:** the delayed `message_unread` e-mail (simulated delivery
  only; Brevo template id 9025 is a placeholder that must be created before n8n delivery).
- Single-instance live hints (§5). No end-to-end encryption. No attachments, calls or group chat
  (out of scope). Moderators are shop staff, because there is no platform operator role.
- Vendor review rows show the rental reference as text (the vendor list does not carry the
  reservation id needed for a direct link).

## 15. Batch D readiness

Ready to proceed: the review and messaging models are additive and isolated, every new route is in
the security matrix and route inventory, and no rental, inventory or billing code path changed
(tests confirm messages and reviews do not mutate rentals). Before production use: run the
deferred browser and proxy checks above, create the Brevo template, and decide who holds the
moderator capability.
