# RentFlow design system (Phase 9A)

Industrial minimalism with contemporary editorial styling: professional, precise, restrained.
One brand foundation, two experiences — an editorial, product-led **customer portal** and a
compact, action-oriented **vendor portal**.

- Tokens: [`frontend/src/styles/index.css`](../frontend/src/styles/index.css)
- Components: `frontend/src/components/{ui,form,feedback}/`
- Chart theme: [`frontend/src/lib/chartTheme.js`](../frontend/src/lib/chartTheme.js)
- Live preview (development only): `npm run dev`, then <http://localhost:5173/dev/design>
- Audit and redesign plan: [FRONTEND-AUDIT.md](FRONTEND-AUDIT.md)

## 1. Principles

1. **Information first.** Layout follows the task; decoration has to earn its place.
2. **Flat, with rules.** Group with whitespace and 1px separators. Cards only when a group is
   an independent, interactive object (a product tile, a draggable item) — never a box around
   a whole page or every section.
3. **One accent.** Electric lime marks the single most important brand moment in a view
   (primary customer CTA, active vendor nav item, unread count). Never text on light surfaces.
4. **Semantic colour means state.** Green/amber/red/blue only for operational meaning, always
   paired with text.
5. **Two densities.** Customer screens breathe (editorial type, photography, 48px CTAs);
   vendor screens are compact (24px titles, 40px rows, tables over cards).
6. **Accessible by construction.** Primitives own labels, focus, keyboard and ARIA so screens
   cannot forget them.
7. **No new behaviour for looks.** Visual work never changes API contracts or business rules.

## 2. Colour tokens

> **Vendor portal:** the Electric Lime palette below is **superseded for the vendor portal** by
> the Forest Editorial palette in §19. It remains the storefront palette, and the token defaults.
> Where later sections say _lime_, _carbon_ or _lime-soft_ for a vendor screen, read the brand
> roles of §19 (`brand`, `brand-mark`, `brand-soft`, Dark Pine).

Utilities are generated from the tokens (`bg-canvas`, `text-muted`, `border-line-strong` …).
Never use raw hex values or Tailwind's default palette in components.

### Brand and neutrals

| Token      | Hex       | Role                                      | On white | On canvas |
| ---------- | --------- | ----------------------------------------- | -------: | --------: |
| `carbon`   | `#141414` | Primary text, primary button, vendor rail |   18.4:1 |    17.2:1 |
| `graphite` | `#262626` | Raised dark surface, hover on carbon      |   15.1:1 |    14.1:1 |
| `canvas`   | `#F7F7F5` | Page background                           |        — |         — |
| `surface`  | `#FFFFFF` | Panels, inputs, tables, dialogs           |        — |         — |
| `lime`     | `#C8F34B` | Brand accent — **dark text only**         |    1.3:1 |     1.2:1 |
| `slate`    | `#737373` | Icons, large text, text **on white only** |    4.7:1 |   4.4:1 ✗ |
| `mist`     | `#E5E5E2` | Separators (decorative)                   |    1.3:1 |         — |

### Roles (what components use)

| Token                            | Value                 | Use                                          | Contrast                         |
| -------------------------------- | --------------------- | -------------------------------------------- | -------------------------------- |
| `ink`                            | carbon                | Primary text                                 | 17.2:1 on canvas                 |
| `ink-soft`                       | `#3D3D3B`             | Secondary text                               | 10.2:1 on canvas                 |
| `muted`                          | `#636360`             | Hints, captions, metadata                    | 5.6:1 on canvas, 5.2:1 on sunken |
| `line`                           | mist                  | Separators, table row rules                  | decorative                       |
| `line-strong`                    | `#8A8A87`             | Form-control borders (UI component boundary) | 3.5:1 on white                   |
| `sunken`                         | `#EFEFEC`             | Table headers, wells, neutral badges         | —                                |
| `hover` / `selected`             | `#F0F0ED` / `#E9E9E5` | Row and control hover / selection            | —                                |
| `inverse`, `inverse-raised`      | carbon / graphite     | Vendor sidebar, toasts, tooltips             | —                                |
| `on-inverse`, `on-inverse-muted` | `#F7F7F5` / `#A3A3A3` | Text on dark                                 | 17:1 / 7.3:1 (6.0:1 on graphite) |
| `focus`                          | carbon                | 2px focus outline, 2px offset                | 17:1                             |

`slate` fails AA on canvas for small text, so body-size muted text uses `muted` instead.
The pre-9A aliases `paper`, `accent` and `accent-strong` were **removed in Phase 9F**; use
`canvas`, `warning` and `warning-ink`. `lime-hover` (`#BDE63A`) is the hover colour of lime
buttons only. A unit test (`tests/finalFrontend.test.jsx`) fails if an alias class, an
arbitrary hex class or the old `buttonStyles` map reappears.

### Semantic status

| State   | Fill (icons, borders, chart) | Text on tint (`-ink`) | Tint (`-soft`) | Text-on-tint contrast |
| ------- | ---------------------------- | --------------------- | -------------- | --------------------- |
| success | `#15803D` (5.0:1 on white)   | `#166534`             | `#ECF5EF`      | 6.4:1                 |
| warning | `#B45309` (5.0:1)            | `#92400E`             | `#FBF1E6`      | 6.4:1                 |
| danger  | `#DC2626` (4.8:1)            | `#B91C1C`             | `#FCEFEE`      | 5.8:1                 |
| info    | `#2563EB` (5.2:1)            | `#1D4ED8`             | `#EDF2FD`      | 6.0:1                 |

On dark surfaces: `lime` for success, `danger-on-inverse` `#F87171` (6.7:1), `info-on-inverse`
`#93C5FD` (10.2:1).

### Lime rules

- Allowed: `bg-lime text-carbon` (14.4:1); lime marks on carbon/graphite (14.4 / 11.8:1); the
  focus ring on dark surfaces; text selection; one chart highlight with a carbon outline.
- Not allowed: lime text or lime-only borders on white/canvas; lime as a status colour; more
  than one lime CTA in a view.

### Chart colours

`chart-1` carbon, `chart-2` info blue, `chart-3` amber, `chart-4` slate (all ≥ 3:1 on white),
`chart-grid` mist, `chart-highlight` lime **with a carbon outline**. Use the helpers in
`chartTheme.js` (`axisProps`, `gridProps`, `tooltipProps`, `legendProps`, `barProps`): horizontal
guides only, square bars, carbon tooltip, legend in series order. Every chart offers a data
table toggle and an `aria-label` summary.

## 3. Typography

Fonts are self-hosted variable fonts bundled by Vite — no runtime font CDN:
`@fontsource-variable/inter` and `@fontsource-variable/space-grotesk` (both **SIL OFL 1.1**),
imported in `main.jsx`. Unicode-range subsets mean only the Latin files load for English text.
Urdu (assistant) falls back to the system font, which has the right script coverage.

- **Space Grotesk** — brand headings only: wordmark, customer display/headlines.
- **Inter** — everything else, with `cv05`/`cv08` (tailed `l`, serifed `I`) so asset codes such
  as `IL-1l` are unambiguous.

| Utility         | Font / weight     | Size / line height          | Use                            |
| --------------- | ----------------- | --------------------------- | ------------------------------ |
| `type-display`  | Space Grotesk 600 | 40→68px fluid / 1.02, −3.5% | Customer hero only             |
| `type-headline` | Space Grotesk 600 | 30→44px fluid / 1.08        | Customer page titles           |
| `type-title`    | Inter 600         | 24 / 32                     | Vendor page titles (no larger) |
| `type-section`  | Inter 600         | 18 / 26                     | Section headings               |
| `text-base`     | Inter 400         | 16 / 24                     | Customer body copy             |
| `text-sm`       | Inter 400         | 14 / 20                     | Vendor body, forms, secondary  |
| `type-label`    | Inter 500         | 13 / 20                     | Form labels                    |
| `text-table`    | Inter 400         | 13 / 20                     | Table cells                    |
| `type-caption`  | Inter 400         | 12 / 16                     | Hints, metadata                |
| `type-overline` | Inter 600 caps    | 12 / 16, +8% tracking       | Eyebrows, nav group labels     |
| `type-metric`   | Inter 600 tabular | 28 / 34                     | Operational figures            |

Rules: figures, money, dates in tables and references use `tabular-nums`; references and asset
codes use `font-mono`. Reading width is capped at `max-w-reading` (42rem). Vendor screens never
use display or headline sizes.

## 4. Spacing, layout and elevation

- **Scale:** Tailwind's 4px grid. Common steps: 4, 8, 12, 16, 24, 32, 48, 64.
- **Gutters:** `px-4` (16px) below 640px, `px-6` (24px) from `sm`. Tokens `gutter-sm`/`gutter`.
- **Widths:** `max-w-reading` 42rem (prose, forms), `max-w-content` 72rem (customer pages and
  current shell), `max-w-wide` 90rem (vendor workspace with sidebar).
- **Section spacing:** 40px between page sections (`py-10`), 24px between groups, 16px inside.
- **Forms:** 20px between fields (`gap-y-5`), label→control 6px, control→hint 6px; two columns
  from `md` for short fields only.
- **Tables:** compact rows (`py-2`, ≈40px) for vendor lists, comfortable (`py-3`, ≈48px) for
  customer lists; header separated by a 1px carbon rule.
- **Navigation:** customer top bar 56px (`topbar`); vendor sidebar 240px (`sidebar`), collapsing
  to a drawer below `lg`.
- **Breakpoints:** Tailwind defaults — `sm` 640, `md` 768, `lg` 1024, `xl` 1280. Design at 390px
  first; no screen may scroll horizontally at 360px (tables scroll inside their own region).
- **Radii:** `xs` 2px (badges), `sm` 3px, `md` 4px (buttons, inputs, menus), `lg` 6px (dialogs),
  `xl` 8px (media). No pill-shaped containers; `rounded-full` only for genuinely circular
  things.
- **Elevation:** none by default. `shadow-overlay` only for things above the page (dialogs,
  menus, toasts, popovers); `shadow-raised` sparingly for draggable items. No glass, no
  gradients behind content.

## 5. Components

One component per job. Before adding UI, use or extend these.

