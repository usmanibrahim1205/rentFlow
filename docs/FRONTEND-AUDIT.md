# Frontend audit and Phase 9 redesign plan (Phase 9A)

Audit of `frontend/src` at commit `53f89c6` (end of Phase 8), before any redesign. Companion to
[DESIGN-SYSTEM.md](DESIGN-SYSTEM.md).

**Stack:**

- React 19 and React Router 8 (route objects, lazy modules), Tailwind 4 (`@theme` tokens), Recharts 3.
- About 13,500 lines in 107 source files.
- Before 9A, no icon library (one inline SVG), no dialog component and no web fonts (system UI stack).

## 1. Route inventory

Source: `frontend/src/app/routes.jsx`. Every route renders inside `AppShell`; a route-level
error boundary keeps the shell usable when a page throws.

### Customer: public

| Path               | Screen                                               | Module                              |
| ------------------ | ---------------------------------------------------- | ----------------------------------- |
| `/`                | Home                                                 | `portals/customer/CustomerHomePage` |
| `/login`           | Customer sign-in                                     | `features/auth/CustomerLoginPage`   |
| `/register`        | Create account                                       | `features/auth/RegisterPage`        |
| `/equipment`       | Catalogue (filters in URL)                           | `features/catalog/CatalogPage`      |
| `/equipment/:slug` | Equipment details, availability calendar, rent panel | `features/catalog/EquipmentPage`    |
| `/packages`        | Packages                                             | `features/rental/PackagesPage`      |
| `/packages/:slug`  | Package details                                      | `features/rental/PackagePage`       |
| `/rental`          | Rental cart, quote and checkout (submit request)     | `features/rental/RentalPage`        |

### Customer: signed in (`RequireAuth role="customer"`)

| Path                               | Screen                                         | Module                                     |
| ---------------------------------- | ---------------------------------------------- | ------------------------------------------ |
| `/assistant`                       | AI assistant                                   | `features/assistant/AssistantPage`         |
| `/account`                         | Profile and preferences (`AccountLayout` tabs) | `features/account/ProfilePage`             |
| `/account/reservations`            | Reservation history                            | `features/rental/MyReservationsPage`       |
| `/account/reservations/:reference` | Rental details, progress, extensions           | `features/rental/ReservationDetailPage`    |
| `/account/notifications`           | Notifications                                  | `features/notifications/NotificationsPage` |
| `/account/waitlist`                | Waitlist                                       | `features/notifications/WaitlistPage`      |
| `/account/support`                 | Support requests                               | `features/assistant/SupportPages` (list)   |
| `/account/support/:reference`      | Support request detail                         | `features/assistant/SupportPages` (detail) |

### Vendor (`/vendor/login` public; the rest `RequireAuth role="vendor"` + `VendorLayout`)

| Path                                                                     | Screen                                                                   | Module                                                         |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------ | -------------------------------------------------------------- |
| `/vendor/login`                                                          | Staff sign-in                                                            | `features/auth/VendorLoginPage`                                |
| `/vendor`                                                                | Dashboard ("Today's operations")                                         | `features/operations/VendorDashboardPage`                      |
| `/vendor/reservations`                                                   | Reservations list                                                        | `vendor-reservations/VendorReservationsPage`                   |
| `/vendor/reservations/:reservationId`                                    | Reservation: lifecycle, handover, units, inspection + AI assist, finance | `vendor-reservations/VendorReservationDetailPage`              |
| `/vendor/calendar`                                                       | Booking calendar                                                         | `vendor-reservations/VendorCalendarPage`                       |
| `/vendor/inventory`                                                      | Equipment list                                                           | `inventory/InventoryListPage`                                  |
| `/vendor/inventory/new`, `/:equipmentId/edit`                            | Equipment form                                                           | `inventory/EquipmentFormPage`                                  |
| `/vendor/inventory/:equipmentId`                                         | Equipment detail, images, units                                          | `inventory/EquipmentDetailPage`                                |
| `/vendor/inventory/:equipmentId/units/new`, `/vendor/units/:unitId/edit` | Unit form                                                                | `inventory/UnitFormPage`                                       |
| `/vendor/units/:unitId`                                                  | Physical unit detail                                                     | `inventory/UnitDetailPage`                                     |
| `/vendor/categories`                                                     | Categories                                                               | `inventory/CategoriesPage`                                     |
| `/vendor/packages`                                                       | Packages management                                                      | `vendor-reservations/PackagesManagePage`                       |
| `/vendor/overview`                                                       | Stock summary                                                            | `portals/vendor/VendorOverviewPage`                            |
| `/vendor/maintenance`                                                    | Maintenance records · Equipment health tab                               | `operations/MaintenancePage` (+ `vendor-ai/MaintenanceHealth`) |
| `/vendor/analytics`                                                      | Analytics, insights, questions                                           | `vendor-ai/AnalyticsPage`                                      |
| `/vendor/automation`                                                     | Delivery, captured messages, reminders, waitlist, missed pickups         | `notifications/AutomationPage`                                 |
| `/vendor/support`, `/support/:reference`                                 | Support inbox and detail                                                 | `assistant/VendorSupportPage`                                  |
| `/vendor/notifications`                                                  | Notifications                                                            | `notifications/NotificationsPage`                              |
| `/vendor/settings`                                                       | Operations settings                                                      | `operations/OperationsSettingsPage`                            |
| `/vendor/account`                                                        | Profile                                                                  | `account/ProfilePage`                                          |

