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
| Figures               | `ui/Metric`                                                                             | Inside a `<dl>`; optional link and tone                                                                    |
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

## 8. Customer portal direction (9B–9C)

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

`components/layout/vendor/VendorShell.jsx` contains no customer header or footer.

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
  Misconfigured) with the backend's detail text. The section names who processes jobs and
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