| Need                  | Component                                                                               | Notes                                                                                                      |
| --------------------- | --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Button                | `ui/Button`                                                                             | `variant` primary, accent, secondary, danger, ghost, link · `size` sm/md/lg · `loading`, `icon`, `iconEnd` |
| Button look on a link | `buttonClass(variant, size)`                                                            | The one definition of every button look; `Button` uses it too (`buttonStyles` removed in 9F)               |
| Icon-only button      | `ui/IconButton`                                                                         | `label` required (accessible name + title)                                                                 |
| Text / number / email | `form/TextField`                                                                        | All fields share `FieldShell` (label, hint, error, `aria-*`)                                               |
| Select / textarea     | `form/SelectField`, `form/TextAreaField`                                                |                                                                                                            |
| Date and time         | `form/DateTimeField`                                                                    | Native picker; default hint "Pakistan time (PKT)"                                                          |
| Search                | `form/SearchField`                                                                      | Icon, hidden label, clear button                                                                           |
| Checkbox / radio      | `form/CheckboxField`, `form/RadioGroup`                                                 | Native controls, fieldset + legend for radios                                                              |
| Form-level message    | `form/FormMessage`                                                                      | `role=alert` for errors, `status` for success                                                              |
| Submit (short forms)  | `form/SubmitButton`                                                                     | Full-width `Button` with loading                                                                           |
| Status                | `ui/StatusBadge`                                                                        | Tones positive/warning/negative/info/neutral/accent (+ aliases success, danger); marker + text             |
| Dialog / drawer       | `ui/Dialog`                                                                             | Native `<dialog>`; `placement="right"` = drawer                                                            |
| Confirmation          | `ui/ConfirmDialog` · `ui/ConfirmButton`                                                 | Dialog for irreversible actions; inline button for low-risk ones                                           |
| Menu                  | `ui/DropdownMenu`                                                                       | Menu-button pattern; items are actions or links                                                            |
| Tabs                  | `ui/Tabs` + `TabPanel` · `ui/TabLinks`                                                  | `Tabs` for in-page views; `TabLinks` for URL sections (`aria-current`)                                     |
| Table                 | `ui/DataTable`                                                                          | Caption required, numeric columns, `hideBelow`, scroll region                                              |
| Pagination            | `ui/Pagination`                                                                         |                                                                                                            |
| Page / section header | `ui/PageHeader` · `ui/SectionHeader`                                                    | `PageHeader size="headline"` for customer pages                                                            |
| Figures               | `ui/Metric`                                                                             | Inside a `<dl>`; optional icon, link and tone (tile, §18)                                                  |
| Loading               | `feedback/LoadingState`, `Skeleton`                                                     | `inline` for sections                                                                                      |
| Empty                 | `ui/EmptyState`                                                                         | Title, reason, at most one action                                                                          |
| Errors                | `ui/LoadError` (retry), `feedback/ErrorState` (page), `ui/ActionError` (blocked action) |                                                                                                            |
| Toast                 | `ui/ToastProvider` + `useToast()`                                                       | Mounted at the root; never the only copy of information                                                    |
| Tooltip               | `ui/Tooltip`                                                                            | Hover **and** focus; supplementary text only                                                               |

### Reuse requirements

- Do not hand-assemble buttons, inputs, badges, tabs or tables in screens; extend the primitive
  (new variant or prop) instead of adding a local copy.
- Do not add a second component for the same job (e.g. another `Status`, `Stat` or tab bar).
- Status → tone maps live next to their labels (`lib/format.js`, feature `*.api.js`), not inside
  screens.
- Keep component contracts stable; when a prop must change, update every call site in the same
  change.
- New shared behaviour needs a test in `frontend/tests/designSystem.test.jsx`.

### Icons

**Lucide** (`lucide-react`, ISC) is the only icon family. 16px in buttons and tables, 20px in
navigation, stroke 1.75. Icons are `aria-hidden` unless they are the only content (then use
`IconButton` with a label). No emoji or text glyphs (`←`, `→`, `✓`) as interface icons; no
decorative icon beside every heading.

## 6. Accessibility requirements

- **Keyboard:** everything reachable and operable; visible order matches DOM order; menus and
  tabs follow WAI-ARIA keyboard patterns; Escape closes overlays.
- **Focus:** 2px carbon outline with 2px offset (`:focus-visible`), lime on dark surfaces; never
  removed without a replacement.
- **Semantics:** one `h1` per page, ordered headings, landmarks (`header`, `nav` with labels,
  `main`), lists for lists, tables for tabular data.
- **Forms:** every control has a visible label; hints and errors linked by `aria-describedby`;
  `aria-invalid` on errors; errors stated in text.
- **Dialogs:** labelled by their title; focus moves in and returns to the trigger; the page
  behind is inert (native modal).
- **Screen readers:** icon-only controls have names; live regions for loading, form results
  and toasts; decorative images `alt=""`, product photos descriptive alt.
- **Contrast:** AA — 4.5:1 text, 3:1 large text and UI boundaries (see tables above).
- **Motion:** honour `prefers-reduced-motion` (global rule in `index.css`).
- **Targets:** 40px minimum for standalone controls, 32px for dense table actions (above the
  WCAG 2.2 AA 24px minimum); 48px for primary customer CTAs on phones.
- **Data:** every chart has a text summary and a data table; status is never colour alone.

## 7. Motion

CSS only — no animation library.

| Token                                          | Value                        | Use                        |
| ---------------------------------------------- | ---------------------------- | -------------------------- |
| `--duration-fast`                              | 120ms                        | Hover, colour, small state |
| `--duration-base`                              | 200ms                        | Overlays, panels, toasts   |
| `ease-standard`                                | `cubic-bezier(0.2, 0, 0, 1)` | Entrances                  |
| `ease-exit`                                    | `cubic-bezier(0.4, 0, 1, 1)` | Exits                      |
| `animate-overlay-in` / `panel-in` / `toast-in` | fade + 4–16px move           | Dialog, drawer, toast      |

Allowed: feedback, state transitions, overlay entrances, disclosure, progress. Not allowed:
parallax, scroll-triggered reveals, animated backgrounds, staggered page entrances.

## 8. Customer portal direction (9B–9C) — superseded by §20

- Editorial top bar: wordmark (Space Grotesk), Equipment, Packages, Ask RentFlow, then
  notifications, rental cart (count) and account menu; on phones a menu drawer.
- Large, honest product photography (4:3, `rounded-xl` at most), generous whitespace,
  `type-display`/`type-headline` for page titles, `text-base` copy.
- One lime CTA per view (e.g. "Add to rental"); prices with tabular numerals; deposit always
  shown separately from rental charges.
- Product tiles are the one place cards are appropriate.

### Implemented in Phase 9B (storefront)

| Piece                  | Where                                                                | Notes                                                                                                                                                                                                                                                                                                                                                                   |
| ---------------------- | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Customer shell         | `components/layout/customer/CustomerShell.jsx`, `CustomerFooter.jsx` | Carbon header (`data-surface="inverse"`, lime focus ring), active link = lime underline; cart link with the real count (`Rental cart, N items`); notification bell (`tone="inverse"`); account `DropdownMenu`; phone drawer (`Dialog placement="right"`, content rendered only while open); skip link; footer lists only destinations the header does not already name. |
| Wordmark               | `components/brand/Wordmark.jsx`                                      | Lowercase `rentflow.` in Space Grotesk; the full stop is lime only on dark surfaces.                                                                                                                                                                                                                                                                                    |
| Storefront width       | `max-w-storefront` (80rem)                                           | Gutters `px-4 sm:px-6 lg:px-8`. Pages opt into full-bleed bands with route `handle: { fullBleed: true }` (homepage only).                                                                                                                                                                                                                                               |
| Product media          | `features/catalog/ProductImage.jsx`                                  | Fixed ratio (stable layout), `width`/`height`, lazy unless `priority`, `sizes`, labelled "No photo" fallback on missing **or failed** images.                                                                                                                                                                                                                           |
| Equipment tile         | `features/catalog/EquipmentTile.jsx`                                 | The one storefront product listing (catalogue, homepage). Name link stretched over the tile; operational stock only.                                                                                                                                                                                                                                                    |
| Package tile           | `features/rental/PackageTile.jsx`                                    | Real component photos, included items, summed daily rate and deposits from the API.                                                                                                                                                                                                                                                                                     |
| Quote pieces           | `features/rental/QuoteSummary.jsx`                                   | `QuoteSummary` (rental charges / refundable deposit / total payable) and `AvailabilityLine` (icon + text, never colour alone).                                                                                                                                                                                                                                          |
| Vendor frame (interim) | `components/layout/VendorFrame.jsx`                                  | Separates `/vendor/*` from the storefront header until the 9D shell.                                                                                                                                                                                                                                                                                                    |

Rules confirmed in 9B: one lime action per view (hero CTA, "Create account", cart count);
operational stock (`StockIndicator`) is never presented as date availability — only an
authoritative quote says "Available … for these dates"; pending reservations are described as
requests, never as confirmed.

## 9. Vendor portal direction (9D–9E)

> **Superseded in part by §14–§17 (R-series redesign).** The vendor portal now uses one level of
> `Card`s, `KpiCard` rows and decorative `IconTile`s; where this section or §11–§13 disagree with
> §14–§17 on visual treatment, §14–§17 win. Workflow, wording and accessibility rules here still apply.

- Dark monochrome sidebar (`bg-inverse`, `data-surface="inverse"`) with grouped navigation,
  lime active marker; light canvas workspace; a top bar with breadcrumb/page context,
  notifications and account.
- `type-title` page headings with actions on the right; compact `DataTable`s; `Metric` rows
  instead of stat cards; `StatusBadge` for every status; `ConfirmDialog` for irreversible
  operations; drawers for quick detail where it saves navigation.
- Minimal ornament: no hero text, no illustrations, no decorative icons.

## 10. Customer account and AI (Phase 9C)

### Account layout

`features/account/AccountLayout.jsx` sits inside `CustomerShell`. It has no second header and no dark admin sidebar.

| Screen      | Account navigation                                                                                                                            |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `lg` and up | A light vertical list (My rentals, Notifications, Waitlist, Support, Profile) with a carbon left rule on the current page, beside the content |
| Below `lg`  | Underline tabs that scroll inside the nav, never the page                                                                                     |

- **Page titles:** `features/account/AccountHeader.jsx`, Space Grotesk, quieter than the storefront headline.
- **Sign-in and registration:** `features/auth/CustomerAuthLayout.jsx` (form plus a carbon fact panel from `lg`) and `form/PasswordField.jsx`.
  - The password toggle is named **Show/Hide** with `aria-pressed` and `aria-controls`, so it never competes with the "Password" label.

### Reservation wording and progress

- **Wording:** `features/rental/reservationStatus.js` is the single source for each status's headline ("Your return is overdue."), detail and history-list next step. Every sentence describes the backend status as it is.
- **Progress:** `features/rental/RentalTimeline.jsx` builds the timeline from `statusHistory`, `lifecycle.checkedOutAt` and `completion` only. It shows recorded times and labels scheduled ones ("Return due …").
  - Rejected, cancelled and expired end the timeline with that outcome.
  - Overdue and partially returned are distinct current states, with a danger marker for overdue.
  - The last step is "Rental completed", never "settled", because a completed rental can still owe money.
- **Reservation detail page, in order:** situation headline and status, deadlines, permitted actions (only those the API allows: `canCancel`, `canExtend`), equipment with/returned, extension, agreed price, money, progress.
- Cancelling uses `ConfirmDialog`. The extension keeps its two explicit steps: an authoritative quote, then "Confirm extension".

### Money

`features/rental/CustomerFinance.jsx` keeps four groups apart, all straight from `/customer/reservations/:ref/charges`:

- **Rental charges:** rental, extensions, final late fees, damage, missing accessories, adjustments.
- **Security deposit (refundable):** required, paid, used, returned, held.
- **Payments and balance:** paid, paid from deposit, refunded, balance to pay or refund due.
- **The ledger history** (collapsed).

Estimated late fees appear only as a labelled estimate and are never added to totals. There are no payment controls.

### AI workspace

- **Layout:** `features/assistant/AssistantPage.jsx`.
  - On desktop, a conversation-history sidebar.
  - On phones, a "Conversations" drawer (`Dialog`, content rendered only while open).
  - The composer is anchored at the bottom: Enter sends, Shift+Enter adds a new line, IME composition is respected.
- **Identity:** a small `r.` mark (carbon, lime dot). Customer messages are neutral `sunken` bubbles; assistant answers are unboxed editorial text. Every message uses `dir="auto"` for Urdu and mixed text, and long strings wrap.
- **Empty state:** five starting points that only prefill the composer.
- **Provider disabled:** the composer and conversation controls are removed, not just disabled-looking.
- **Announcements:** one polite live line ("The RentFlow assistant replied."), never the whole conversation.
- **Scrolling:** the page only scrolls to a new answer when the reader is already at the bottom.
- **Structured content** (`StructuredAnswer.jsx`):
  - recommendation and alternative cards use `ProductImage` and the verified catalogue price;
  - availability is a server-verified badge or "Availability not checked";
  - bundle totals use the shared `QuoteSummary`;
  - comparison tables scroll inside a labelled, focusable region;
  - long badges use `StatusBadge wrap` so nothing widens the page.