### Shared and system

| Path / trigger           | Screen                                                               |
| ------------------------ | -------------------------------------------------------------------- |
| `*`                      | `pages/NotFoundPage`                                                 |
| wrong role               | `pages/AccessDeniedPage` (via `RequireAuth`)                         |
| page error / shell error | `pages/RouteErrorPage` / `RootErrorPage`                             |
| `/dev/design` (dev only) | Design foundation preview (new in 9A; absent from production builds) |

That makes 8 public customer routes, 8 signed-in customer routes, 19 vendor route patterns
(24 paths), 3 system screens and 1 development route.

## 2. Component inventory (before 9A)

### Layout and navigation

- **`AppShell`** — the one shell for both portals: top bar with "Rentals", Packages, "Ask
  RentFlow" or "Vendor portal", the notification bell, `AccountMenu`, a footer with
  `ApiStatus`, and a navigation progress rule.
- **`VendorLayout`** — 13 horizontal text tabs inside the customer shell.
- **`AccountLayout`** — 5 text tabs.
- **`AccountMenu`** — sign-in links, or the name and sign-out.

### Shared UI

| Folder      | Components                                                                                                                                                                                    |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ui/`       | `ActionError`, `ConfirmButton` (inline two-step), `EmptyState`, `LoadError`, `PageHeader`, `Pagination`, `StatusBadge`, and `styles.js` (`buttonStyles`, `inputStyles`, `filterSelectStyles`) |
| `form/`     | `FieldShell`, `TextField` (duplicated FieldShell's logic), `SelectField`, `TextAreaField`, `FormMessage`, `SubmitButton`                                                                      |
| `feedback/` | `LoadingState`, `ErrorState`                                                                                                                                                                  |
| `status/`   | `ApiStatus`                                                                                                                                                                                   |

### Feature-level reusable pieces

- **Booking:** `AvailabilityCalendar`, `PeriodPicker`, `QuoteBreakdown`, `RentPanel`, `RentalProgress`, `StatusHistory`.
- **Catalogue:** `StockIndicator`, `JoinWaitlistButton`, `NotificationBell`, `PreferencesSection`.
- **Operations:** `HandoverForms`, `FinancePanel`, `UnitsPanel`.
- **Vendor AI:** `InspectionAiPanel`, `MaintenanceHealth`.
- **Assistant:** `StructuredAnswer`, `AssistantEntry`, `AssistantAboutEquipment`.
- **Inventory:** `ImageManager`, `EquipmentForm`.

### Usage counts

- `buttonStyles` is used in 41 files;
- `StatusBadge` in 22;
- `PageHeader` in 19;
- `EmptyState` in 19;
- `LoadingState` in 37.

### Pattern inventory

| Pattern                 | Current state                                                                                                                                                     |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Forms                   | `TextField`/`SelectField`/`TextAreaField` in 20 files; raw `<input>` + `inputStyles` in 11 files (about 31 raw inputs across 18 files); 8 native date/time inputs |
| Tables                  | 8 raw `<table>`s (inventory, categories, equipment units, reservations, finance, analytics ×3, assistant comparison), each with its own classes and `min-w-[…]`   |
| Dialogs                 | **None**. Confirmation is inline (`ConfirmButton`); no modal, drawer or menu exists                                                                               |
| Notifications UI        | Bell with polling count; notification list page; automation console; no toasts                                                                                    |
| Status indicators       | `StatusBadge` (4 tones; warning used the orange accent); about 10 separate tone/label maps                                                                        |
| Loading / empty / error | Consistent components, plus 3 ad-hoc "Loading…" paragraphs (e.g. home categories)                                                                                 |
| AI interfaces           | Assistant chat with structured answers and verified facts; inspection assist panel; maintenance health; insights and analytics questions                          |
| Charts                  | Recharts `BarChart` ×3 in Analytics, colours hard-coded with fallbacks, with a table toggle                                                                       |
| Responsive              | Single max-w-6xl column; tab bars scroll horizontally; tables have their own `overflow-x-auto` (12 places)                                                        |

## 3. Identified issues

Measured with `npm run design:screens`. That script writes `overflow.json` per run, recording the page scroll width at 390 px.

### Layout and responsive

1. **Mobile overflow:** 13 of 35 captured screens scrolled horizontally at 390 px.
   - Every signed-in customer page reached 405 px: the header holds Rentals, Ask, the bell, Rental, Account and Sign out on one line.
   - Categories reached 534 px: a table not wrapped in its own scroll region.
   - Not found reached 403 px.
2. **Vendor navigation:**
   - 13 flat, ungrouped text tabs, with the last ("Profile") clipped at 1440 px.
   - It sits _under_ the customer top bar, so the vendor portal has two navigation bars and no shell of its own.
   - "Rentals" in the top bar leads vendors back to the public catalogue.
3. **Shell:** both portals share one shell, so the customer portal has no product-led navigation and the vendor portal has no operational frame.

### Typography

4. **Typography:**
   - system fonts only; no display face;
   - h1 sizes from `text-2xl` to `text-4xl`;
   - 239 × `text-sm` and 204 × `text-xs`, with no named roles;
   - 17 files render their own `<h1>` instead of `PageHeader`.

### Components and consistency

5. **Duplicated components:**
   - `Status` (SupportPages and VendorSupportPage);
   - `Stat` (VendorDashboardPage and VendorOverviewPage);
   - `Section` (EquipmentDetailPage and EquipmentForm);
   - `EquipmentCard` (catalogue and assistant);
   - five hand-built tab bars (VendorLayout, AccountLayout, Maintenance, Automation, Analytics), only one with `role="tablist"`;
   - `TextField` duplicated `FieldShell`.
6. **Buttons:**
   - 5 inline `bg-ink px…` button class strings outside `buttonStyles`;
   - `small` buttons were 24–28 px tall, used 36 times;
   - no loading state or icons.
7. **Forms:**
   - mixed `TextField` and raw input + `inputStyles`;
   - input borders were `#e7e5e4` on white (1.2:1), below the 3:1 non-text contrast needed for control boundaries;
   - **bug:** `aria-describedby` pointed at a hint that is not rendered while an error shows (fixed in 9A in `FieldShell`).
