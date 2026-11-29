# RentFlow frontend accessibility report (Phase 9F)

Target: the applicable **WCAG 2.2 level A and AA** success criteria. This report records what
was checked, how, what was found and fixed, and what remains unverified. It is **not** a
conformance claim or certification: automated scanners find only part of the possible
problems, and no assistive-technology user testing was done.

## Scope

- **Both portals:** the customer storefront and account, and the vendor workspace (every
  existing route; see [FRONTEND-ACCEPTANCE.md](FRONTEND-ACCEPTANCE.md) for the inventory).
- **Interactive states:** navigation drawers, account menu, dialogs (package editor, fault
  report), side drawers (delivery job), validation errors.
- **Data:** synthetic and deliberately difficult — long names and asset codes, large PKR
  amounts, mixed Urdu and English text, several allocated units, a long ledger, long support
  descriptions.

## Automated tooling

- **axe-core** through `@axe-core/playwright` (a development dependency, added in 9F), with
  the tags `wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa` and `wcag22aa`.
- **Where:** `e2e/quality.spec.js`, test 1. It is part of the normal Playwright suite and
  fails on any violation.
- **Coverage:**
  - 48 route loads, each scanned at 390 px and at 1440 px (96 scans);
  - 6 interactive states: vendor drawer, package dialog, fault dialog, job drawer, customer
    drawer, sign-in errors.
- **Exclusion:** exactly one, `[data-decorative]`. These are the four large aria-hidden
  category words on the homepage hero, which are pure decoration and exempt from
  WCAG 1.4.3.

## Violations found and fixed

| Finding (axe rule / manual)                                                                                         | Criterion               | Fix                                                                                     |
| ------------------------------------------------------------------------------------------------------------------- | ----------------------- | --------------------------------------------------------------------------------------- |
| Text inputs, selects and textareas had **no keyboard focus outline**: `focus:outline-none` overrode the global ring | 2.4.7 Focus visible     | Shared control style now shows a 2px solid outline on `:focus-visible` (found manually) |
| Vendor account-menu button had **no accessible name** on phones (the name was `display: none`)                      | 4.1.2 Name, role, value | Name is `sr-only` below `sm` instead of hidden (`button-name`, 27 pages)                |
| Wordmark links named "Vendor portal" while showing "rentflow."                                                      | 2.5.3 Label in name     | Named "rentflow vendor portal (home)" (`label-content-name-mismatch`)                   |
| "Mark read" buttons named `Mark “…” as read`                                                                        | 2.5.3                   | Named `Mark read: <title>`                                                              |
| Equipment list "Add unit" link named "Add a unit to …"                                                              | 2.5.3                   | Named "Add unit to …"                                                                   |
| Recharts plots inside an `aria-hidden` figure were keyboard-focusable (built-in keyboard layer)                     | 4.1.2 / 2.4.3           | `accessibilityLayer={false}`; the data table remains the accessible alternative         |
| Past days in the availability calendar used `line-strong` text (3.5:1)                                              | 1.4.3 Contrast          | `muted` text (5.6:1) with a strike-through                                              |
| Optional field labels read "Brand(optional)" (no space)                                                             | 2.5.3 / 1.3.1           | A real space in the label text                                                          |
| Every route had the same document title ("RentFlow")                                                                | 2.4.2 Page titled       | Per-route titles (`lib/documentTitle.js`); they name the page, never the record         |
| The sidebar did not mark "Equipment" as current on unit pages (`NavLink` overrode `aria-current`)                   | 1.3.1 / 4.1.2           | Plain `Link` with explicit `aria-current`                                               |

After these fixes, the scan reports **0 violations** on all 102 scans.

## Manual keyboard verification

These journeys run as automated tests (`e2e/quality.spec.js`, tests 3a and 3b) using only the
keyboard (Tab, Enter, arrow keys, Escape). After every focus move, the test asserts that the
element matches `:focus-visible` and has a visible outline.

- **Customer:**
  - skip link, the "Equipment" navigation link, catalogue search, an equipment tile;
  - pickup and return fields, Check availability, Add to rental, Submit reservation request;
  - the rentals list, rental detail, and the assistant composer (an Urdu and English message
    sent with Enter).
- **Vendor:**
  - sign-in, sidebar navigation, reservation search, opening a reservation;
  - the package dialog: focus moves into it, Tab stays inside, Escape closes it and returns
    focus to "New package";
  - Analytics tabs: arrow keys move between tabs and select them;
  - the automation job drawer opens and closes;
  - saving settings with Enter.
- **Simplification:** date-time inputs are filled programmatically after being reached by
  keyboard, because typing into `datetime-local` depends on the browser locale.

## Contrast

- **Token contrast:** documented in [DESIGN-SYSTEM.md](DESIGN-SYSTEM.md) §2. Text tokens are
  ≥ 4.5:1; the `line-strong` control border is 3.5:1, which meets 1.4.11 for non-text UI.
- **Lime:** never used as text on light surfaces.
- **Rendered pages:** axe checks text contrast on every scanned page.
- **Not covered by axe:** non-text contrast (1.4.11). It was reviewed manually for focus
  rings (carbon 17:1; lime on dark), control borders and status markers. Status markers are
  always paired with text.

## Reflow, resizing and responsive behaviour

- **Responsive matrix:** `e2e/quality.spec.js` test 2 checks 49 routes at 320, 390, 768,
  1024, 1440 and 1920 px (294 measurements). It verifies:
  - no page-level horizontal overflow;
  - the page heading is present and not clipped;
  - a long dialog on a 320×560 screen stays within the viewport (it scrolls inside).
- **Reflow (1.4.10):** 320 CSS px is the reflow width, so this is the reflow check. Tables,
  charts and the calendar scroll inside their own focusable region, as the criterion allows.
- **Sticky sidebar:** at the bottom of a long page the vendor sidebar stays in view and its
  last link is reachable (test 4).
- **Text spacing and 200% zoom:** not separately automated. The layout uses relative units
  and wrapping text, but these remain manual follow-ups.

## Other checks

- **Language and direction:** `<html lang="en">`. User-entered text that may be Urdu
  (assistant messages, support descriptions) uses `dir="auto"` (5 places), so it renders
  right-to-left inside the English page. Screen-reader pronunciation of Urdu was **not**
  tested.
- **Landmarks and headings:** one `main` per page, labelled navigation, one `h1` per page
  (checked in the responsive matrix), and section headings through `SectionHeader`.
- **Status messages:** loading states use `role="status"`, errors `role="alert"`, and the
  analytics period line is `aria-live`. The new Automation skeleton keeps a `role="status"`
  label.
- **Reduced motion:** a global `prefers-reduced-motion: reduce` rule shortens all
  animations and transitions, including the new chart placeholder pulse.
- **Touch targets:** controls are 32–40 px (`sm`/`md`), above the 24 px minimum of 2.5.8.

## Remaining limitations

- No testing with NVDA, JAWS, VoiceOver or TalkBack, and no testing on physical mobile
  devices. All mobile checks used Chromium device emulation; the on-screen keyboard was not
  simulated.
- axe cannot judge whether alternative texts and headings are meaningful. These were
  reviewed by reading the code and screenshots, not by users.
- Charts are `aria-hidden`, with a data table as the alternative. Users can't explore the
  charts themselves with assistive technology.
- Text spacing (1.4.12) and 200% zoom (1.4.4) were not separately automated.
- Firefox, Safari and Edge accessibility trees were not checked (Chromium only).