## 11. Vendor workspace (Phase 9D)

### Shell

`components/layout/vendor/VendorShell.jsx` contains no customer header or footer. The sidebar and
top bar below are the 9D baseline; their current form (72px icon rail that opens to 240px, 60px
header) is in §14 “Shell”. The 9D “no revenue” dashboard and the reservation-detail order are
replaced by the §14 Overview and the §15 record workspace.

| Area                  | What it holds                                                                                                                                                                                                   |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sidebar (`lg` and up) | 240 px, carbon, `data-surface="inverse"` with a lime focus ring. Grouped navigation built from existing routes only. The current item gets `bg-inverse-raised` and a 2 px lime rule, plus `aria-current="page"` |
| Top bar               | 56 px, white: page context ("Inventory / Equipment"), notification bell (real unread count) and account menu (Profile, Notifications, Customer storefront, Sign out)                                            |
| Below `lg`            | A menu button opens the same navigation in a `Dialog` drawer, rendered only while open; focus is trapped and restored on close                                                                                  |

Sidebar groups:

- **Operations:** Overview, Reservations, Calendar.
- **Inventory:** Equipment (also active on `/vendor/units/*`), Categories, Packages, Stock summary.
- **Service:** Maintenance, Support.
- **Insight:** Analytics, Automation.
- **System:** Settings.

`/vendor/login` stands alone: a carbon frame around a light sign-in panel, visually unlike customer registration. Nested light surfaces (`[data-surface='default']`, dialogs, menus) switch the focus ring back to carbon.

### Patterns

- **Page titles:** `type-title` (24 px). The workspace is `max-w-wide`.
- **Dashboard:** a work queue, not analytics.
  - A six-figure `Metric` row.
  - "Requires attention", listing only non-zero signals, each linking to the filtered view.
  - Today's schedule (pickups and returns), then the other work queues as compact lists.
  - Automation counts.
  - No revenue.
- **Tables:** `DataTable` with a caption, numeric columns, a `minWidth`, and scrolling inside its focusable region. The region is `relative`, so visually hidden (absolutely positioned) cells cannot escape and widen the page; this was the root cause of the old Categories overflow.
- **Reservation detail, in order:**
  1. Reference and status, customer and period, agreed total.
  2. "Needs attention".
  3. Next step: only the server's `allowedActions`. Reject and cancel are dialogs with the required reason, and server errors stay inside them.
  4. Equipment and units, with the progress line ("1 of 2 unit(s) prepared", "1 out · 1 returned") and evidence grouped by checkout, return and inspection.
  5. The current workflow form.
  6. Money.
  7. Pricing, notes and history.

  A failed action keeps the page mounted while it reloads.

- **Money (`FinancePanel`):** the server summary is grouped into Charges, Payments and balance, and Security deposit ("Refundable — never counted as revenue"). Estimated late fees stay outside the totals. The chronological, read-only ledger tags each entry as Charge, Payment, Refund, Credit or Deposit.
- **Completion:** a "Before completing" checklist (units inspected, deposit, unpaid balance) built from data the page already has; the server still enforces the rules. Completing is not the same as being paid.
- **Calendar:** read-only unit × day bars by booking status — held, confirmed, with customer, inspection — plus hatched "unit not in service" rows. Each bar has a legend entry and screen-reader text.
- **Extension conflicts** (vendor and customer) use neutral wording ("cannot be accommodated"), because the quote does not say why the units are busy.

## 12. Advanced vendor interfaces (Phase 9E)

Advanced screens extend the operational portal: same shell, `type-title` page titles,
`DataTable`, `Metric`, `SectionHeader`, `Tabs`, `Dialog` (right drawer for record detail) and
the field components. No new primitives; the only extension is `Metric`'s optional `testId`.

### Facts versus AI interpretation

- **Verified facts** (indicators, analytics figures, ledger amounts) use the ordinary page
  styles: `Metric`, labelled `<dl>` lists, tables.
- **AI output** always sits in `AiBlock` (`features/vendor-ai/aiPresentation.jsx`): an
  info-blue left rule on a faint info tint, an "AI interpretation" overline, the source badge
  and the generation time. Never lime, never purple, never a card around a whole section.
- **Source honesty:** `AiSource` shows "Mock test … — not real AI" for the deterministic mock,
  and "AI … (model)" only for the configured model.
- **Provider state** (`aiStatus.js`): Disabled · Mock / test mode — not real AI · Live provider
  configured — status not verified · Misconfigured. "Configured" never claims the provider
  works; failures appear in the usage error counts. `ProviderNotice` explains a disabled or
  misconfigured provider and the AI button is disabled; the manual workflow stays available.
- **Errors** (`AiError`): the server message, a hint for usage limits (`AI_RATE_LIMITED`,
  `AI_DAILY_LIMIT`, `AI_BUSY`, `AI_DISABLED`), and what is unaffected.
- **Nothing is sent automatically.** Selecting, previewing or filling a starter question sends
  nothing; only the explicit button calls the provider.

### AI inspection

Inside the returned unit's row:

1. A context line (reference · equipment · unit) and the authority statement.
2. Condition already on record.
3. A **before / after comparison**: checkout photos beside return and inspection photos, each
   a selectable tile with a two-line caption. Private vendor evidence URLs only.
4. A live "Will be analysed: …" summary.
5. The notes and external-processing checkboxes, then "Analyse with AI".

Findings use precise wording:

- an overline "Potential issue", then category and area;
- visibility: "Clearly visible", "Possible" or "Uncertain";
- novelty: "New since checkout: unknown", "Not seen in the checkout photo" or "Also visible at
  checkout";
- "Evidence: B1, A1" and "Physical verification required: …".

No numbers or confidence scores. "Comparison inconclusive" appears when the model says a
comparison was not possible. Limitations are always listed, and the analysed evidence is shown
with its B/A references.

**Review:**

- Accept, Edit or Dismiss. The status reads "Not reviewed", "Accepted — draft", "Edited —
  draft" or "Dismissed", with the review time and note. Edited findings keep "Original AI
  text".
- "Use N accepted findings in the inspection form" only pre-fills the existing form. The text
  under it states that no finding passes or fails the inspection, changes the unit, opens
  maintenance, approves a charge or touches the deposit.
- Older analyses are listed under "Analysis history"; an outdated one is badged "Evidence
  changed since this analysis".

### Maintenance and equipment health

- **Records:** a `DataTable` with these columns:
  - unit and equipment;
  - status badge (Open, In progress, Completed);
  - fault;
  - source, with a reservation link;
  - opened;
  - cost (actual, or "est.").

  The status filter uses the backend's `active | open | in_progress | completed | all`, with
  pagination. **Manage / View** opens the record in a right drawer: facts, verification, work
  notes, then only the permitted actions (Add note, Start work when open, Complete…).
  Completion says it does not resolve flagged reservations and never reactivates a retired
  unit.

- **Report a fault** is a dialog from the page header and opens automatically for `?unit=`.
  After opening, flagged reservations are listed, with "nothing was changed automatically".
- **Equipment health:** classification counts are filter buttons (Maintenance already
  required · High-priority review · Review recommended · Normal). Rows show data-sufficiency
  badges and reasons. The **Indicators** drawer shows:
  - recorded indicators, where unknown values read "Unknown", never 0;
  - upcoming reservations and history;
  - a separate **AI interpretation** section: supporting indicators (reason codes), suggested
    review actions (Review now / soon / Routine), risks, limitations, and "Suggestions to
    review, not decisions".

### Analytics hierarchy

From top to bottom:

1. The page header.
2. **Period selection:** Reporting period, From/To date for a custom range, and the
   utilization category. A live line reads "1 Nov 2026 – 30 Nov 2026 · 30 days · compared
   with … · Pakistan business dates (Asia/Karachi)".
3. Tabs: **Overview · Financials · Rental activity · Utilization · Demand and customers ·
   Maintenance**.
4. The **Intelligence** area (AI insights, then Questions), below a 2px rule, so
   interpretation never sits among the figures.

**Period states:**

- A reversed custom range is refused before any request.
- A 422 range error explains the 366-day and 90-days-ahead limits.
- While a new period loads, the old figures are dimmed and announced as the previous period,
  and the AI sections get no period until it lands.

**Sections:**

- **Overview:** Money (net charges assessed, net cash collected, outstanding receivables,
  deposits held) and Activity, each with its previous-period comparison. An empty period shows
  "No activity in this period." instead of zero-filled charts.
- **Financials** (definitions from ANALYTICS.md):
  - Charges assessed: rental, extension, late, damage, missing-accessory, adjustments and
    credits, giving the net — "not cash, and not profit".
  - Payments and refunds, giving net cash collected; plus settled from deposits.
  - Balances at period end: "a snapshot of what is owed, not revenue".
  - Security deposits (not revenue): collected, refunded, applied, held.
  - No profit, margin or earnings anywhere.
- **Rental activity:** period counts with a note that they overlap, a daily line chart, the
  mutually exclusive "current status of reservations created in this period" table, and a
  separate "Right now" snapshot with its timestamp.
- **Utilization:** "How utilization is measured" (methodology and estimate note), and totals
  with the denominator labelled. Actual custody and **scheduled occupancy** are separate
  series. Categories without in-service hours are listed as "Not measurable … not 0%".
- **Demand and customers:** waitlist metrics (notifications are not demand), the waitlist
  demand and most-requested tables, and aggregate customer counts only.
- **Maintenance:** current classification counts (labelled as not tied to the period) and the
  period's maintenance downtime.

### Charts

- Recharts with `lib/chartTheme.js` (axis, grid, tooltip, legend and bar props); animation
  off.
- Bars for daily amounts and comparisons, a line for the reservations trend, horizontal bars
  for categories.
- Carbon first, info blue second, slate for scheduled occupancy. Lime is never a series.
- `ChartFigure` (`features/vendor-ai/analytics/`) gives every chart a figure caption, an
  `aria-hidden` plot, and its **data table**. Collapsed, the table is a plain table inside a
  visually hidden wrapper `div`; expanded, it is a `DataTable`.
- Put `sr-only` on a wrapper, never on a `<table>`: tables ignore `width: 1px` and keep their
  content width. That is what widened the pre-9E Analytics page to 377 px at 320 px.

### AI insights and questions

- **Insights:**
  - Each record states its reporting period and generation time.
  - A record for another period is badged "Describes a different period" and names the period
    it covers. A record whose data has changed is badged "Historical snapshot — data has
    changed since".
  - Each insight separates **Verified figures** (metric label and value) from Interpretation
    and Suggested review, with limitations and allowlisted links.
  - Saved insights are listed, and regeneration is explicit.
- **Questions:**
  - One input ("Ask about this period"), and starter questions that only fill the box.
  - The answer block shows the question, an "Insufficient data for a firm answer" badge when
    relevant, limitations, and "Data used: Financial summary · period …".

### Automation monitoring

- **Integration status:** In-app, Email, WhatsApp and Workflow engine (n8n) are status cells
  (Active · Capture only — nothing is sent · Configured (not verified) · Disabled ·
  Misconfigured) with the backend's detail text. Email and WhatsApp describe the **active
  sender**: while n8n delivers, they read Live via n8n · Live for approved recipients only ·
  Paused · Running with problems · Provider unavailable · n8n not reporting, with the time a
  live provider last accepted a message. "Live" needs a healthy provider report or such an
  accepted message, never configuration alone. The section names who processes jobs and
  states that processing a job does not prove a message arrived. Job counts link to filtered
  lists.