8. **Cards:** 13 `border bg-surface p-*` boxes around whole sections (e.g. the home "Ask RentFlow" panel and the Analytics panels), where a separator would do.
9. **Accent colour:**
   - the orange `accent` doubled as brand colour, warning tone and eyebrow text (28 uses), so warnings and branding looked alike;
   - the focus ring was orange too.
10. **Icons:** none. 35 text glyphs (`←`, `→`, `✓`, `×`) act as icons, plus one hand-drawn bell SVG.
11. **Status maps:** about 10 separate tone/label maps.
    - `RESERVATION_STATUS_TONES` is central; support, automation, waitlist, maintenance and units each define their own.

### Accessibility

12. **Accessibility findings:**
    - Good:
      - labels on Field components;
      - `role=alert`/`status` on messages and loading;
      - skip-free but logical landmarks;
      - `aria-current` on nav links.
    - Gaps:
      - no `:focus-visible` replacement where `focus:outline-none` is used on raw controls (the border change was the only cue);
      - tab bars are not tabs (no arrow keys, `aria-current` used for in-page views);
      - the availability calendar legend relies on colour (also has text);
      - chart colours were not tokenised;
      - small buttons were below 32 px;
      - no reduced-motion handling for the spinner and transitions.
    - `muted` `#78716c` on canvas measured 4.4:1, below AA for small text; now `#636360`, 5.6:1.

### Visual complexity

13. **Visual complexity:**
    - pages are mostly restrained, which is a strength;
    - the problems are inconsistency and density: the vendor dashboard repeats "Nothing here." seven times, and Analytics stacks bordered panels.

## 4. Components to preserve

These all work, are tested, and encode business rules:

- `FieldShell`;
- the `useResource` / `api/client` data layer;
- `RequireAuth`;
- `PageHeader`, `EmptyState`, `LoadError`, `LoadingState`, `Pagination`, `ActionError`;
- `ConfirmButton`, kept for inline low-risk confirmations;
- `StatusBadge`, whose API was kept and extended;
- `AvailabilityCalendar`, `PeriodPicker`, `QuoteBreakdown`, `RentalProgress`, `StatusHistory`;
- `HandoverForms`, `FinancePanel`, `UnitsPanel`, `InspectionAiPanel`, `MaintenanceHealth`;
- `StructuredAnswer`, including its verified-facts block;
- `NotificationBell` polling;
- `RentalCartProvider`.

