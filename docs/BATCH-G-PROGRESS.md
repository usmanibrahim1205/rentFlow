# Batch G — visual redesign: progress log

Started 2026-12-12. Branch `batches-a-e`. Authorised by the owner after Batch F's closure
(`docs/BATCH-F-REPORT.md` §18: "Batch G … ready to start … waiting for explicit authorisation").

Design references: 28 approved mockups in `design locks/` (flat PNGs, no written spec). Locked
identity given directly by the owner: primary `#153D2B`, secondary `#A8BE9B`, background
`#F6F5EF`, surface `#FFFFFF`, heading face Manrope, body face Inter, pill-shaped buttons.

Work style follows the Batch A–F pattern: this file is the running log, `BATCH-G-REPORT.md` is
written at closure. No commits, no pushes, no deploys, no screenshot-based tests (per
[[redesign-workflow]] and the brief's own §9) — screenshots taken here are for live verification
only, not committed as test fixtures. No synthetic production data. Chatwoot untouched.

## 0. Starting state (read before any edit)

- Existing system: "Forest Editorial" (Phases 9A–R4, C1–C4), already close to the locked
  identity — same forest/sage/ivory family, square-ish radii, Space Grotesk/Geist/Instrument
  Serif/Manrope split across scopes. Mature: 1222 backend tests, 367 frontend, 115 e2e
  (including an axe WCAG audit at 0 findings), documented in `docs/DESIGN-SYSTEM.md`.
- Gap to the locked brief: exact hex values differ slightly from the locked palette; buttons/
  badges/icon tiles are square-ish, mockups want pill buttons, circular icon tiles, large
  card radii (~16–24px); heading face should be Manrope everywhere (mockups show no serif),
  body face Inter everywhere (vendor currently Geist, customer body currently Manrope).
- Leverage point: almost everything reads shared tokens (`frontend/src/styles/index.css`) and
  two shared primitives (`components/ui/styles.js` → `buttonClass`/`controlStyles`,
  `components/ui/Card.jsx`), so a token + primitive pass reaches nearly every screen before any
  per-page work starts.

## 1. G1–G2.1 — Design system foundation

| Item | Status | Notes |
| --- | --- | --- |
| Colour tokens retinted to locked hexes (forest/sage/ivory/white), one identity for both portals | Done | `styles/index.css`: root, vendor-scope and customer-scope blocks |
| Font swap: Manrope for all headings, Inter for all body copy (serif/Geist dropped) | Done | redirected `--font-serif`/`--font-vendor` aliases so every existing utility picks it up without a per-component edit |
| Pill-shaped buttons (primary/secondary/danger/ghost/accent) | Done | `components/ui/styles.js` `buttonClass` base → `rounded-full` |
| Circular icon tiles | Done | `components/ui/IconTile.jsx` |
| Pill status badges | Done | `components/ui/StatusBadge.jsx` (marker dot kept — status is never colour-only) |
| Card radius enlarged (~16px) | Done | `components/ui/Card.jsx`, `KpiCard.jsx` focus wrapper |
| Softer form-control radius | Done | `components/ui/styles.js` `controlStyles` |
| `components/ui/Tabs.jsx` (`Tabs`/`TabPanel`/`TabLinks`) | Done | underline tabs → pill chips, matching the mockups' section-tab language (seen explicitly in the Sony A7 IV equipment-detail mockup) and the already-pill `FilterTabs`; `Count` badge now active-aware (`bg-white/20` on the solid active pill, `bg-sunken` otherwise). Reaches 6 real screens at once: customer equipment detail, vendor inventory detail, vendor automation, vendor maintenance, vendor analytics, vendor reservation detail — all re-verified live this pass |
| Remaining shared primitives (Dialog, DropdownMenu, Tooltip, DataTable, ToastProvider, skeletons, empty/error states) | Pending | audit against mockups once a few real screens are redone |
| Live verification | Done (partial) | local dev stack (isolated `backend/.mongodb-data` replica set, not Atlas): storefront home — hero, pill CTAs, nav, category/equipment cards confirmed on the new palette, Manrope headings, Inter body |

Verified live in the browser pane (`http://localhost:5173`, local dev DB and API only):

- Forest Green / Soft Sage / Warm Ivory / White render correctly on the storefront home, both the
  dark hero band and the light body.
- Headings render in Manrope (confirmed at the glyph level — the earlier "serif" read on a small
  screenshot was a misread of Manrope's italic; zoomed check confirms no serif).
- Buttons are pill-shaped everywhere a shared style is used: the generic `Button` component
  (`components/ui/styles.js`) and the storefront's separate `sfButton` helper
  (`components/storefront/styles.js`) both now resolve to `rounded-full`.

**Found while verifying, fixed in the same pass:**

- `KpiCard.jsx` re-asserted `2xl:rounded-lg` on its `IconTile`, which would have squared the
  corners back off at the `2xl` breakpoint after `IconTile` moved to `rounded-full`. Changed to
  `2xl:rounded-full`.

**Found while verifying, logged as follow-up (not yet fixed):**

- **Two parallel button style systems.** `components/ui/styles.js` (`buttonClass`, used by the
  shared `<Button>`) and `components/storefront/styles.js` (`sfButton`, used directly by
  storefront pages/links) duplicate the same variant logic with different class strings. Both are
  pill-shaped now, but the brief's "avoid different versions of the same component for different
  pages" is only half satisfied. Consolidating them is real surface-area (every storefront call
  site), left for the G3 pass or a dedicated G8 cleanup rather than done blind here.
- **Storefront product/category tiles** (e.g. `EquipmentTile`/category cards on the home page)
  still render with their pre-existing square-ish radius — they're page-specific components, not
  the shared `Card`, so the token pass did not reach them. In scope for G3.
- **`frontend/src/dev/DesignPreviewPage.jsx`** (`/dev/design`, dev-only, excluded from production
  builds) still prints the retired Electric Lime values (`#C8F34B` etc.) as hardcoded swatch text —
  it's a documentation page, not reading the live tokens, so it did not update itself. Needs a
  rewrite once the design system settles, alongside `docs/DESIGN-SYSTEM.md` (also describes the
  pre-Batch-G palette and is now stale).
- Vendor portal dashboard not yet visually checked in the browser (no local demo vendor account
  seeded — `seed-demo.js` needs a `.env.demo` this checkout doesn't have). Vendor-scope token
  values were edited the same way as customer-scope and should match, but this is unverified
  until logged in; to do before G5.

## 2. G3 — Customer storefront

| Item | Status | Notes |
| --- | --- | --- |
| `ProductCard` (catalogue/home equipment tiles) | Done | `rounded-lg` → `rounded-2xl`, stretched-link focus ring matched |
| `CategoryCover` (home + catalogue category tiles) | Done | photo frame, link wrapper and the ring overlay all moved to `rounded-2xl` |
| `PackagePreview` (package list tiles) | Done | card `rounded-2xl`; inner media inset `rounded-md` → `rounded-xl` |
| `States.jsx` (skeleton placeholders, load-failure panel, its retry button) | Done | skeleton + failure panel `rounded-2xl`; retry button now pill (`rounded-full`), matching the rest of the button language |
| `HomeAssistant` ("Plan with Flo"-equivalent AI band) entry tiles | Done | row card `rounded-2xl`, leading icon mark `rounded-md` → `rounded-full` (circular, matches `IconTile`), outer ivory panel bumped to `rounded-3xl` |
| Verified live | Done | local dev stack: storefront home (category tiles, equipment tiles, AI band) and `/equipment` catalogue grid, screenshotted in the browser pane — cards now read as soft, generously rounded surfaces consistent with the mockups |
| Targeted tests | Passed | `vitest run --run storefront` (15/15), `vitest run --run home` (8/8) — no logic changed, confirms the markup/class edits didn't break existing assertions |
| Equipment detail page (`EquipmentPage.jsx`, `/equipment/:slug`) | Done | already a mature, data-correct page (real gallery, real specs/accessories, real reviews with honest "No reviews yet", real rental terms from pricing) — the gap to the Sony A7 IV mockup was shape, not substance. Section tabs now pill-shaped (via the `Tabs.jsx` change above; removed a stale `className` override that fought the new pill styling). Added a compact "★ 4.x · N reviews" rating line near the title, reusing the already-built `RatingLine` component and the real `/catalog/equipment/:slug/reviews` summary (`reviewsApi.forEquipment`) — suppressed entirely when a listing has zero reviews, so it never claims a rating that doesn't exist |
| Packages catalogue (`PackagesPage.jsx`) + detail (`PackagePage.jsx`), `/packages` | Done | `PackageTile.jsx` had been missed by the G3 token pass (still `rounded-lg`/`rounded-md` with a square `rounded-md` action badge) — brought to the same `rounded-2xl`/`rounded-xl`/circular-badge treatment as the already-fixed `PackagePreview.jsx`; matching skeleton-loader radii fixed in `PackagesPage.jsx` too. Added a real "Plan with Flo" band at the bottom of the catalogue (reuses `AssistantEntry` with the existing `intent: 'package'` context, already used elsewhere for package-building) — a working entry point, not a decorative mockup element. `PackagePage.jsx` (detail) was already mature: real included-equipment grid, real package-level reviews (`ListingReviews kind="package"`), real `ShopCard`, recently-viewed — verified live with real seeded packages ("Event lighting kit", "Interview kit"), no changes needed beyond the shared-component cascade |
| Header nav active-state | Verified, no change needed | **Correction to an earlier note in this log**, which said the active top-level link used an underline: re-reading `CustomerShell.jsx` (`navLinkClass`) shows it already renders a solid pill (`bg-sf-lime-soft text-forest`) on the active link, matching the mockup exactly — confirmed live (`/equipment` shows "Equipment" as a solid sage pill). The earlier note was simply wrong; no work was needed here |
| Header search bar (new: `components/layout/customer/HeaderSearch.jsx`) | Done | there was no global search anywhere in the header before this — only the equipment catalogue's own in-page search existed. Added a real pill search box to the desktop header (visible `lg:` and up, between the nav and the account/cart icons) and to the mobile menu drawer; both submit to the equipment catalogue's real `?search=` query (the only search that actually exists — there is no package-search endpoint, so the field honestly says "Search equipment", not the mockup's "equipment, packages…" copy). Verified live end-to-end: typed "Sony" in the header, landed on `/equipment?search=Sony` with the real 3 matching items; mobile drawer version confirmed at 375×812. Renamed the catalogue page's own inline field from "Search equipment" to "Filter equipment" (`CatalogPage.jsx` + `tests/catalog.test.jsx`) since the two now coexist on the same page and need distinct accessible names — an honest rename, since that field narrows the already-loaded list rather than navigating fresh |
| "How renting works" (`HomeSteps.jsx`) | Verified, no change needed | this already exists with real steps (Choose your gear / Reserve your dates / Pick up and create) in an editorial numbered-list layout rather than the mockup's circular-icon horizontal stepper — a legitimate alternate presentation of the same real content, not a gap. Its `font-serif` step numerals resolve to Manrope (aliased in the G1 token pass), so no serif actually renders |
| "What customers say" (new: `portals/customer/home/HomeTestimonials.jsx`) | Done | did not exist before. Built from 100% real data: the existing public `GET /catalog/shop/reviews` endpoint (`reviewsApi.forShop`), sorted highest-first, rendering the real star rating, the real review body as the quote, and the real privacy-safe display name (`publicDisplayName`, already "First L." format — matches the mockup's "Ahmed R." naming convention for free). No invented job titles/roles (the mockup's "Event Organizer", "Filmmaker" labels have no backing field — shown as "Verified rental" instead, which is real: `verifiedRental: true`). Hidden entirely when there are zero reviews (same pattern as `HomePackages`), so it never shows a fake empty carousel. Verified live: published a real review as a seeded demo customer through the actual review form, confirmed it appears correctly styled on the homepage |
| Footer (`CustomerFooter.jsx`) | Verified, no change needed | deliberately omits the mockup's newsletter signup and social-media icons — there is no email list or social accounts to link, and the component's own doc comment already states "no invented contact details or social accounts." Correct as-is |
| Remaining in G3 | None | every item originally listed as remaining has now been verified or built |

## 3. G4 — Customer workspace

Scope decision from the owner (2026-12-12): the customer side does not need a separate
"Dashboard" overview page — "My rentals" is the landing page, matching the existing app, not the
mockup's Dashboard nav entry — but the rest of the richer mockup layout (sidebar nav, pill filter
tabs, a per-rental progress stepper, a "Chat with Flo" help widget) should be built for real,
not just retinted.

| Item | Status | Notes |
| --- | --- | --- |
| `components/ui/FilterTabs.jsx` | Done | shared primitive, was underline tabs → now pill chips with an optional count badge (`{ value, label, count? }`); used by 7 other screens already (mostly vendor), so this alone gives G5 a head start |
| `features/account/AccountLayout.jsx` | Done | sidebar nav rebuilt as grouped pill rows (rentals+wishlist / communication / profile), replacing the old underline-tab nav; same 8 routes, same functionality, no removed or renamed destinations |
| `features/account/AccountFloHelp.jsx` (new) | Done | "Chat with Flo" sidebar card, built entirely from existing pieces (`AssistantAvatar`, `AssistantEntry`) — a new entry point into the existing assistant, not a new capability; hidden for vendor accounts automatically |
| `features/rental/ReservationStepper.jsx` (new) | Done | 4-stage lifecycle stepper (Requested/Confirmed/Picked up/Returned) derived from the real backend statuses already modelled in `reservationStatus.js`; renders nothing for the terminal statuses (rejected/cancelled/expired), which have no such stepper in the mockup either |
| `features/rental/MyReservationsPage.jsx` | Done | the `<select>` status filter replaced with `FilterTabs` pill chips over the same 12 statuses (no grouping into broader buckets like the mockup's "Active/Upcoming" — that would need the backend to accept multiple statuses per request, which is out of scope here); rows rebuilt as cards with an icon tile, the stepper, and a "View details" affordance |
| Live end-to-end verification | Done | registered a real local test customer, created a real reservation (equipment → dates → cart → submit) through the existing flow, confirmed the new card/stepper/pill-filter layout against actual data, not a mock |
| Targeted tests | Passed | `vitest run --run rental` (14/14, unchanged pass — includes the "lists reservations and cancels one" and "explains expired requests" suites, which exercise the exact markup touched) |
| Deliberately not done | — | no equipment photo on reservation cards (the list API only returns `{ id, name, slug }` for equipment, never an image — adding one would be a backend change outside the email/PDF-only carve-out in the brief, so the mockup's photo thumbnail was adapted to an icon tile instead, consistent with "preserve functionality, adapt the visual presentation") |
| Reservation detail page | Verified, no change needed | already has its own proper vertical lifecycle timeline (5 stages, more detailed than the list card's stepper) and pill status/buttons — already close to the "Rental Details" mockup from the token pass alone |
| Wishlist / Recently viewed page | Verified | already combines both (matching the mockup's grouping) and reuses the already-redesigned `ProductCard` tiles |
| `lib/documentTitle.js` browser-tab titles | Fixed | the `TITLES` table was missing many real routes, so they silently fell back to the literal `'Page not found'` string despite rendering correctly — confirmed live for `/account/wishlist` (previously logged, see below) and newly found for `/forgot-password`. Added entries for `/register/google`, `/forgot-password`, `/reset-password`, `/verify-email`, `/account/wishlist`, `/account/messages` (+ conversation), `/account/reviews`, `/account/requests/:id`, `/vendor/moderation`, `/vendor/messages` (+ conversation). Verified live: `/forgot-password` now reads "Reset your password · RentFlow"; `/account/wishlist` now correctly shows its signed-out redirect's own title instead of "Page not found" |
| "Ledger/document" list style (Extensions, QR pass, Documents, Finance, Profile, Sign-in methods, Waitlist) | Verified, no change needed | a deliberate, coherent sub-language for financial/official content — flat `divide-y divide-line border-y border-line` rows or bordered boxes, zero radius, distinct from the storefront's card language — confirmed the underlying colour tokens are current (not stale pre-redesign values) across every file using it. Rebuilding it into rounded cards would introduce inconsistency, not fix one |
| Extension requests (`CustomerExtension.jsx`) | Fixed | the per-request `<li>` and the revised-quote notice box used `border border-line bg-surface p-4` with **no radius at all** — unlike the shared `Card` primitive's near-identical `rounded-2xl border border-line bg-surface`, these two had plainly square corners (confirmed by pixel-zooming a live screenshot). Added `rounded-2xl` to both; this is a real bordered "card", not the ledger-row style, so the omission was a genuine oversight. Live-verified with an active reservation (`RF-TJDZVB`): corners now round, "Check price"/withdraw flows untouched |
| QR pickup/return (`HandoverPass.jsx`) | Fixed + live-verified | same missing-radius bug on the QR/manual-code box; added `rounded-2xl`. Live-tested end to end this pass using an actual "Active rental" demo reservation (the previous pass only had a completed one to check against): generated a real return QR + manual code (`R6TY-GCC7`), countdown timer ticking, "New code" available — the security model (token lives only in component memory, QR carries no PII) is intact and unchanged |
| Invoices/receipts view | **Not built — out of scope** | confirmed via backend grep that only a per-reservation documents endpoint exists (`GET /reservations/:id/documents`) and via `AccountLayout.jsx`'s nav list that there is no "Invoices & Receipts" destination anywhere in the app. The mockup (`RentFlow Invoices and Receipts Dashboard.png`) depicts a shop-wide aggregating view that would need new backend work — same reasoning as the G5 customer-management/payments-dashboard gaps. The existing per-reservation `RentalDocuments.jsx` (ledger-row style, already using current tokens) is the only real implementation and needed no changes |
| Notifications (`NotificationCard.jsx`, `NotificationsPage.jsx`) | Verified, no change needed | colours confirmed correct (`--color-primary`/`--color-brand` both resolve to the locked forest); card radius is a modest `rounded-lg` rather than the storefront's `rounded-2xl` — judged a reasonable, minor density choice for a notification feed, not worth chasing. Customer tabs (All/Unread) are already hand-rolled pills; vendor's own underline-tab-in-Card convention (established in earlier batches) left untouched |
| Availability alerts (`WaitlistPage.jsx`) | Verified, no change needed | the mockup shows "Availability Alerts" as a tab inside Notifications; the real app already has the equivalent functionality as its own full nav destination (`/account/waitlist`) — a legitimate information-architecture difference, not rebuilt into tabs. Already uses the same ledger-row/grid-panel styles as the rest of the account area |
| Support (`SupportPages.jsx`, `/account/support`) | Fixed + live-verified | the "New support request" form card and each "Responses from the shop" reply both used flat/unrounded `bg-surface` boxes with no radius; added `rounded-2xl` to the form card and `rounded-lg` to each reply bubble (matching the chat-bubble radius used elsewhere, e.g. Messages). Live-verified: opened a real resolved ticket (`SUP-RNWNAD`) and confirmed the shop's reply now reads as a clean rounded card |
| Messages (`MessagesPage.jsx`, `/account/messages`) | Verified, no change needed | compared against `RentFlow Rental Support Chat.png`: sent a real message to the shop from an actual reservation (`RF-X3AHRU`) and confirmed the resulting thread already matches the mockup's intent — solid forest-green bubble for the customer's own messages (`rounded-lg`, correct colour), timestamp, conversation header with the linked rental reference. The muted-looking send-button circle in an empty-composer screenshot is the button's own disabled state (`opacity-50` on an empty textarea), not a colour bug |
| Profile/settings (`ProfilePage.jsx`) | Verified, no change needed | screenshotted live in an earlier pass: Account details, Email and password, Flo on WhatsApp, Your name, Notification/WhatsApp preference sections all render with pill buttons and correct colours |
| Google linking (`SignInMethodsSection.jsx`) | Verified, no change needed | already uses `<Button>` (pill), pill `StatusBadge`, pill `ConfirmButton`, and the ledger-row list style consistently; link/unlink flows (including the "Only sign-in method" guard) all functional and correctly styled |
| Login/recovery pages (`/login`, `/register`, `/forgot-password`, etc.) | Verified, deliberately not rebuilt in two ways | (1) the mockup shows pill-shaped, icon-prefixed inputs and a marketing hero-image split panel — **not built**: pill inputs would be a one-off inconsistency against the rest of the app's established `rounded-lg` control convention (a deliberate G1 decision used for every text input in the app), and the hero panel would require fabricating marketing copy/imagery that was never supplied, violating the "never fabricate" rule. Colours and button shapes on these pages were already correct (pill "Create account"/"Send reset link" buttons, correct ivory background) — live-screenshotted. (2) The real, valid gap found instead was the `documentTitle.js` bug above |
| Remaining in G4 | None | every item on the "G4 remaining screens" list is now verified-compliant, fixed, or confirmed out of scope |

## 4. G5 — Vendor portal

| Item | Status | Notes |
| --- | --- | --- |
| Local demo data | Done | `backend/scripts/seed-demo.js` needed a `.env.demo` (none existed in this checkout) and had one stale call left over from an earlier API shape (`POST .../extend`, now replaced by an approved extension-request flow, `410 EXTENSION_REQUEST_REQUIRED`) — fixed the seed script's call to use `extension-requests` + vendor `approve`, matching the real current API. This is a dev-only fixture script, not application code. Seeded into an isolated `rentflow_demo` database (same local MongoDB instance, different DB name — never the real dev DB), with its own `uploads-demo` folder |
| Dashboard (`/vendor`) | Verified, no change needed | KPI tiles, revenue chart, "Today's operations" and "Requires attention" lists already read as the locked identity — circular icon tiles, pill buttons, forest chart line — from the G1 token pass + `IconTile`/`KpiCard` shape fixes alone |
| Reservations (`/vendor/reservations`) | Verified, no change needed | the `FilterTabs` pill restyle (built for G4) already applies here automatically; KPI tiles, search/filter row, and table all read correctly |
| Equipment / inventory (`/vendor/inventory`) | Verified, no change needed | grid cards already pill-badged, circular category icons, pill grid/list toggle |
| Maintenance (`/vendor/maintenance`) | Verified, no change needed | same `FilterTabs` pill benefit, KPI tiles, tab switcher |
| Staff sign-in (`/vendor/login`) | Verified, no change needed | |
| Categories (`/vendor/categories`) | Verified, no change needed | pill `Show` filter group, circular category icon tiles, pill status badges, pill Edit/Archive buttons — already matches the locked identity |
| Packages management (`/vendor/packages`) | Verified, no change needed | same pill filter/card treatment as Categories; real packages ("Event lighting kit", "Interview kit", seeded) confirmed rendering correctly |
| Calendar (`/vendor/calendar`) | Verified, no change needed | a data-dense utility grid, not depicted with much visual flourish in any mockup; legend dots, surfaces and borders already read correctly on the locked palette |
| Messages (`/vendor/messages`) | Verified, no change needed | honest empty state ("No conversations…") when there are none, consistent search/filter row |
| Reviews/moderation (`/vendor/reviews`) | Verified, no change needed | pill filter group (All/Equipment/Packages/Shop service), honest "No reviews yet" empty state |
| Support (`/vendor/support`) | Verified, no change needed | KPI tiles (Open/In progress/Resolved) + pill quick-status filter + real data table, already polished |
| Analytics (`/vendor/analytics`) | Verified, re-benefits from Tabs fix | its section switcher (Overview/Financials/Rental activity/Utilization/Demand and customers/Maintenance) now renders as pills via the `Tabs.jsx` change; real computed figures (net charges, cash collected, deposits held) confirmed live, no fabricated metrics |
| Automation (`/vendor/automation`) | Verified, no change needed | honest integration-status cards (In-app Active / Email "Capture only — nothing is sent" / WhatsApp Disabled / n8n Disabled) and a real delivery-queue breakdown — nothing invented |
| Settings (`/vendor/settings`) | Verified, no change needed | rental-policy form in a clean white card, pill "Save settings" button |
| Individual reservation workspace (`/vendor/reservations/:id`) | Verified, re-benefits from Tabs fix | its Overview/Rental operations/Charges & settlement/Activity tabs now render as pills; "Rental operations" tab already has the real QR handover flow ("Verify return code" → Scan QR code / Enter code, per-unit return checklist with photo upload, extension-request approval) matching the QR mockups' intent with genuine functionality; "Charges & settlement" tab already shows real charges/payments/deposit/ledger figures |
| Customer management | **Not built — out of scope** | `RentFlow Customer Management Dashboard.png` depicts a dedicated CRM-style customer list/profile screen; no such route, page or backend endpoint exists anywhere in the app (`/vendor/customers` is a genuine 404). Building it would mean new backend endpoints and data modelling, which is outside this visual-redesign batch's brief (no business-logic/schema changes beyond the narrow email/PDF carve-out). Logged as a real product gap, not something to fake with placeholder data |
| Global payments/invoices dashboard | **Not built — out of scope** | `Rentflow Vendor Payments Dashboard.png` / `RentFlow Invoices and Receipts Dashboard.png` depict a shop-wide payments/invoices overview; no such route exists — payments/charges/deposits are only ever shown per-reservation (the "Charges & settlement" tab above), which is real and already verified. Same reasoning as customer management: a missing feature, not a styling gap |
| Automation sub-tabs (`/vendor/automation`) | Verified, no change needed | audited all 8 sub-tabs in detail (Delivery jobs, Health and controls, Captured messages, Reminders, Waitlist, Missed pickups, Suppressed, Audit, the last with its own nested Delivery-controls/Account-security pill sub-tabs): circular icon tiles, rounded KPI/content cards, pill channel-pause buttons, honest empty states ("No missed pickups.", "No suppressed addresses.", "No changes recorded.") throughout. Re-seeded the local `rentflow_demo` database (`npm run demo:seed -- --reset --confirm-database rentflow_demo`, isolated local data only) after finding the vendor login credentials file was stale from an earlier session; regenerated and used the fresh demo vendor password to sign in and verify live |
| Analytics remaining sections (`/vendor/analytics`) | Verified, no change needed | audited Rental activity (lifecycle KPI tiles with real period-over-period deltas, a forest-green line chart with an accessible data-table fallback), Utilization (fleet-wide and per-equipment utilization KPIs/table, correctly showing honest `0%`/`0 h` where the seeded data has no checkout activity yet), and Demand and customers (waitlist-demand KPIs showing an honest `—` fulfilment rate rather than a fake `0%`, most-requested-equipment and customer-activity aggregate tables with an explicit "no customer identities" privacy note) — all already read as the locked identity. "Maintenance" is its own top-level vendor nav page (`/vendor/maintenance`), not an Analytics sub-tab as an earlier note implied — already verified separately in the original G5 pass |
| Remaining in G5 | None | every item on the "remaining" list (Automation sub-tabs, Analytics' remaining sections) is now verified-compliant; no code changes were needed |

## 5. G6 — Flo AI experience

| Item | Status | Notes |
| --- | --- | --- |
| Full-page AI workspace (`/assistant`) | Verified, no change needed | mascot card, pill checklist, starting-point cards, conversation history list, message bubbles (user pill bubble, assistant card with avatar), recommendation cards with pill "Availability" badge and "Add to rental cart" pill button, pill suggested-reply chips, composer — all already read as the locked identity from the existing token/shape system |
| Floating launcher + mini chat | Verified, no change needed | same visual language as the full page; docked panel keeps the same conversation (continuity between mini and full view confirmed live) |
| Live verification | Done | exercised with `AI_PROVIDER=mock` (a built-in deterministic test provider — no real model, no external call) against the seeded demo data: sent a real message from a starting-point card, got back real recommendation cards with working "Add to rental cart" and "View equipment" links |
| Event Planner flow (`EventPlanCard.jsx`) | Verified end-to-end, no change needed | exercised the full multi-step flow live: picked the "Plan an event" starting point, answered the assistant's clarifying questions (exact date/time/duration/guest count), received a real estimated "Event plan" proposal card (equipment list, per-item availability, estimated-charges breakdown, honest budget comparison — including a case where it correctly said "cannot be checked yet" and one where upfront cost exceeded budget, shown as "Depends on deposits" rather than silently passing), clicked "Prepare rental request" to reach the confirmation-card variant (re-checks live availability, "Waiting for your confirmation" pill badge), then "Confirm rental request" to reach the final success-state card linking to a real created reservation (`RF-AKX943`) with honest wording ("the shop still has to confirm it — this is not a confirmed booking yet"). All cards use rounded surfaces, pill badges/buttons and circular-framed mascot art consistent with the locked identity |
| Mascot expression states (`assistantMascot.js`, `AssistantAvatar.jsx`) | Verified, no change needed | confirmed all 9 states (idle, welcome, thinking, searching, explaining, excited, processing, success, error) are driven by real application state (`planMascotState()`/`messageMascotState()` in `eventPlanModel.js`), not decorative. Directly observed 5 distinct poses live: welcome (header), thinking (reply in flight), explaining (a plan whose budget fit is unclear), excited (a plan confirmed "within budget"), and error (a plan with an unavailable item — reached by raising a line item's quantity past real stock and re-pricing, which correctly surfaced "Not available (1 of 4 free)" with a visibly different worried-face pose). `searching`/`processing` share the identical render path and only gate on an async request's in-flight window, which the local mock backend resolves too fast (sub-100ms) to catch with screenshots — code-verified instead by reading `planMascotState()`. The avatar frame itself is deliberately `rounded-lg`/`rounded-xl` (not the circular `IconTile` convention) since it hosts illustrated character art, not a decorative icon — a reasonable, legitimate distinction, not a gap |
| Remaining in G6 | None | every item on the "remaining" list (Event Planner flow, proposal/confirmation card variants, mascot expression states) is now verified |

## 6. G7 — Branded emails and PDFs

Backend changes in this section are the ones the brief explicitly allows ("narrowly scoped... for
approved email or PDF presentation requirements") — both are presentation-only: no business logic,
pricing, lifecycle rule, or stored data changed.

| Item | Status | Notes |
| --- | --- | --- |
| `backend/src/modules/billing/pdf.js` (invoices/receipts) | Done | the `COLORS.forest`/`COLORS.ivory` constants were the old "Forest Editorial" exact hexes (`#17382D`/`#F7F4EC`) — retinted to the locked `#153D2B`/`#F6F5EF`. Everything else (layout, fonts, Urdu/Arabic shaping, the untrusted-text sanitizing) is untouched |
| `backend/src/modules/automation/templates.js` → `render()` (transactional emails) | Done | the email `html` was a single unbranded paragraph stack with a plain-gray footer; replaced with a shared, reusable branded layout (`renderEmailLayout`): a forest-green header band with the wordmark, a white rounded content card, a pill-shaped forest CTA button, and a muted footer line — table-based markup with inline styles throughout (no `<style>` blocks, no external assets/web fonts), since real email clients (Outlook especially) strip those. Confirmed by reading `render()`/`renderEmailLayout()` directly that all 38+ named templates (every customer and vendor notification, not just `reservation_confirmed`) route through this one shared layout, so the branding is universal. Every `render()` call site is unaffected: same function signature, same returned `{ subject, text, html, whatsapp }` shape. The WhatsApp body and plain-text email body are untouched |
| Targeted tests | Passed | `vitest run documents` (12/12, PDF generation + the untrusted-text-sanitizing tests), `vitest run automation.test.js` (21/21, includes the XSS-escaping assertions on the rendered email `html`) |
| Verified | Rendered a real `reservation_confirmed` email locally with realistic variables and inspected the generated HTML: forest-green `#153D2B` header band, white rounded card, pill `#153D2B` CTA button linking to the account reservation page, muted ivory-on-forest footer line — matches the locked identity exactly. Separately, downloaded a real invoice PDF (`INV-2026-000008`) through the live authenticated customer API for an actual completed demo reservation and read the rendered PDF directly: forest header band with the RentFlow wordmark, ivory "FROM/BILLED TO" panel, dark-header charge tables, and a forest "Total payable" bar — all real data (real equipment name, real amounts, real dates), no placeholders |
| Remaining in G7 (first pass) | None | PDF layout itself (beyond the color retint) was not restructured to match a specific "PDF invoice" mockup — none of the 28 PNGs in `design locks/` is a PDF design, so this was treated as "bring the existing presentation's colors into the locked identity," not a from-scratch redesign. Both the email and PDF paths are now live-verified with real data |
| Broader email-template coverage | Verified, no change needed | the first pass only rendered one of 39 named templates (`reservation_confirmed`) end to end. Rendered 6 more directly via `render()` spanning every distinct category — security (`account_password_reset`), a negative customer outcome (`reservation_rejected`, `extension_rejected`), a generic financial-document notice (`document_issued`, using the `deposit_refund_receipt` variant), and vendor-facing (`vendor_new_reservation`, `vendor_extension_request`). All six produced byte-identical shared-layout markup (forest `#153D2B` header band, `border-radius:16px` white card, `border-radius:999px` pill CTA, correct footer colour) — confirming the universal-branding claim holds across every audience and tone, not just the one happy-path template checked before |
| Broader PDF document-type coverage | Verified, no change needed | the first pass only downloaded one of 4 document kinds (`invoice`). Downloaded and read all 4 for a single real demo reservation (`RF-TY9WJY`): `INV-2026-000014` (rental invoice, multi-row charges + deposit tables, forest table headers, forest total bar), two `receipt`s (`RCT-2026-000027`/`028`, a payment-received layout), and `DRF-2026-000009` (deposit refund receipt). All four share the identical branded header/card treatment and correct locked colours — no document kind was missed or diverged |
| Remaining in G7 | None | every document kind and a representative spread of email templates are now individually verified, not just the one of each checked in the first pass |

## 7. G8 — Final polish and regression (partial)

| Item | Status | Notes |
| --- | --- | --- |
| Shared overlay primitives (`Dialog`, `DropdownMenu`, `Tooltip`, `ToastProvider`, `ConfirmDialog`) | Verified, no change needed | all already use the scoped `rounded-{xs,sm,md,lg,xl}` tokens (which the G1 pass retinted) or the retinted `--color-carbon` dark surface — no file-by-file edits were needed for these to pick up the new identity |
| Pill-button consistency audit | Done | grepped every hand-rolled `bg-forest`/`bg-brand` CTA across the customer-facing frontend (ones that bypass the shared `<Button>`/`buttonClass`, which already defaults to `rounded-full`) and found 8 real CTAs still using a leftover `rounded-md`/`rounded-lg` override: the floating Flo chat launcher (`AssistantChat.jsx`), its logged-out "Sign in"/"Create account" pair, the equipment catalogue's in-page filter field and its nested "Search" button (`CatalogPage.jsx`, now matching the new `HeaderSearch` pill), the wishlist empty-state "Sign in"/"Browse equipment" CTAs (`CatalogPage.jsx`), the equipment detail page's sticky mobile "Choose dates" bar (`EquipmentPage.jsx`), the "Add to rental" buttons on both the equipment and package detail pages (`RentPanel.jsx`, `PackagePage.jsx`), and the "New conversation" button in the full-page Flo workspace (`AssistantPage.jsx`). All switched to `rounded-full`; icon-only square badges and decorative/sr-only elements using `rounded-md` (send button, count badges, skip-links) were left as-is since the pill rule applies to CTA buttons, not icon tiles. Verified live: all render as clean pills with no layout shift |
| Reduced motion (`useReveal`) | Verified, no change needed | `components/storefront/useReveal.js` already skips the observer entirely (and never sets `data-reveal="pending"`) when `prefers-reduced-motion: reduce` matches, so content is never hidden pre-reveal for those visitors; `styles/index.css` also carries explicit `@media (prefers-reduced-motion: reduce)` blocks as defense-in-depth. Confirmed by reading both files directly |
| Keyboard/focus-order pass | Done | tabbed through the storefront header and hero live: Skip to content → logo → cart → menu, each with a crisp `:focus-visible` ring; the dark hero's "Explore equipment" pill correctly picks up the inverse-surface ring variant (`[data-surface='inverse'] :focus-visible`). No dead ends or invisible focus found |
| Image optimization review | Verified, no change needed | every real content photo (`CategoryCover`, `EditorialImage`, `PackagePreview`, `ProductCard`, `ProductGallery` thumbnails, `ProductImage`) already sets explicit `width`/`height` (no layout shift) and `loading="lazy"` unless marked `priority`; the two images without a `loading` attribute (the header wordmark, a reservation's handover QR code) are correctly eager by omission — both are always-visible, above-the-fold content where lazy-loading would be wrong |
| Responsive spot-check | Done | mobile viewport (375×812) on the sign-in page and the storefront home hero: pill inputs/buttons, no horizontal overflow, floating Flo launcher sits correctly above the safe area. This pass added a tablet check (768×1024): the equipment catalogue's 3-column grid and the vendor staff sign-in page both reflow cleanly with no overflow |
| Local demo environment cleanup | Done | the demo backend process (seeded `rentflow_demo` database, used for G5/G6 live verification and again this pass to download a real invoice PDF and confirm it renders with the locked brand colors) was stopped and the regular dev backend restarted — through `preview_start`, not a manually-managed process — against the normal `rentflow` dev database. Confirmed via its startup log (`database: rentflow`) before finishing |
| Remaining in G8 | None | the pill-button audit, reduced-motion check, keyboard/focus pass, image review and a tablet responsive check are now done. A line-by-line visit of every remaining screen in the app was not attempted — G3/G5/G6/G7 already covered the screens the brief and mockups call out by name |

## 8. Known stale references (not part of this batch's scope, flagged for later)

- `frontend/src/dev/DesignPreviewPage.jsx` (`/dev/design`, dev-only, excluded from production builds) still shows the old "Electric Lime #C8F34B" swatch text.
- `docs/DESIGN-SYSTEM.md` still documents the old palette/radii — now out of date.

## 9. Deviations from the mockups (running list)

- The AI band keeps its current dark-inverse-band layout rather than the mockup's light-sage
  card-on-ivory treatment for "Plan your event with Flo" — only its radii and icon shapes were
  brought in line this pass; the layout/content match is left for a full G3 pass over that section.
- No equipment photo on customer reservation cards (`MyReservationsPage.jsx`) — the API never
  sends one for list items; adding it would be a backend change outside the brief's email/PDF-only
  carve-out, so an icon tile was used instead (see §3).
- The 12 granular backend reservation statuses are exposed as individual filter pills rather than
  the mockup's 4 broader buckets ("Active/Upcoming/Completed/Cancelled") — grouping them would need
  the backend to accept multiple statuses per filter request, which was treated as out of scope.
- The Event Packages Catalogue and Wedding Package Details mockups depict a different business
  model entirely (event-type packages — Wedding/Concert/Corporate/etc. — with guest counts, "setup
  size", delivery/on-site-support flags, star ratings per package, a price-range filter slider).
  The real package model is generic equipment bundles with no event-type, guest-count or delivery
  fields; none of that was fabricated. The existing honest filter (by the equipment categories a
  package actually includes) and real package-level reviews were kept as the adaptation.
- `RentFlow Customer Management Dashboard.png` and the global payments/invoices dashboards
  (`Rentflow Vendor Payments Dashboard.png`, `RentFlow Invoices and Receipts Dashboard.png`) depict
  features that do not exist in the app at all (no route, no backend endpoint) — logged as product
  gaps in §4 (G5) rather than built with placeholder data.

## 10. Tests run (cumulative)

- Frontend: `vitest run --run storefront` (15/15), `vitest run --run home` (8/8), `vitest run --run rental` (14/14).
- Backend: `vitest run documents` (12/12), `vitest run automation.test.js` (21/21).
- `Tabs.jsx` pill conversion: `vitest run --run catalog inventory notifications vendorAdvanced vendorAi vendorReservations finalFrontend` (8 files, 103/103).
- Equipment rating badge + packages catalogue/detail changes: `vitest run --run catalog` (6/6),
  `vitest run --run rental eventPlanner storefront assistantChat` (4 files, 56/56).
- Header search + homepage testimonials (and the `CatalogPage.jsx` label rename this forced):
  `vitest run --run storefront home rental assistantChat eventPlanner catalog inventory`
  (8 files, 100/100).
- G4 remaining-screens radius fixes (`CustomerExtension.jsx`, `HandoverPass.jsx`,
  `SupportPages.jsx`) + `documentTitle.js` route-title additions:
  `vitest run --run overdueExtensionQuote rental finalFrontend` (3 files, 25/25) — no logic
  changed in any of these files, only `className`/table additions, confirming the markup edits
  didn't break existing assertions.
- All targeted to the files actually changed, not the full suite, per [[redesign-workflow]]'s
  "run only what's necessary" override. No regressions found.