- **Delivery jobs:** the state is read together with the delivery label:
  - a "delivered" capture reads **Recorded — not sent**;
  - a mock reads **Mock — not sent**;
  - an n8n hand-over reads **Handed over — not verified**;
  - a live provider reads **Accepted by provider**;
  - Pending, Processing, Retry scheduled, Failed, Suppressed and Uncertain keep their backend
    meaning.

  Rows show the channel, masked recipient, reservation, attempts ("n of max"), created / last
  attempt / next retry times, and safe error text. Details opens a drawer with attempts, the
  provider reference and manual retries.

- **Uncertain retry:** a dialog explains that the message may already have arrived and that
  resending may duplicate it. It requires the "I understand this may send a duplicate message"
  checkbox before "Send again anyway". Failed jobs retry directly; ineligible jobs have no
  Retry.
- **Captured messages:** a warning band ("no recipient received them"), "Captured — not sent"
  on every message, and plain-text content in a `pre` (never HTML).
- **Reminders:** one fieldset per reminder type with its toggle, a unit-labelled field and the
  documented behaviour (no fees, nothing cancelled), plus timing safeguards. The confirmation
  survives the form's remount on the new settings version.
- **Waitlist and missed pickups:** tables.
  - Waitlist entries read "Notified — no reservation yet", with a note that there is no hold.
  - Missed pickups link to the reservation, show the time since pickup, and state that nothing
    is cancelled or charged.

### Support, notifications, settings, profile

- **Support list:** a `DataTable` with the reference link and description excerpt, customer,
  category, reservation, status, "No reply yet" (open and unanswered), opened and updated
  times, and pagination.
- **Support detail:**
  - Main column: the customer's description, the customer-approved assistant summary (info
    rule, labelled as such), shop responses, and the reply form.
  - Aside: facts, status actions (Mark in progress / Mark resolved / Reopen) and status
    history.
- **Notifications:** the shared page with a vendor description ("Shop alerts …").
- **Settings:**
  - Rental policy (Availability, Late returns; "finalised charges never change") with Policy
    history.
  - "Configured elsewhere" links (reminders, profile) instead of duplicated fields.
  - **AI providers and usage:** provider cells, 24 h and 7-day request, error and token
    counts, a per-feature table, limits, and the backend's no-cost note. No keys, prompts or
    conversations.
- **Profile:** account details and the shared `useProfileForm`, inside the workspace.

## 13. Final refinement (Phase 9F)

### Inventory patterns

- **Form sections:** `FormSection` (exported from `features/inventory/EquipmentForm.jsx`) is a
  `fieldset` with title and guidance on the left from `md`, fields on the right, and a single
  column on phones.
  - The equipment form: Basic information · Category and identification · Description ·
    Specifications · Included accessories · Rental pricing · **Security deposit** (its own
    section: refundable, never revenue) · Equipment images (managed in place when editing;
    after creation for new items).
  - The unit form: Equipment · Identification · Acquisition · Condition · Internal notes.
- **Repeating rows** (specifications, accessories, package items): plain labelled inputs with
  an `IconButton` "Remove …", and an "Add …" secondary button with a plus icon.
- **Equipment detail:**
  - an aside first on phones and on the right from `lg`: primary photo, rental pricing,
    security deposit, stock summary (labelled "operational status today, not availability for
    particular dates"), catalogue address;
  - a main column: Physical units (`DataTable` with a custody column), Specifications,
    Included accessories, Description, Photos.
- **Unit detail:** "Status and custody" keeps three things separate — operational status,
  physical custody (on the shelf / with a customer / awaiting inspection) and date-specific
  availability, which is never shown on the unit. Then identification and condition, and the
  recorded inspection and maintenance history.
- **Packages:** a `DataTable` (package, contents, status, actions), and the editor in a
  `Dialog` with a live "This package will contain" summary. It shows listed daily rates only;
  customers are quoted for their dates.

### Stability and performance rules

- **No layout shift from loading:**
  - The customer `main` has `min-height: calc(100dvh - 4rem)`, so the footer never jumps.
  - Skeletons keep the footprint of what they replace (the Automation status block).
  - Content that follows a loading section (the Analytics AI area) renders only once that
    section has data.
- **Charts load on demand:** the Recharts plots live in `analytics/charts.jsx`, loaded with
  `React.lazy` into a fixed-height placeholder. Pages that draw no chart never download
  Recharts.
- **Page titles:** `lib/documentTitle.js` maps every route to "<Page> · RentFlow (vendor)".
  Titles name the page, never a record, so no references or names end up in browser history.

### Accessibility rules added in 9F

- Form controls show the 2px focus outline on `:focus-visible` (no `focus:outline-none` on
  controls).
- A visible name must be part of the accessible name (2.5.3): "Mark read: <title>", "Add unit
  to <item>", "rentflow vendor portal".
- Text hidden on small screens uses `sr-only`, never `display: none`, when it is the only
  name of a control.
- Charts inside an `aria-hidden` figure use `accessibilityLayer={false}`.
- Optional fields read "<Label> (optional)", with a space.

See [FRONTEND-ACCESSIBILITY.md](FRONTEND-ACCESSIBILITY.md),
[FRONTEND-PERFORMANCE.md](FRONTEND-PERFORMANCE.md) and
[FRONTEND-ACCEPTANCE.md](FRONTEND-ACCEPTANCE.md).

## 14. Vendor portal redesign — foundation and overview (Phase R1)

Approved direction: **Industrial Minimalism + Electric Lime** — _colour palette superseded for the
vendor portal by Forest Editorial (§19); layout, type, radii and motion below still apply_ (reference mockup kept locally in
`mocks/`, git-ignored). Applies to the vendor portal only; the customer storefront is unchanged.

### Scope tokens

`VendorShell` sets `data-portal="vendor"` on its root. That scope (in `styles/index.css`)
switches the subtree to **Geist** (`--font-vendor`, self-hosted via
`@fontsource-variable/geist`) and to the vendor radii — `rounded-xl` 12px cards, `rounded-md`
8px buttons/inputs/menus, `rounded-sm` 5px badges. Every existing vendor page inherits these
without markup changes. New tokens: `--shadow-card`, `--shadow-card-hover`,
`--color-chart-muted`, `animate-fade-in`, and the `scrollbar-subtle` utility (thin dark-rail
scrollbar that keeps native scrolling).

Principle 2 ("flat, with rules") is relaxed for the vendor portal: dashboard groups sit on
one level of **Card** (white, hairline border, 12px radius, near-invisible shadow). Never nest
a card in a card — group rows inside a card with `divide-y divide-line`.

### Components (all in `components/ui/`)

| Component            | Purpose                                                                                                                                                |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `Card`, `CardHeader` | Vendor surface + title row (16px semibold heading, 13px description, actions, optional badge).                                                         |
| `CountBadge`         | Count chip beside a heading, toned by the most severe item; the count is also screen-reader text.                                                      |
| `KpiCard`            | Icon tile, label, 26–30px tabular value, one supporting line, optional visual; whole card is one link named "label: value". Skeleton keeps its height. |
| `IconTile`           | Lucide icon on a soft square (neutral / lime / semantic tones). Decorative.                                                                            |
| `Sparkline`          | Plain-SVG trend line (no chart library on first paint). Renders nothing for an all-zero series — no fake trends.                                       |
| `ProgressRing`       | Utilization ring, lime arc on mist. Decorative; the card prints the percentage.                                                                        |
| `ActionRow`          | One actionable list line: leading mark, title, explanation, trailing figure, chevron. The whole row is the link.                                       |
| `InlineSelect`       | Native `<select>` dressed as a 36px toolbar control with a leading icon (date range, sort).                                                            |
| `EmptyState compact` | In-card empty state variant. Corners round only under `data-portal="vendor"`; the storefront keeps square corners.                                     |
| `ApiStatus panel`    | Sidebar connectivity block (one line; collapses to a dot with a tooltip on the icon rail).                                                             |

Existing primitives (`Button`/`buttonClass`, `StatusBadge`, `Tooltip`, `DropdownMenu`, `Dialog`,
`DataTable`, `Skeleton`, `LoadError`, `SectionHeader`) are reused as they are; they pick up the
vendor radii and font from the scope.

### Shell

- **Sidebar:** always a 72px carbon icon rail. On hover (after a 140ms intent delay, so passing the
  pointer across does not flash it) or keyboard focus, it slides open to 240px **over** the page
  (no layout shift) over 420ms on a decelerating curve, then fades and slides in the wordmark, group labels, item labels and API status text;
  it closes when the pointer leaves. Icons never move. Active item: lime with carbon text and
  icon (14:1). Labels stay in the DOM, so links keep their accessible names when collapsed. All
  Phase 9D destinations and groups are unchanged; below `lg` the drawer is used instead. With
  reduced motion the rail opens and closes at once (durations and the intent/label delays drop).
- **Header:** 60px, white with a hairline bottom border — breadcrumb (`nav[aria-label=Breadcrumb]`,
  current page `aria-current="page"`), notification bell, divider, account menu (initials avatar,
  name, chevron; Profile / Notifications / Customer storefront / Sign out with icons).

### Overview (`/vendor`)

| Area                      | Source                                                                           | Notes                                                                                                                                                                                                      |
| ------------------------- | -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Header                    | —                                                                                | Business date, time-of-day greeting with first name, period selector (7d / 30d default / month / 90d). Lime "Review N requests" only when requests are waiting; otherwise "Open calendar".                 |
| Net revenue KPI           | `GET /vendor/analytics/overview` → `kpis.netChargesAssessed`                     | Comparison vs the previous period of equal length; sparkline from `financial.trend`.                                                                                                                       |
| Active rentals KPI        | `GET /vendor/dashboard` → `counts.returns`, `returnsDueToday`                    | Units out with customers (incl. overdue).                                                                                                                                                                  |
| Awaiting confirmation KPI | `counts.pending`                                                                 | —                                                                                                                                                                                                          |
| Utilization KPI           | `utilization.total`                                                              | Checked-out ÷ in-service hours, with the hours shown.                                                                                                                                                      |
| Revenue performance       | `financial.trend` (net charges per day; per week beyond 31 days)                 | Lazy-loaded Recharts chunk; latest bucket in lime; visually hidden data table.                                                                                                                             |
| Today's operations        | `counts.pickupsToday`, `returnsDueToday`, `overdue`, `inspection`, `maintenance` | Each row links to its queue.                                                                                                                                                                               |
| Requires attention        | All eight dashboard alert counts                                                 | Severity: danger (overdue, automation errors), warning (at risk, missed pickup, failed notification, high-priority maintenance), info (support, balances). Icon + screen-reader label, never colour alone. |
| Today's schedule          | `GET /vendor/reservations?from=today&to=today&status=all&limit=100`              | Filtered with the same rules as `pickupsToday` / `returnsDueToday`, so the list and the counts agree.                                                                                                      |
| Work queues               | `queues.*` previews + automation counts                                          | Kept from Phase 9D below the fold.                                                                                                                                                                         |

Each data source loads and fails on its own: an analytics failure shows "—" and an inline
error in the revenue card while operational figures stay usable.

**Mockup elements not implemented:** a "New reservation" button (no vendor-side reservation
creation workflow exists); "Rental revenue" with "vs last month" (the only revenue figure with a
period comparison is net charges assessed, compared to the previous period of equal length);
"N of M units rented" (utilization is hour-based in the analytics API, not a unit snapshot);
sparklines for rentals and reservations (no historical series in the API); inspection entries
with a time in the schedule (inspections have no scheduled time); a separate 6-month chart
range (analytics presets cover up to 90 days; the header period drives the chart).

## 15. Vendor portal redesign — reservations, details and calendar (Phase R3)

Builds on §14 (same tokens, Card, KpiCard, IconTile, InlineSelect, page header type scale). No new
visual identity; the shell is unchanged.

### New shared components (`components/ui/`)

| Component                 | Purpose                                                                                                                                                                        |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `FilterTabs`              | Underline quick-filter strip for the most-used values of one filter. Toggle buttons with `aria-pressed` in a labelled group (not ARIA tabs). Always pair with a full selector. |
| `InlineDate`              | Native date input dressed as a 36px toolbar control with a visible prefix ("From:"), matching `InlineSelect`.                                                                  |
| `InlineSelect prefix`     | Optional visible lead-in ("Status:", "Sort by:") inside the control; the accessible name is still `label`.                                                                     |
| `DataTable variant=card`  | Edge-to-edge table inside a Card: tinted header strip, 16px side gutters, row hover. Default `rule` variant is unchanged.                                                      |
| `TabPanel hidden`         | Keeps an inactive panel mounted but hidden so unsaved form input survives a tab switch. Only the selected tab has `aria-controls` (inactive panels may be unmounted).          |
| `PanelStyle` (operations) | Context that renders lifecycle `Panel`s as vendor Cards (`value="card"`). Default `rule` (top hairline) applies outside a provider; only vendor screens use `Panel`.           |

### Patterns

- **List page:** page title (26–28px) + one-line purpose + actions (secondary "View calendar"; lime
  "Review N requests" only when requests wait). KPI row of four `KpiCard`s whose figures cover their
  whole scope — never counted from the visible page (list total from `limit=1`, queue counts from the
  dashboard API). Toolbar Card: search + Reset (disabled when nothing to reset) + result count; then
  prefixed selectors. Results Card: `FilterTabs` strip, card-variant table, pagination in a footer.
- **Record workspace:** a persistent summary Card (identifier, status badge, key facts as a
  `dl` strip, allowed status transitions on the right, warnings as soft notices) above ARIA `Tabs`
  held in the URL (`?tab=`). Panels with forms stay mounted when hidden; read-only panels mount on
  demand. Overview shortcuts ("Next steps") switch tab and scroll to the form; they list only what
  `allowedActions` allows.
- **Money:** charges, payments and the refundable deposit are separate categories, each with its
  own icon tile; the agreed booking total is labelled "fixed at booking"; estimates are labelled
  "(estimate)" and never sit inside a total.
- **Timeline:** newest first; the current status has a lime dot and a "Current" badge; each entry
  shows only recorded data (status, actor, time, reason).
- **Inset sub-forms** inside a Card use `rounded-lg bg-sunken/60` (no border) instead of a nested
  card; repeated per-unit rows use one bordered list with `divide-y`.
- **Timeline grid (calendar):** white Card with a scroll region (`max-h-[70vh] overflow-auto`), sticky
  date header and sticky unit column, today column tinted lime-soft with `aria-current="date"`, bars
  positioned from exact times. Every bar kind has colour + icon + border treatment + legend entry +
  screen-reader text; out-of-service units are hatched.

### Mockup deviations (Phase R3)

- No "New reservation" button (no vendor-side creation), no row kebab menus, no sortable column
  headers (the API sorts by pickup time or newest only), no rows-per-page selector, no KPI sparklines
  or "this month" comparisons (no historical series).
- Calendar: no Month/List views, a single set of week navigation controls, and no maintenance bars
  (the calendar API reports unit status, not maintenance periods — out-of-service units are hatched).
- Reservation details: no equipment thumbnails (the vendor reservation API returns no images); an icon
  tile stands in. Unit return progress is computed from allocation states, so "returned" is never
  shown while units are still out.

## 16. Vendor portal redesign — inventory (Phase R4)

Builds on §14–15 (same tokens, Card, KpiCard, IconTile, FilterTabs, InlineSelect, DataTable
`variant="card"`, Tabs/TabPanel). Covers Equipment, Equipment details, unit pages and forms,
Categories, Rental packages and Stock summary.

### New shared pieces

`WorkspaceHeader` and `Notice` were introduced here and later promoted to `components/ui/` (see §17).

| Piece                                         | Purpose                                                                                                                                                        |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `components/ui/DistributionDonut`             | Plain-SVG share-of-total donut with a text legend (label, optional hint, count) and the total in the centre. Zero total draws only the track. Decorative ring. |
| `inventory/ui.jsx` `EquipmentImage`           | The equipment's own photo in a fixed-ratio frame, or a neutral `ImageOff` placeholder — never a stand-in product image.                                        |
| `inventory/ui.jsx` `ViewToggle`               | Grid / List segmented control (two `aria-pressed` buttons). The view is kept in the URL (`?view=list`) but never sent to the API.                              |
| `inventory/ui.jsx` `KeyValueList`             | Key–value `dl` with hairline dividers (specifications, pricing facts, catalogue address).                                                                      |
| `inventory/EquipmentCard`                     | Product card: 16:10 photo, status badge overlay, name link, brand · model, category chip, daily rate, units in service / in maintenance, Edit + Add unit.      |
| `EquipmentForm` `FormSection` + `FormActions` | Each form section is one Card-styled `fieldset` (legend first child, floated so it is a grid item); actions sit in a matching bar.                             |

### Patterns

- **Stock wording.** The API's unit status `available` is shown as **In service** (rentable in
  principle). Custody (on the shelf / with a customer / awaiting inspection) is a separate badge and
  is counted only from unit records. Every stock figure says it is not availability for particular
  dates; date availability is decided per booking.