Redesign restyles these and moves them onto the primitives. It does not rewrite their logic.

## 5. Consolidation plan

| Today                                                                        | Becomes                                                 | Phase            |
| ---------------------------------------------------------------------------- | ------------------------------------------------------- | ---------------- |
| `buttonStyles.*` on `<button>` + 5 inline button strings                     | `<Button>` (links keep `buttonClass`)                   | 9B–9E            |
| raw inputs + `inputStyles`                                                   | `TextField`/`SelectField`/`SearchField`/`DateTimeField` | 9B–9E            |
| 5 hand-built tab bars                                                        | `Tabs`/`TabPanel` (in-page) or `TabLinks` (URL)         | 9C–9E            |
| 2 × `Stat`                                                                   | `Metric`                                                | 9D               |
| 2 × `Status` (support)                                                       | `StatusBadge` + `SUPPORT_STATUS_TONES`                  | 9C/9E            |
| 2 × `Section`                                                                | `SectionHeader`                                         | 9D               |
| 8 raw tables                                                                 | `DataTable`                                             | 9D–9E            |
| 2 × `EquipmentCard`                                                          | one `EquipmentTile` in `features/catalog`               | 9B–9C            |
| ad-hoc tone maps                                                             | maps next to labels, tones from `StatusBadge`           | with each screen |
| inline confirmations for irreversible steps (cancel, reject, settle, retire) | `ConfirmDialog`                                         | 9D               |
| text arrows and glyphs                                                       | Lucide icons                                            | with each screen |
| `accent` legacy token                                                        | removed after the last use migrates                     | 9F               |

**Already done in 9A:**

- `TextField` now uses `FieldShell`;
- `SubmitButton`, `LoadError` and `Pagination` use `Button`;
- `NotificationBell` uses the Lucide bell;
- Analytics series colours come from `chartTheme`;
- `StatusBadge` warning no longer uses `accent`.

## 6. Proposed portal shells

### Customer (9B)

- **Top bar:**
  - left: wordmark;
  - centre: **Equipment** (`/equipment`), **Packages** (`/packages`) and **Ask RentFlow** (`/assistant`, shown to signed-in customers or leading to sign-in);
  - right: notification bell (signed in), **Rental** cart with count (`/rental`), and an account menu (`DropdownMenu`). The menu holds the Account links (Reservations, Notifications, Waitlist, Support, Profile) and Sign out, or Sign in / Create account when signed out.
- **Phones:** wordmark, cart and a menu button opening a drawer (`Dialog placement="right"`) with the same links. Nothing wraps or overflows.
- **Footer:** keeps "Staff sign in" and `ApiStatus`.
- **No new destinations:** every item above is an existing route.

### Vendor (9D)

- **Own layout:** replaces both the customer top bar and the tab strip under `/vendor`.
- **Sidebar:** 240 px `bg-inverse`, with groups taken from the existing routes:
  - **Operations:** Dashboard, Reservations, Calendar.
  - **Inventory:** Equipment (`/vendor/inventory`, also active on `/vendor/units/*`), Categories, Packages, Stock summary.
  - **Service:** Maintenance (Records / Equipment health), Support.
  - **Insight:** Analytics.
  - **System:** Automation, Settings.
- **Top bar:** page context (section / page), the notification bell, and an account menu (Profile `/vendor/account`, View public site `/`, Sign out).
- **Below `lg`:** the sidebar becomes a drawer opened from a menu button in the top bar.

## 7. Screen-by-screen redesign plan

Each subphase uses only the primitives and tokens. API calls and business rules stay unchanged, and tests are updated only where markup or labels change.

### 9B — Customer portal

| Screen                               | Changes                                                                                                                                                                                                                                               |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Shell                                | New customer top bar and mobile drawer (section 6); mount `ToastProvider` at the root; fixes the header overflow.                                                                                                                                     |
| Home (`/`)                           | `type-display` hero with one lime CTA. Category index as a flat ruled grid with counts, and photography where categories have images. The assistant entry is a quiet inline band, not a card. Replace the "Loading categories…" text with `Skeleton`. |
| Catalogue (`/equipment`)             | `SearchField` plus filter row (category, stock, sort). Mobile filters move into a drawer. One shared `EquipmentTile` (4:3 image, name, brand/model, `tabular-nums` price/day, `StockIndicator`). `Pagination`; empty and filtered-empty states.       |
| Equipment details                    | Two-column layout on `lg`: gallery left, sticky rent panel right. On phones the panel follows the price block. `DateTimeField` for pickup/return, lime "Add to rental". Calendar legend gains pattern/text markers. Specs as a definition list.       |
| Packages, package details            | Same tile and detail patterns; the included-items list as a ruled list with quantities.                                                                                                                                                               |
| Rental cart and checkout (`/rental`) | Selection rows, quantity controls and `QuoteBreakdown` restyled (charges vs refundable deposit vs total upfront). The submit step keeps the current flow, with a clear confirmation state.                                                            |
| Sign-in, register                    | Restyled `AuthCard` on `type-headline`; `SubmitButton` already updated.                                                                                                                                                                               |

### 9C — Customer account and AI

| Screen              | Changes                                                                                                                                                                                                                                                                     |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Account area        | `TabLinks` (or the account menu), Profile and `PreferencesSection` with `CheckboxField`.                                                                                                                                                                                    |
| Reservation history | Comfortable `DataTable` on desktop, stacked ruled list on phones; `StatusBadge`; `Pagination`.                                                                                                                                                                              |
| Rental details      | `RentalProgress` as a stepper; `StatusHistory` timeline; money summary with `Metric`; extension request in a `Dialog` (same API).                                                                                                                                           |
| Extensions          | As in rental details.                                                                                                                                                                                                                                                       |
| Notifications       | Ruled list with unread markers (text and weight, not colour only); mark-read actions as `Button`.                                                                                                                                                                           |
| Waitlist            | List with `StatusBadge` and a "leave" `ConfirmButton`.                                                                                                                                                                                                                      |
| Support             | List and detail on the support `StatusBadge` tones; message thread layout; `TextAreaField`.                                                                                                                                                                                 |
| AI assistant        | Conversation column (`max-w-reading`). `StructuredAnswer` tiles use `EquipmentTile`; the verified-facts block keeps its visual distinction; comparison table uses `DataTable`; provider-error and limit states use `LoadError`/`FormMessage`. No change to grounding logic. |

### 9D — Vendor operations

| Screen                                                          | Changes                                                                                                                                                                                                                                                              |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Shell                                                           | New vendor sidebar, top bar and drawer (section 6).                                                                                                                                                                                                                  |
| Dashboard                                                       | `Metric` rows (replacing `Stat`); queues as compact tables with counts; one shared "nothing here" line instead of seven.                                                                                                                                             |
| Reservations                                                    | `DataTable` (reference link, customer, period, status, total), `SearchField` and filters, `Pagination`.                                                                                                                                                              |
| Reservation detail (rental lifecycle)                           | Header with status and primary next action. `HandoverForms`, `UnitsPanel` and `FinancePanel` as ruled sections. Irreversible steps (reject, cancel, settle and complete, missed pickup) through `ConfirmDialog`. AI inspection assist stays inline (restyled in 9E). |
| Calendar                                                        | Token colours plus text labels; horizontal scroll region retained.                                                                                                                                                                                                   |
| Inventory list, equipment detail and form, unit detail and form | `DataTable`, `SectionHeader`, `ImageManager` restyle, form grid on `FieldShell`.                                                                                                                                                                                     |
| Categories                                                      | `DataTable` (fixes the 534 px overflow); create/edit in a `Dialog` (same API calls).                                                                                                                                                                                 |
| Packages, stock summary                                         | `DataTable` and `Metric`.                                                                                                                                                                                                                                            |

### 9E — Advanced vendor interfaces

| Screen                           | Changes                                                                                                                                                                             |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AI inspection assistance         | Findings as a review list (accept/edit/dismiss as `Button` groups); certainty as text plus badge; evidence thumbnails grid; "outdated" `StatusBadge`. Human-review rules unchanged. |
| Maintenance                      | `Tabs` for Records / Equipment health (proper tab semantics); records `DataTable`; open/complete forms.                                                                             |
| Equipment health                 | Classification filter (`Tabs` with counts), indicators table, AI explanation panel labelled as interpretation.                                                                      |
| Analytics                        | Period controls row, `Tabs` for sections, `Metric` grid, charts via `chartTheme` with data-table toggles, fewer bordered panels.                                                    |
| Business insights                | Freshness badge ("historical snapshot"), insight list citing metrics.                                                                                                               |
| Automation                       | `TabLinks` or `Tabs` for the five sections; delivery and captured-message tables; provider status with `StatusBadge`.                                                               |
| Support inbox                    | Split list/detail on `xl`, `DataTable` list, thread view.                                                                                                                           |
| Settings, profile, notifications | Form layout on `FieldShell`, `CheckboxField`.                                                                                                                                       |

### 9F — Responsive refinement and verification