- **Product grid:** 4 columns at 2xl, 3 at lg, 2 at sm. Photo and name both link to details (the photo
  link is `aria-hidden` and untabbable so the name is announced once). Grid is the default; the list
  view is the card-variant DataTable with the same columns of information.
- **Record workspace (equipment):** persistent summary Card (small photo, name, status, brand · model ·
  category, Edit, Archive/Restore) above URL tabs (`?tab=units|pricing|media`). Read-only panels mount
  on demand; the media panel stays mounted while hidden so upload messages survive tab switches.
- **Pricing:** daily rate is the prominent figure (carbon-bordered tile); the refundable security
  deposit has its own card and is always labelled as not revenue.
- **Category cards:** 3 columns at xl; decorative monochrome icon chosen from the name/identifier
  (generic `Shapes` fallback); description clamped to two lines; counts on FilterTabs are derived from
  the full (unpaginated) category list, so they are exact.
- **Package cards:** composition line "N equipment models · M units"; one row per model with a
  thumbnail and a `× qty` chip; more than four rows collapse behind a `Show N more` button
  (`aria-expanded` / `aria-controls`). Thumbnails come from the active-equipment list already loaded
  for the form; anything else shows the placeholder.

### Mockup deviations (Phase R4)

- Equipment details: no "Unit actions" card (prepare, inspect and replace are reservation workflows,
  not unit-page actions; maintenance is linked instead), no per-row kebab menus (View and Edit links
  instead), no icons per specification (specifications are free-form key/value pairs).
- Pricing: no weekly/monthly rates, per-reservation deposit option, discount rules or price-breakdown
  example — the pricing model has a daily rate, an optional hourly rate and a per-unit deposit only.
  Pricing is edited on the Edit equipment form; the tab is read-only.
- Media: no drag-and-drop ordering or image editing; "Make primary" is the only ordering control.
- Stock summary: no trends or utilization (the summary API reports current counts only). Units with
  customers are not counted here (not in the summary API); they appear in the Overview work queues.

## 17. Vendor portal redesign — service, insight and system screens (Phase R5)

Builds on §14–16 (same tokens, Card, KpiCard, IconTile, FilterTabs, InlineSelect, InlineDate,
DataTable `variant="card"`, Tabs/TabPanel). Covers Maintenance (records and equipment health),
Support (queue and request), Analytics, Automation, Settings, Notifications, Profile, vendor sign-in
and the vendor 404. Every vendor route now uses the R-series visual language.

### Shared pieces (new or promoted)

| Piece                           | Purpose                                                                                                                                                                             |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `components/ui/WorkspaceHeader` | Promoted from `inventory/ui.jsx` (still re-exported there): back link, 26–28px title, one-line purpose, actions; `children` sits under the purpose line (status chips, meta).       |
| `components/ui/Notice`          | Promoted from `inventory/ui.jsx`. Adds `success` and `danger` tones, an optional `title`, and passes props through (`role="status"` for outcome messages).                          |
| `components/ui/SettingGroup`    | One settings `fieldset` inside a Card: icon + title + explanation in the (floated) legend on the left, fields on the right; stacks below `md`; hairline between consecutive groups. |
| `ChartFigure` (analytics)       | Now framed as one vendor Card (16px title, 13px description). Chart and its accessible data table are unchanged.                                                                    |

### Patterns

- **Queue page** (Maintenance records, Support, Automation delivery jobs): header with one lime
  creation action at most (Maintenance "Report a fault"); KPI row whose figures are list totals
  from `limit=1` requests per status (never the visible page); a results Card whose top strip holds
  `FilterTabs` on the left and the full `InlineSelect` + result count on the right; card-variant
  table or `divide-y` list; pagination in the card footer; compact `EmptyState` with a reason.
- **Record drawer** (maintenance record): status badge + age ("4 days open", warning from 7 days),
  the fault as the lead line, a three-step **progress bar** built only from recorded timestamps
  (Reported → Work started → Completed, with screen-reader "(done)/(not yet)"), facts as
  `KeyValueList`, notes as a dotted timeline, then a "Next step" section that names what each
  allowed action does. Completion stays an inset sub-form (`bg-sunken/60`) with the warning as a
  Notice.