- No horizontal page scroll at 360 / 390 / 768 px on every route (extend `overflow.json` to fail on overflow).
- Keyboard pass of every route.
- Run axe through Playwright, if a dev dependency is accepted then.
- Contrast spot-checks.
- Reduced-motion check.
- Remove the `accent` and `paper` aliases.
- Visual consistency review against this document.
- Bundle size check (Analytics chunk is about 405 kB, mostly Recharts).
- Full regression suite.

## 8. Risks and dependencies

- **Tests coupled to markup:** some tests match exact text such as "Showing 1–1 of 1 items" or the "Next" button. Changes to labels or roles must update the tests in the same change. A tab bar becoming `role="tab"` changes the queries tests use (from `link` to `tab`).
- **Shell changes touch every page:** 9B and 9D change the frame of every screen, so each needs the full Playwright suite, not only the specs for the screens touched.
- **Vendor navigation moving out of the customer shell:** most e2e helpers navigate by URL and headings, but `e2e/inventory.spec.js` locates `navigation` named "Vendor portal". The 9D sidebar should keep that accessible name, or the spec must change with it.
- **Legacy tokens:** `accent`, `accent-strong` and `paper` remain until every screen migrates. Removing them earlier would visibly break unmigrated screens.
- **Recharts:** carries the bundle weight. Chart theming must keep working via CSS variables, which Recharts passes through as SVG attributes.
- **Fonts:** Inter is wider than the previous Segoe UI stack. Fixed-width layouts need re-checking; this is what widened the header in 9A.
- **No backend dependency:** no subphase needs API changes. Any genuine backend defect found is to be documented separately.

## 9. Screenshot review directory

`design-review/screenshots/` (git-ignored, local only):

| Folder      | Contents                                                                                                                             |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `before/`   | The application at `53f89c6`: 35 screens at 1440 px, 14 also at 390 px, plus `overflow.json`.                                        |
| `after-9a/` | The same screens with the 9A tokens, fonts and primitives applied (no screen redesign).                                              |
| `preview/`  | The `/dev/design` preview: full page desktop and mobile, the table action menu, dialog, confirmation, drawer, toasts and focus ring. |

**Regenerate:**

- `SCREENS_LABEL=<name> npm run design:screens` for the application screens;
- `SCREENS_LABEL=preview npm run design:screens` for the preview.

Both run on the isolated e2e stack (in-memory MongoDB, mock AI, capture-only notifications) with synthetic data.

## 10. Phase 9B status (customer storefront)

Done:

- **Shell:** customer routes under `CustomerShell`; `/vendor/*` moved to an interim `VendorFrame`, so the customer header no longer sits above the vendor tabs. All routes are unchanged.
- **Screens:** homepage, catalogue (sidebar filters on desktop, filter drawer on phones, live result count), equipment details, packages, package details (new: dates, a whole-package quote and an explanation when one item blocks the package), rental cart, and the submission result banner.
- **Consolidated:** one `EquipmentTile` for every storefront listing, plus `ProductImage`, `PackageTile` and `QuoteSummary`/`AvailabilityLine`. The assistant's `EquipmentCard` (inside `StructuredAnswer`) stays for 9C.
- **Overflow:** none at 320 / 390 / 768 / 1024 / 1440 px on the redesigned routes. `design-review/screenshots/after-9b/overflow-9b.json` records this, and `e2e/storefront.spec.js` asserts it.

Still open:

- The availability calendar legend, account area, assistant, auth screens and reservation details (apart from its submission banner) keep their 9A look until 9C.
- The vendor portal keeps its tab strip until 9D. The Categories table overflow at phone width is still a 9D item.

## 11. Phase 9C status (customer account and AI)

Done:

- **Account:**
  - customer sign-in and registration (password visibility, cart-aware wording, preserved redirect state);
  - account layout;
  - profile (`CustomerProfilePage`; vendor `/vendor/account` keeps `ProfilePage`, sharing `useProfileForm`).
- **Rentals:** reservation history, reservation detail, rental progress (`RentalTimeline`), extension (`CustomerExtension`) and money (`CustomerFinance`).
- **Notifications, waitlist, support:**
  - notifications (shared with vendors; the vendor page keeps its 9A frame and gets only the list restyle);
  - waitlist ("join, notified, reserve" explained);
  - support list and detail (the AI summary is shown only when the customer sent one).
- **AI:** assistant workspace and structured AI content.
- **Removed:** `RentalProgress.jsx`; `HandoverForms.ExtensionForm` remains vendor-only.
- **Overflow:** none on any customer route at 320, 390, 768, 1024 or 1440 px. `e2e/customerAccount.spec.js` asserts this, and `design-review/screenshots/after-9c/overflow-9c.json` records it, naming any offending elements.

Known limitations:

- Reservation data carries no equipment images, so the history and detail pages are text-first rather than using placeholders.
- The history list filters one status at a time (API capability), so it does not group "active" and "past".
- Inside the conversation, AI answers are complete responses from the server (no streaming).

Remaining frontend work:

- **9D:** vendor shell and operations screens (vendor sign-in, Categories table overflow).
- **9E:** advanced vendor screens.
- **9F:** removing the legacy `accent` and `paper` tokens.

## 12. Phase 9D status (vendor operations)

Done:

- **Shell and sign-in:** vendor sign-in and `VendorShell` (replaces `VendorFrame` and the 13-tab `VendorLayout`).
- **Operations:** dashboard, reservations list (`DataTable`), calendar, and the reservation detail architecture (reject and cancel dialogs, next step, attention).
- **Workflows:**
  - preparation progress, checkout, return and extension forms restyled;
  - evidence grouped by stage;
  - finance panel grouping and ledger kinds;
  - completion checklist;
  - equipment list on `DataTable`, with Edit and Add unit actions;
  - Categories on `DataTable` (overflow fixed at its root cause);
  - stock summary on `Metric`;
  - token cleanup across inventory, unit and package screens.
- **Consolidated:** both duplicate `Stat` components are now `Metric`.
- **Removed:** `AuthCard` and the customer-era `AccountMenu`.
- **Fixed:**
  - Light surfaces nested in dark ones showed a 1.3:1 lime focus ring, which also affected the 9B customer drawer and account menu.
  - The vendor reservation page unmounted its dialogs while reloading after a failed action.

Remaining:

- **9E** (advanced vendor screens):
  - the Analytics page has a visually hidden data table that widens the page at phone width (`TABLE.sr-only`, about 377 px at 320 px), to fix with the Analytics redesign;
  - AI inspection assist, maintenance and equipment health, automation, support, notifications, settings and profile are inside the new shell but keep their 9A content.
- **Not reworked in 9D:** the equipment form, equipment detail, unit pages and package management kept their structure. They are on the shared header and tokens with zero overflow; deeper restructuring was left out.
- **9F:** remove the `accent` and `paper` aliases and do a whole-app consistency pass.

## 13. Phase 9E status (advanced vendor interfaces)

Done (patterns in DESIGN-SYSTEM.md §12):

- **AI inspection assist:**
  - the context line, condition on record, and before/after evidence comparison;
  - a "will be analysed" summary, the explicit request, provider-disabled and usage-limit
    states;
  - findings worded as potential issues needing physical verification, plus evidence
    references;
  - review shown as drafts, history and outdated badges.
- **Maintenance:**
  - the records table with all backend status filters and a record drawer (notes, start,
    complete with verification);
  - the fault-report dialog;
  - equipment health with an indicators drawer, with AI interpretation kept separate.
- **Analytics:**
  - period selection with Karachi dates, comparison and invalid-range states;
  - six section tabs and financial definitions kept separate;
  - utilization shown without zero-filling;
  - the Intelligence area (insights with period and historical labels, and focused
    questions).
- **Automation:**
  - honest provider and delivery states, and a job-detail drawer;
  - the acknowledged uncertain retry;
  - captured messages labelled as not sent;
  - sectioned reminders, plus waitlist and missed-pickup tables.
- **Support:** the list table, and a detail page with an aside (facts, status actions,
  history).
- **Other pages:** notifications (vendor description); settings (rental policy, history,
  "configured elsewhere", and AI providers and usage moved here from Support); profile.
- **Fixed:**
  - **Analytics overflow:** the `sr-only` class sat on a `<table>`, which ignores
    `width: 1px`. It now sits on a wrapper `div`, so the table stays available to screen
    readers.
  - **Analytics dates:** two quick date edits overwrote each other.
  - **Reminder settings:** the confirmation disappeared because the form remounted.
  - **AI inspection panel:** the draft button forced a 380 px column at 320 px.
  - **Utilization:** null category utilization was charted as 0%.
- **Test flake fixed:** a pre-existing frontend test asserted the register heading before its
  lazily loaded page rendered.

Remaining for 9F:

- **Structural review:** the equipment form, equipment detail, unit pages and package
  management.
- **Cleanup:** remove the `accent` and `paper` aliases, and consolidate `PageHeader` and
  `AccountHeader` naming.
- **Whole-app pass:** consistency across the app, and measured performance and accessibility
  audits (no browser performance measurements were taken in 9E).
- **Delivery states:** failed and uncertain delivery jobs can't be produced on the isolated
  e2e stack. They are verified with mocked API responses in unit tests, and the screenshots of
  them use intercepted responses (named `*-simulated`).

## 14. Phase 9F status (final refinement and quality audit)

Every outstanding Phase 9 finding:

| Finding (raised in)                                                                           | Resolution                                                                                                                                                                                                                             | Verified by                                                                                                                                           | Status                                                                       |
| --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Equipment form, detail, unit pages and package management kept their pre-9 structure (9D, 9E) | Restructured: sectioned equipment and unit forms, detail pages with pricing / deposit / stock aside and custody column, a unit page separating status, custody and history, a package table with an editor dialog and contents summary | `tests/finalFrontend.test.jsx`, `inventory.test.jsx`, `vendorReservations.test.jsx`, `e2e/inventory.spec.js`, `e2e/reservations.spec.js`, screenshots | Resolved                                                                     |
| `paper` / `accent` / `accent-strong` aliases (9A)                                             | Last two uses (access-denied, route-error pages) migrated; aliases deleted from the tokens                                                                                                                                             | Hygiene unit test; build                                                                                                                              | Resolved                                                                     |
| Duplicate button definitions: `buttonStyles` map beside `buttonClass` / `Button` (9A)         | 13 files migrated to `buttonClass`; the map is removed (its underlined `ghost` variant is gone)                                                                                                                                        | Hygiene unit test                                                                                                                                     | Resolved                                                                     |
| Hard-coded hover lime in two places                                                           | `lime-hover` token                                                                                                                                                                                                                     | Hygiene unit test (no arbitrary hex classes)                                                                                                          | Resolved                                                                     |
| `PageHeader` vs `AccountHeader`                                                               | Kept deliberately: `AccountHeader` is the editorial customer-account header, `PageHeader` the operational one; both documented                                                                                                         | Review                                                                                                                                                | Accepted, by design                                                          |
| `ConfirmDialog` vs `ConfirmButton`                                                            | Kept deliberately: dialog for irreversible actions, inline two-step button for low-risk ones                                                                                                                                           | Review                                                                                                                                                | Accepted, by design                                                          |
| Full-page screenshot "sidebar stops at window height" (9D)                                    | Not a layout defect: the sidebar is `sticky` at viewport height; full-page captures stitch a tall page. A browser test scrolls to the bottom and checks the sidebar is in view and its last link is reachable                          | `e2e/quality.spec.js` test 4                                                                                                                          | Explained                                                                    |
| Analytics hidden-table overflow (9D)                                                          | Fixed in 9E; covered at six widths                                                                                                                                                                                                     | Responsive matrix                                                                                                                                     | Resolved                                                                     |
| Shared AI rate limit made parallel e2e specs interfere (9E)                                   | Second seeded vendor account for the 9E spec (allowances are per vendor); its insight and question requests are restored                                                                                                               | Full Playwright suite                                                                                                                                 | Resolved                                                                     |
| Automation e2e needed a 60 s timeout (9E)                                                     | Reload loop replaced by polling the notifications API (observable state), then one page check; default timeout restored                                                                                                                | Full Playwright suite                                                                                                                                 | Resolved                                                                     |
| Failed / uncertain delivery cannot be produced on the e2e stack (9E)                          | Unchanged: frontend tests with mocked responses and screenshots of intercepted responses (marked _simulated_)                                                                                                                          | —                                                                                                                                                     | **Phase 10**                                                                 |
| No measured browser performance (9E)                                                          | Lab measurements of the production build, baseline and final ([FRONTEND-PERFORMANCE.md](FRONTEND-PERFORMANCE.md))                                                                                                                      | `npm run perf:measure`                                                                                                                                | Resolved (lab only)                                                          |
| No accessibility audit (9A–9E)                                                                | axe-core audit + keyboard journeys + responsive matrix; 10 defect classes fixed ([FRONTEND-ACCESSIBILITY.md](FRONTEND-ACCESSIBILITY.md))                                                                                               | `e2e/quality.spec.js`                                                                                                                                 | Resolved for the automated and keyboard scope; screen-reader testing remains |

New defects found and fixed in 9F:

- Form controls had no keyboard focus outline.
- The vendor account button had no accessible name on phones.
- Five label-in-name mismatches.
- Focusable charts inside an `aria-hidden` figure.
- Low-contrast past calendar days.
- "Label(optional)" with no space.
- One document title for every route.
- The sidebar lost `aria-current` on unit pages.
- Layout shift on three customer and two vendor pages (CLS up to 0.72 under throttling).

Route and responsive verification:

- **Route coverage:** 49 routes (public, customer, vendor, 404, 403) × 6 widths (320–1920 px),
  plus the dialog-height check, in `e2e/quality.spec.js` test 2.
- **Result:** zero page-level overflow and no clipped page headings.
- **Remaining frontend limitations:** see [FRONTEND-ACCEPTANCE.md](FRONTEND-ACCEPTANCE.md).