- **Analytics groups:** each figure set is one Card (`FigureGroup`) — heading, a scope line ("in
  this period" / "right now"), Metric tiles (§18). Exact money lists (`FigureList`) are Cards
  with a category icon and the total on a tint of the category tone (§18). Tables sit in a `TableCard` (visible heading; the table
  caption still names it). The Overview tab adds the charges-vs-cash chart from the same
  `financial.trend` data. The AI area is visually apart: an info icon tile, "Intelligence" heading,
  Insights and Questions as two Cards.
- **Settings form:** `SettingGroup`s in one Card, a footer bar with the policy Notice, an
  **"Unsaved changes"** status and a **Discard changes** button (disabled while clean) beside Save.
  Policy history is a side Card timeline; the newest version has a lime dot and a "Latest change"
  badge. "Configured elsewhere" uses `ActionRow`s.
- **Conversation (support request):** one Card — the customer's message with an avatar tile, the
  assistant summary as an info-tinted inset, shop replies with a lime reply tile, and the reply
  form as an inset at the bottom. Details, status actions (with a one-line hint for the next
  status) and the status history are side Cards.
- **Notifications (vendor):** All / Unread link strip in the card header with "N unread on this
  page"; unread rows have a lime dot with a carbon ring and a faint lime-soft row tint. The customer
  account layout of the same page is unchanged.
- **Integration status (automation):** one small Card per provider, then a "Delivery queue" Card
  whose Metrics link to the filtered job list.
- **Vendor sign-in:** carries `data-portal="vendor"` (Geist, vendor radii); a white 12px-radius form
  card on carbon, with a short three-point description beside it from `lg`.

### Not implemented (data or workflow not available)

- No sparklines or trends on maintenance or support KPIs (no historical series in those APIs).
- Support KPIs are not links (the queue filter is component state, not in the URL).
- No maintenance cost totals (the list API does not aggregate costs; summing a page would mislead).
- Notifications show unread counts for the visible page only (the list API has no unread total on
  the page; the bell keeps the global count).

## 18. Visual communication pass (Phase R6)

Refines §14–§17 without new layouts. Figures that sat on identical hairline rules now each say
what they are with an icon and, only where it carries meaning, a semantic tone. The label text
always carries the meaning; icons are decorative (`aria-hidden`).

### Tone rules

| Tone      | Means                                                          | Examples                                                        |
| --------- | -------------------------------------------------------------- | --------------------------------------------------------------- |
| `default` | Neutral information, or a risk figure that is currently zero   | Reservations created; Overdue when it is 0                      |
| `lime`    | The headline figure of a group (at most one per group)         | Net charges assessed, fleet Utilization, the agreed total       |
| `info`    | Money held for someone else, or work waiting in a normal state | Deposits held (refundable), Pending jobs, Awaiting confirmation |
| `success` | Something completed or received                                | Net cash collected, Delivered jobs, Fulfilled waitlist entries  |
| `warning` | Needs attention soon — only when the figure is above zero      | Outstanding receivables, Missed pickups, Maintenance downtime   |
| `danger`  | Something has gone wrong — only when the figure is above zero  | Overdue, Failed jobs, High-priority reviews                     |

Risk tones are conditional (`value > 0`), so a quiet day stays neutral. No colour is assigned for
decoration, and categories are never told apart by hue alone.

### Shared pieces (updated)

- **`components/ui/Metric`** is now a soft tinted tile — an inset inside one Card, not a nested
  card; grids use `gap-3`. Optional `icon` (an `xs` `IconTile` beside the label); `tone` tints the
  tile and colours the value. With `to` the whole tile is the link (stretched from the value link,
  so the `dl` stays valid), with an arrow mark and a 2px ink ring on keyboard focus.
- **`components/ui/IconTile`** has a new `xs` size (24px) for inline marks.
- **`components/ui/KpiCard`**: a semantic `iconTone` (success / info / warning / danger) adds a 3px
  accent bar on the left edge; warning and danger also colour the value. Linked cards show an arrow
  that darkens on hover.
- **`inventory/ui.jsx` `KeyValueList`**: per item `icon` (muted; marks the kind of fact) and `tone`
  (tints the row — the refundable deposit sits on info).
- **Analytics `Delta`** shows an arrow for the direction of change. With `good="up"` or
  `good="down"` the change is coloured success / warning; without it the change stays neutral —
  colour never implies a judgement the data does not make.
- **Analytics `FigureList`**: category icon tile beside the title; the total row sits on a tint of
  the category tone instead of a carbon rule.
- **Reservation `Fact` / `MoneyLine`**: icons for customer, period, duration, charges, payments,
  balance and deposit; the agreed total is the one fact on a lime tint.
- **`FinancePanel` `Row`**: a `strong` (headline) row sits on a tint — the balance on danger or
  success by its value, the deposit held on info, others on `sunken`.
- **Unit details `Detail`**: an icon per fact; operational status and custody icons take the
  state's tone (in service success, maintenance warning, with a customer info, awaiting inspection
  warning).

Detail drawers with dense reference rows (automation job, equipment-health facts) keep plain
hairline lists on purpose.

## 19. Vendor colour identity — Forest Editorial (Phase R4 colour migration)

**Approved vendor palette.** Supersedes Industrial Minimalism + Electric Lime **for the vendor
portal only**. This is a colour migration, not a redesign: layouts, Geist typography, spacing,
radii, navigation, motion and information hierarchy from §14–§18 are unchanged. The customer
storefront keeps the §2 palette until its own redesign.

### Palette

| Name             | Hex       | Purpose                                      | Contrast                              |
| ---------------- | --------- | -------------------------------------------- | ------------------------------------- |
| Deep Forest      | `#17382D` | Primary brand colour and primary actions     | 11.5:1 with ivory text                |
| Dark Pine        | `#10271F` | Sidebar and dark surfaces                    | 14.2:1 with ivory text                |
| Muted Sage       | `#82966D` | Secondary accents, decorative highlights     | 3.1:1 on porcelain — never small text |
| Warm Ivory       | `#F5F3EA` | Page background (`canvas`)                   | —                                     |
| Porcelain        | `#FDFCF8` | Cards and elevated surfaces (`surface`)      | —                                     |
| Charcoal         | `#222722` | Primary text (`ink`)                         | 13.7:1 on ivory, 14.8:1 on porcelain  |
| Muted Olive Grey | `#68756D` | Icons, secondary text on porcelain (`slate`) | 4.7:1 on porcelain, 4.3:1 on ivory    |
| Soft Linen       | `#E2E4D9` | Borders and separators (`line`, `mist`)      | decorative                            |

Raw names are also tokens (`forest`, `pine`, `sage`, `sage-light`, `ivory`, `porcelain`,
`charcoal`, `olive`, `linen`) for decorative one-offs; screens use the role tokens.

### How it is applied

New role tokens in `@theme` (`brand`, `brand-hover`, `brand-soft`, `on-brand`, `brand-mark`,
`primary`, `primary-hover`, `on-primary`, `focus-inverse`, `selection`) default to the
storefront values, so shared components render identically there. The selector
`:root:has([data-portal='vendor']), [data-portal='vendor']` in `styles/index.css` remaps the
colour tokens while a vendor screen is mounted — including root-level toasts, the body
background and the dialog backdrop. Shared components were switched from literal `lime` /
`ink` fills to these roles; nothing in the customer portal changes.

| Role token                                                       | Storefront (§2)                   | Vendor (Forest Editorial)                                                                 |
| ---------------------------------------------------------------- | --------------------------------- | ----------------------------------------------------------------------------------------- |
| `canvas` / `surface` / `sunken`                                  | `#F7F7F5` / white / `#EFEFEC`     | Warm Ivory / Porcelain / `#ECEADF`                                                        |
| `ink` / `ink-soft` / `muted`                                     | `#141414` / `#3D3D3B` / `#636360` | Charcoal / `#4A544D` (7.1:1) / `#5E6A62` (5.1:1 on ivory, ≥ 4.5:1 on sunken and selected) |
| `slate`                                                          | `#737373`                         | Muted Olive Grey                                                                          |
| `line` / `line-strong`                                           | `#E5E5E2` / `#8A8A87`             | Soft Linen / `#858F83` (3.3:1 on porcelain)                                               |
| `inverse` / `inverse-raised` / `line-inverse`                    | carbon / graphite / `#3A3A3A`     | Dark Pine / `#1B3A2E` / `#2C4A3D`                                                         |
| `on-inverse` / `on-inverse-muted`                                | `#F7F7F5` / `#A3A3A3`             | Warm Ivory / `#A9B8A6` (7.6:1 on pine, 6.0:1 on raised)                                   |
| `carbon` (dark text on tints, tooltips, toasts, checkbox accent) | `#141414`                         | Dark Pine                                                                                 |
| `primary` / `primary-hover` / `on-primary`                       | ink / graphite / canvas           | Deep Forest / Dark Pine / Warm Ivory                                                      |
| `brand` / `brand-hover` / `on-brand`                             | lime / `#BDE63A` / carbon         | Deep Forest / Dark Pine / Warm Ivory                                                      |
| `brand-soft`                                                     | `#EEFBD0`                         | `#E4EADB` (sage tint; Dark Pine text 12.8:1)                                              |
| `brand-mark` (accent on dark surfaces)                           | lime                              | `#B5C79E` light sage (8.7:1 on pine)                                                      |
| `focus` / `focus-inverse`                                        | carbon / lime                     | Deep Forest (11.5:1 on ivory) / light sage                                                |
| `hover` / `selected` / `selection`                               | `#F0F0ED` / `#E9E9E5` / lime      | `#EFEDE3` / `#E6E8DC` / `#D5DFC6`                                                         |
| `chart-1` / `chart-4`                                            | carbon / slate                    | Deep Forest / Muted Olive Grey                                                            |
| `chart-grid` / `chart-muted` / `chart-highlight`                 | mist / `#CFCFCB` / lime           | Soft Linen / `#CFD5C6` / Deep Forest (8.5:1 on muted bars)                                |
| Shadows, dialog backdrop                                         | `rgb(20 20 20 / …)`               | `rgb(16 39 31 / …)` (pine-tinted)                                                         |
| `lime`, `lime-soft`, `lime-hover` (safety net)                   | unchanged                         | light sage / sage tint / `#A6BA8D`                                                        |

### Component guidance

- **Buttons:** `primary` and `accent` are both Deep Forest with ivory text on light surfaces
  (hover: Dark Pine). Secondary, ghost, link and danger keep their structure on porcelain.
- **Sidebar:** Dark Pine; hover `inverse-raised`; the active item is a light-sage fill with Dark
  Pine text (8.7:1). In the light phone drawer the active item is Deep Forest with ivory text.
  The `r.` mark and wordmark full stop use `brand-mark`. Route-progress bar: Deep Forest.
- **Tabs, filter tabs, segmented controls, selected thumbnails/cards:** `border-primary` /
  `bg-primary text-on-primary` (Deep Forest).
- **Brand tints** (headline metric tiles, "Pickup" chips, today in the calendar, unread rows,
  `IconTile tone="lime"`, `StatusBadge tone="accent"`): `brand-soft` with Dark Pine text. The
  tone is still named `lime` in component props for API stability; it renders sage.
- **Dots and markers** (current timeline step, unread notification, first escalation step):
  `bg-brand` (Deep Forest) with an ivory or pine inner mark.
- **Calendar "With customer" bars:** sage left rule (`border-sage`) on `brand-soft`, so they stay
  distinct from Confirmed (solid charcoal) and the semantic tones.
- **Charts:** Deep Forest first, info blue second, amber third, olive grey fourth; the single
  highlighted mark is Deep Forest against `chart-muted` bars. Never colour every series green.
- **Tooltips and toasts:** Dark Pine; toast success icon light sage, error / info icons keep the
  on-inverse semantic colours (`#F87171` 5.7:1, `#93C5FD` 8.7:1 on pine).

### Semantic colours

`success`, `warning`, `danger` and `info` (fills, `-ink` text and `-soft` tints) are **unchanged**
and keep their meaning. Deep Forest is the brand, not "success": success stays `#15803D` and is
always paired with a label or icon, so the two greens never carry meaning by hue alone. The §18
tone rules still apply (`lime` tone → sage tint for the headline figure).

### Accessibility notes

- All body text pairs meet WCAG AA (≥ 4.5:1); control boundaries and focus rings meet 3:1.
- Muted Olive Grey `#68756D` is 4.3:1 on Warm Ivory, so small tertiary text uses the derived
  `muted` `#5E6A62`; the exact palette value is kept for icons and text on porcelain (`slate`).
- Muted Sage `#82966D` is decorative only (3.1:1 on porcelain); it is never used for text.
- Deep Forest on Dark Pine is only 1.2:1, so selected states on the sidebar use light sage, not
  forest.
- Disabled controls keep the existing 50% opacity treatment.

---

## 20. Customer storefront — Forest Editorial (Phase C1)

**Customer portal only.** Supersedes §8 (storefront direction) and the storefront rows of §2 for
every page inside the customer shell. The vendor portal (§14–§19) is untouched: its scope, faces,
radii and components are unchanged, and no vendor file was edited for this phase.

The storefront is a premium equipment-rental marketplace, not a dashboard: cinematic photography,
serif editorial headings, warm ivory surfaces, restrained corners, whitespace and quiet motion. The
approved mockup is the reference for composition and atmosphere.

### Scope and tokens

`CustomerShell` sets `data-portal="customer"`. The selector
`:root:has([data-portal='customer']), [data-portal='customer']` in `styles/index.css` remaps:

- **Colour roles** to the Forest Editorial palette (same values as §19: Deep Forest, Dark Pine,
  Muted Sage, Warm Ivory, Porcelain, Charcoal, Muted Olive Grey, Soft Linen). Pages not yet
  redesigned inherit it automatically (primary actions, focus rings, tints, toasts, backdrop).
- **Faces:** `--font-sans` → Manrope, `--font-display` → Instrument Serif, and
  `--display-weight: 400` so `type-display` / `type-headline` render the serif at its one weight.
  `font-synthesis-weight: none` stops any leftover `font-semibold` serif heading from being
  faux-bolded.
- **Radii:** xs 2px, sm 4px, md 5px (buttons, controls), lg 8px (cards), xl 10px. Never pills
  for containers; full rounding only for dots, avatars and step icons.

Supporting storefront tones (`sf-*` in `@theme`, storefront components only):

| Token                                          | Hex       | Use                                       | Contrast            |
| ---------------------------------------------- | --------- | ----------------------------------------- | ------------------- |
| `sf-hero`                                      | `#0B261C` | Hero backdrop (matched to the photograph) | —                   |
| `sf-well`                                      | `#ECE8DC` | Photo wells, image fallbacks              | —                   |
| `sf-sand`                                      | `#EBDDD0` | Category cover well                       | —                   |
| `sf-hover`                                     | `#EBE8DC` | Quiet hover on ivory header controls      | —                   |
| `sf-tint`                                      | `#E8ECDF` | Sage tint behind forest icons             | forest 10.7:1       |
| `sf-fallback-ink`                              | `#55615A` | Text on `sf-well`                         | 5.3:1               |
| `sf-sage-on-dark`                              | `#C9D6BB` | Eyebrows and icons on forest              | 10.6:1 on `sf-hero` |
| `sf-on-dark`                                   | `#D3DCCD` | Lead copy on forest                       | 11.4:1              |
| `sf-on-dark-soft`                              | `#C4CFC0` | Footer copy on Dark Pine                  | 9.8:1               |
| `sf-on-dark-muted`                             | `#A9B8A6` | Footer fine print on Dark Pine            | 7.6:1               |
| `sf-ivory-dim`                                 | `#E6ECD9` | Italic hero line                          | 13.3:1              |
| `sf-line-hover`, `sf-skeleton`, `sf-sage-pale` |           | Card hover border, skeletons, glow        | decorative          |

Semantic `success` / `warning` / `danger` / `info` keep their meaning and values; in-stock is
`success-ink` text with a round success dot (6.9:1 on porcelain), never colour alone. Muted Sage
stays decorative (2.9:1 on ivory): the wordmark's full stop and the large step numerals, both
`aria-hidden`.

### Typography

| Role                   | Utility        | Face / size                                 | Use                               |
| ---------------------- | -------------- | ------------------------------------------- | --------------------------------- |
| Hero                   | `sf-display`   | Instrument Serif, 48 → 92px, lh 0.96        | One per page (hero `h1`)          |
| Section headline       | `sf-headline`  | Instrument Serif, 34 → 52px, lh 1.02        | Section `h2`s                     |
| Editorial title        | `sf-title`     | Instrument Serif, 26 → 34px                 | Package names, AI panel heading   |
| Eyebrow                | `sf-eyebrow`   | Manrope 700, 11px, 0.22em tracking, caps    | Above headlines, with a 32px rule |
| Lead                   | `sf-lead`      | Manrope, 16 → 19px, lh 1.6                  | Hero and band introductions       |
| Body / product / price | Tailwind sizes | Manrope 400–800, prices bold + tabular-nums | Everything read or operated       |

Italic serif marks the second beat of a two-part line ("Create more. _Own less._", "Your vision.
_Our expertise._"). Serif is never used for prices, forms, buttons or navigation.

Fonts are self-hosted with Fontsource (`@fontsource/instrument-serif` 400 + italic,
`@fontsource-variable/manrope`), imported in `routes/__root.jsx`; `@font-face` only downloads
where a face is used, so the vendor portal never fetches them.

### Visual assets (`frontend/src/assets/storefront/`)

Approved art-direction files (originals in the untracked root `assets/`), converted with sharp to
`<name>-<width>.<format>` and served through `components/storefront/assets.js`
(`import.meta.glob`, hashed by Vite). `EditorialImage` renders `<picture>` (AVIF → WebP) with
intrinsic size, `sizes`, lazy loading except the hero (`fetchpriority="high"`).

| Image                                                                  | Widths          | Formats    | Role                              |
| ---------------------------------------------------------------------- | --------------- | ---------- | --------------------------------- |
| `hero-cinema-camera`                                                   | 960, 1440, 1774 | AVIF, WebP | Hero environment (49 KB AVIF max) |
| `ai-forest-atmosphere`                                                 | 960, 1672       | AVIF, WebP | RentFlow AI band backdrop         |
| `category-cinema-cameras`, `-lenses`, `-lighting`, `-audio`, `-drones` | 480, 800        | WebP       | Category covers                   |
| `package-event-lighting-kit`, `package-interview-kit`                  | 640, 1100       | WebP       | Package covers                    |
| `texture-ivory-grain`                                                  | 900             | WebP       | `.sf-grain` multiply layer        |

Rules:

- Editorial images set a mood; they are **never** presented as the item rented. Product cards,
  the catalogue and package compositions use real catalogue photos only; package sections carry
  the note "Photography is illustrative. Each package lists exactly what it includes…".
- `categoryCover(category)` matches slug + name (lenses, drones, audio, lighting, cameras) and
  deliberately returns `null` for support, media/power, batteries, grips and rigs. Unmatched
  categories use a real photo from that category already on the page, else `ImageFallback`.
- `packageCover(pkg)` matches interview/podcast and event/stage/lighting kits; any other package
  shows its real component photos on Dark Pine, else the dark fallback. New categories and
  packages therefore render without design work.

### Components (`components/storefront/`, customer only)

| Piece                             | Notes                                                                                                                                                                                                                                                 |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `styles.js`                       | `CONTAINER` (80rem, gutters 20/32/40px); `sfButton(variant, size)`: `primary` (forest), `light` (ivory on dark), `outline`, `outline-light`; md 44px, lg 48px.                                                                                        |
| `Section.jsx`                     | `Container`, `Reveal` (scroll reveal wrapper), `SectionHeading` (eyebrow + rule, serif `h2`, optional action), `TextLink` (withdrawing underline + arrow).                                                                                            |
| `ProductCard.jsx`                 | Porcelain card, real 4:3 photo (`ProductPhoto`, fallback on missing or failed image), "Brand · Category", bold daily rate "/ day", hourly rate when listed, `StockIndicator`. Name link stretched over the card. Reusable for the catalogue redesign. |
| `CategoryCover.jsx`               | Cover photo (4:3, rounded-lg), name + arrow, live item count and description.                                                                                                                                                                         |
| `PackagePreview.jsx`              | Cover beside serif name, description, composition (`4×` quantities, "+ N more"), rate / day, "+ deposit refundable deposit", "View package" affordance.                                                                                               |
| `ImageFallback.jsx`               | Linen + grain (or forest) with a line icon and optional "Photo coming soon".                                                                                                                                                                          |
| `States.jsx`                      | `SkeletonGrid` (shape-matched, `aria-busy`), `QuietNote` (info line for empty states and honest footnotes), `LoadFailure` (alert + "Try again").                                                                                                      |
| `Wordmark.jsx`                    | Manrope ExtraBold "rentflow." in forest (ivory on Dark Pine), sage stop.                                                                                                                                                                              |
| `useReveal.js`                    | One shared IntersectionObserver; see Motion.                                                                                                                                                                                                          |
| `EditorialImage.jsx`, `assets.js` | See Visual assets.                                                                                                                                                                                                                                    |

`features/catalog/StockIndicator.jsx` (customer only) now uses a round dot; wording unchanged.
`AssistantEntry` gained a `bare` variant and passes extra props (ARIA) through.

### Shell (`components/layout/customer/`)

- **Header:** sticky ivory bar, 64px; wordmark, primary navigation (Equipment, Packages, Ask
  RentFlow — Vendor portal for staff) with an underline that draws in from the left (active =
  forest + underline), notifications, rental cart with the real count (forest badge), account
  menu or Sign in + Create account. A hairline and soft shadow appear once the page scrolls
  (CSS scroll-driven animation; no JS). The route-loading rule is sage.
- **Mobile navigation (`MobileNav.jsx`, below 1024px):** full-screen ivory sheet on native
  `<dialog>` (focus trap, Escape, focus returns to the menu button). Serif 32px destinations with
  arrows, then the account list, then full-width Create account / Sign in, then the PKT note.
  Items rise in with a 55ms stagger.
- **Footer (`CustomerFooter.jsx`):** Dark Pine with a faint sage glow; wordmark and "Create more.
  Own less."; groups Explore / Your rental / Account built only from existing routes and the
  visitor's state; "© year RentFlow", Pakistan Standard Time (PKT) and Staff sign in for signed-out
  visitors. The API/database indicator is not shown on the storefront; `ApiStatus` and `/health`
  remain in the vendor rail. Pages that are not full-bleed get 96px above the footer.

### Homepage composition (`portals/customer/home/`)

1. **Hero** — full-bleed photograph from 1024px with a left-to-right forest overlay for contrast;
   below 1024px the text sits on matched forest and the same photograph (one eager image) follows,
   masked in from the top and positioned on the camera. Eyebrow, two-line serif headline, lead,
   Explore equipment (ivory) and Browse packages (outline), then three benefits (flexible periods,
   transparent pricing, refundable deposits) over a hairline.
2. **Find the right kit.** — 2 / 3 / 5-column category covers.
3. **Your next creative setup.** — four real listings (photographed first) from one bounded
   request of eight, with the note that stock is not date availability.
4. **Kits that work together.** — up to four package previews in two columns; hidden when there
   are none or the request fails.
5. **RentFlow AI** — atmosphere backdrop with a slow drift, serif headline, honest description,
   Ask RentFlow, and a solid ivory panel ("What are you creating?") of the three real entry points
   (icon, label, description via `aria-describedby`). Signed-out note, disabled-provider status and
   staff hiding are unchanged. No chat simulation or prompt field.
6. **From idea to reality.** — on the ivory grain: three steps with their own icon, serif numeral
   and process tag; wording states availability checks, the request, the team's confirmation,
   nothing charged online, and the deposit settled after the return inspection.

### Motion

CSS only (no animation library); `useReveal` is the only script.

| Pattern            | Implementation                                   | Timing                       |
| ------------------ | ------------------------------------------------ | ---------------------------- |
| Hero entrance      | `.sf-hero-media` settles from scale 1.08         | 2.6s, expo-out               |
| Headline reveal    | `.sf-line` masks, lines slide up                 | 1.15s, staggered 180 / 320ms |
| Hero copy, actions | `.sf-rise` with `--d`                            | 0.95s, 520–820ms             |
| Section entrances  | `Reveal` + `.sf-reveal-item` with `--i`          | 0.8–1s, 70ms stagger, once   |
| Image hover        | `.sf-zoom` push-in to 1.045                      | 1.1s                         |
| Links and buttons  | `.sf-arrow` nudge 4px, `.sf-underline` withdraws | 0.45–0.5s                    |
| Header             | `.sf-header` scroll-driven hairline              | first 96px of scroll         |
| AI atmosphere      | `.sf-drift`, paused until the band is revealed   | 26s alternate                |

Easing `cubic-bezier(0.22, 1, 0.36, 1)` throughout. No parallax, scroll hijacking or bouncing.
Content is never hidden without JavaScript: `data-reveal="pending"` is only set when
IntersectionObserver exists and reduced motion is off. Under `prefers-reduced-motion` all
storefront animations are removed and hover zooms disabled.

### Responsive behaviour

- Breakpoints: phones (< 640), large phones / small tablets (640–1023, menu sheet, stacked hero),
  laptop (≥ 1024, full header and full-bleed hero), wide (≥ 1280, 80rem frame).
- From 1024px the hero fits the first screen with the header: height `--hero-h`
  (`clamp(32rem, 100svh − var(--sf-header-h), 60rem)`), and its padding, gaps and display size
  scale with viewport height (see §21). Image `object-position` per breakpoint keeps the camera
  whole.
- Grids: categories rail → 5, products 2 → 4, packages 1 → 2 (1024px), steps 1 → 3 (see §22).
- Touch targets ≥ 44px for header controls, menu rows (64px), footer links (36px rows).
- Every image has a fixed aspect ratio or intrinsic size (no layout shift); only the hero loads
  eagerly.

### Mockup deviations (Phase C1)

- Benefits carry a one-line explanation under each label so the claims are precise ("by the
  hour where listed", "settled after return and inspection").
- Category tiles add the live item count (and description when set); product cards add the
  hourly rate when the listing has one; package previews list their composition — data the
  mockup leaves out but the brief requires.
- AI entry points add a one-line description; the mockup's lime edge is a soft sage glow behind
  the panel.
- Step copy keeps the full process wording rather than the mockup's shortened lines.
- Footer has no Help center, Rental policy or Contact us links (no such pages exist) and no
  "All rights reserved" claim.

## 21. Hero fit, floating RentFlow AI chat and AI configuration (Phase C2)

### Hero fits the first screen

- `--sf-header-h` (4rem, customer scope) is the single source of the header height: the
  header uses `h-(--sf-header-h)` and the hero subtracts it.
- `.sf-hero` (in `styles/index.css`) holds viewport-aware tokens used from 1024px:
  `--hero-h` `clamp(32rem, 100svh − header, 60rem)`, `--hero-pad-top` / `--hero-pad-bottom` /
  `--hero-pad-benefits`, `--hero-gap` / `--hero-gap-lg`, and `--hero-display`
  `min(clamp(3rem, 1.85rem + 4.6vw, 5.75rem), 11.5svh)` so the headline shrinks on short
  laptop screens instead of pushing the benefits below the fold.
- Verified: header + headline + description + both actions + benefit row fit at 1280×600,
  1366×657, 1440×900, 1536×730 and 1920×960. Under 1024px the hero stacks and scrolls; text is
  never clipped. Composition, imagery and type are unchanged.

### Floating chat (`features/assistant/chat/`)

- `AssistantChatProvider` wraps the customer shell; `AssistantChat` renders the launcher and
  the panel. The chat reuses `aiApi` and `StructuredAnswer` from the assistant page — there is
  no second AI client.
- **Launcher**: forest `rounded-lg`, 56px high, Sparkles icon + "Ask RentFlow" (icon only under
  640px), fixed bottom-right with `env(safe-area-inset-*)` insets. Hidden for vendors and on
  `/assistant`, `/login`, `/register`. The customer footer adds bottom padding on phones so the
  launcher never covers footer links.
- **Panel**: `role="dialog"` "Ask RentFlow", pine header band with the `r.` mark, "RentFlow
  AI" eyebrow, New conversation, Open full view (continues the same conversation on
  `/assistant`) and Minimize. 25.5rem wide on desktop, up to 42rem tall (never under the
  header); full screen on phones with page scroll locked. Manrope throughout.
- **Messages**: customer bubbles in forest on the right; assistant answers on porcelain with
  the `r.` avatar, keeping action buttons, equipment cards and provider labels. Typing dots,
  friendly errors with Retry / Dismiss, an "unavailable" state when AI is off, a sign-in prompt
  (Sign in / Create account, returning to the page) for visitors.
- **State**: kept across minimize, reopen and navigation; the conversation id (never message
  text) is kept per user in `sessionStorage`. Signing out closes the chat.
- **Entry points**: the header, mobile menu and footer "Ask RentFlow" links, the homepage AI
  band and entries, and the support page open the chat in place via `useOpenAssistant()` when
  it is available; they stay real `/assistant` links, so modified clicks, deep links and the
  no-JS path still work. Starters and home entries only prefill the composer.
- **Motion**: the panel scales/fades from the launcher corner (`@starting-style`; slides up on
  phones), messages rise in (`rf-chat-in`, 0.45s), the launcher icon swaps to a chevron. All
  removed under `prefers-reduced-motion`. No gradients or glass effects.
- **Accessibility**: Escape minimizes and returns focus to the launcher; the closed panel is
  `inert`; new answers are announced politely; composer is a labelled auto-growing textarea
  (Enter sends, Shift+Enter breaks a line).

### AI configuration (vendor → Settings → AI providers and usage)

- `AiConfigPanel` follows §17 settings patterns: a "Provider" group (provider, what is in use,
  model, masked saved key `••••1234`, last test) and an "API key" group (password field with
  Show/Hide, model field with the recommended id), then a security note, a result message,
  "Remove saved key" (confirm), "Test connection" and "Save configuration".
- The key field is cleared after saving; the page only ever shows the last four characters.
  Rejected keys show a plain explanation and the previous configuration stays in use.

## 22. Mobile and tablet refinement (Phase C3)

The storefront is composed per device class, not scaled down from the desktop. Everything here
applies **below `lg` (1024px)** or to touch input only; from `lg` the approved desktop values
(§20–21) are unchanged. The vendor portal is untouched: every rule is scoped to
`[data-portal='customer']`.

### Device classes

| Class              | Width    | Composition                                                                                       |
| ------------------ | -------- | ------------------------------------------------------------------------------------------------- |
| Compact phone      | 320–399  | 20px gutters, stacked full-width hero actions, two-up product grid, 12px card padding             |
| Phone              | 400–639  | hero actions side by side from 420px, wider card padding                                          |
| Small tablet       | 640–767  | 32px gutters, `sm` spacing rhythm, package cards split image / details                            |
| Tablet             | 768–1023 | equipment detail two-up (photo + rent column), catalogue three-up, AI band two-up, steps three-up |
| Laptop / landscape | ≥ 1024   | desktop layout (§20)                                                                              |

### Type scale below `lg`

The serif roles read `--sf-*-size` variables that the customer scope re-fits below `lg`
(`styles/index.css`):

| Role                      | Phone (375) | Tablet (768) | Desktop (unchanged)            |
| ------------------------- | ----------- | ------------ | ------------------------------ |
| `sf-display` (hero)       | 44px        | 56px         | `clamp(3rem, …, 5.75rem)`      |
| `sf-headline` (sections)  | 30px        | 37px         | `clamp(2.125rem, …, 3.25rem)`  |
| `sf-title` (cards)        | 23px        | 26px         | `clamp(1.625rem, …, 2.125rem)` |
| `type-headline` (page h1) | 30px        | 37px         | `clamp(2.125rem, …, 3.25rem)`  |
| `sf-lead`                 | 15px        | 16px         | `clamp(1rem, …, 1.1875rem)`    |
| Account page h1           | 28px        | 34px         | 34px                           |

- Eyebrows keep 11px bold caps but track at 0.18em (0.22em on desktop) so they never wrap.
- Product names 14px on phones (15px from `sm`); card meta 12px on phones (11px from `sm`).
- Chat messages 15px on phones (14px in the floating desktop panel).
- **Form text is 16px below `lg` and on any coarse pointer**, so focusing a field never zooms the
  page on iOS. The rule is unlayered so it beats the controls' `text-sm`.

### Frame and safe areas

- The customer route sets its own viewport tag (`routes/_customer/route.jsx`):
  `viewport-fit=cover` so safe-area insets reach the page, and
  `interactive-widget=resizes-content` so Android shrinks the layout for the keyboard.
- Header 56px below `lg` (`--sf-header-h: 3.5rem`), 64px from `lg`; every height calculation
  reads the variable.
- Gutters: `sf-gutter` (storefront sections: 20 / 32 / 40px) and `sf-main-gutter` (page frame:
  16 / 24 / 32px) both take `max(gutter, env(safe-area-inset-*))`, so a landscape notch never
  clips content.
- Fixed elements clear the home indicator: chat launcher, chat composer, menu sheet, bottom
  sheets and the footer's bottom bar all add `env(safe-area-inset-bottom)`.

### Patterns

- **Swipe rail** (`sf-rail`, used as `max-lg:sf-rail`): a scroll-snap row that bleeds to the
  screen edge and keeps the gutter as its scroll padding; the next item peeks in so it reads as
  scrollable. Homepage categories use it below `lg` (44% → 32% → 26% → 22% wide cards), the five-up
  grid from `lg`. Category descriptions are hidden on phones: photo, name and count carry it.
- **Two-up product grids from 320px**: homepage showcase and catalogue. Narrow cards move the
  hourly rate to its own quiet line instead of wrapping mid-phrase.
- **Bottom sheets**: every `<Dialog>` in the storefront (filters, confirmations, forms) becomes a
  bottom sheet below 640px — grab handle, 16px top radius, content-height up to
  `100dvh − 2.5rem`, footer actions full width, close button 44px on touch. Implemented in CSS
  against `.rf-dialog` / `data-placement`, so the vendor portal's dialogs are unchanged.
- **Page lock**: a modal storefront dialog (menu, sheet) sets `overflow: hidden` on the root, so
  the page never scrolls under a backdrop.
- **Catalogue toolbar** on phones: search with its button on row one; Filters and Sort share row
  two, half each.
- **Compact lists instead of stacked photo cards**: package detail lists its equipment as
  thumbnail rows below 480px, so the rent panel is a short scroll away; photo cards two-up from
  480px.
- **Compact timeline**: "How renting works" is a numbered icon column with text beside it on
  phones; three columns from `md`.
- **Tablet detail**: equipment detail is photo + rent column from 768px. The period picker is a
  container (`@container`): between `md` and `lg` it pairs Pickup / Return only when its own box is
  ≥ 28rem, so a narrow column stacks them.
- **Footer**: the brand spans the width, link groups two-up below it; 40px link rows on phones.

### Touch

- Targets ≥ 40px on touch widths, 44px for primary controls: header controls, menu rows (60px),
  filter rows (44px), account tabs (44px), cart quantity and remove (44px), calendar month
  buttons (40px), assistant chips (40px), support filters (40px), footer links (40px).
- Hover-only effects (image push-in, arrow nudge) are wrapped in `@media (hover: hover)`; touch
  devices get `.sf-press`, a quick scale-to-0.985 on press, on cards and tiles.
- `touch-action: manipulation` and no tap highlight on storefront controls.

### Floating chat on phones

- Full screen, sized to the **visual** viewport (`--rf-vv-h`, `--rf-vv-top` from
  `window.visualViewport`): when the iOS keyboard opens the composer rides up with it. The page
  behind is locked; the conversation scrolls inside itself (`overscroll-contain`).
- Launcher 52px, 16px from the corner (plus safe area); hidden while the chat is open. Toasts rise
  above it on phones (`[data-toasts]`), and the footer's bottom bar pads for it.
- Header buttons 40px on phones. Recommendations inside the chat are always one column, since the
  panel is never wider than 25.5rem; the full assistant page keeps two.

### Motion on small screens

- Below 768px reveals travel 12px (not 22px), stagger at 45ms and finish in ~0.6s; the hero
  settles in 1.6s and its entrance delays are shortened.
- The AI band's endless light drift is switched off below 768px (a large repainting image is not
  worth the battery while scrolling).
- Reduced motion removes all of it, including the sheet slide.

### Measured result (375 × 812)

| Screen         | Before | After                        |
| -------------- | ------ | ---------------------------- |
| Homepage       | 8247px | 5364px                       |
| Hero           | 885px  | 766px (actions at 364–470px) |
| Categories     | 1038px | 356px                        |
| Showcase       | 1922px | 835px                        |
| Footer         | 829px  | 556px                        |
| Catalogue      | 2872px | 2358px                       |
| Equipment page | 3217px | 2811px                       |
| Package page   | 2505px | 1679px                       |
