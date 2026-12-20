# RentFlow — Rental Lifecycle and Manual Operations Audit

**Audit date:** 20 December 2026
**Branch inspected:** `batches-a-e` at commit `860044f` ("Align public booking terms with payment confirmation")
**Method:** Read-only source inspection of the backend (Express + MongoDB/Mongoose), frontend (React/TanStack Router), n8n workflow exports, deployment templates and notification templates. Nothing was run against production, no data was changed, nothing was committed.

---

## How to read this report

Three levels of certainty are used throughout:

| Label | Meaning |
|---|---|
| **Implemented** | The behaviour exists in the source code and I traced it. |
| **Implemented — not verified in production** | The code exists, but whether it is switched on and working in the live deployment cannot be confirmed from the repository. **This applies to every automation in this report.** I had no access to production servers, the production database, production environment variables, or the live n8n instance. |
| **Not implemented** | No code supports it. |

Some behaviour depends on **configuration switches** whose production values I cannot see. The most important ones:

| Switch | Code default | Deployment templates in repo | Effect |
|---|---|---|---|
| `BOOKING_CONFIRMATION_MODE` | `manual` | Not set in either template (so `manual` unless overridden) | `manual` = staff approve every booking. `prepaid` = NayaPay advance payment confirms bookings automatically. The latest commits integrate NayaPay, which suggests `prepaid` is intended, but I cannot confirm the live value. |
| `PAYMENT_AUTO_CONFIRM_PAUSED` | `false` | — | When `true`, verified payments wait instead of confirming. |
| `DELIVERY_OWNER` | `express` | `express` | Who sends emails and WhatsApp: the built-in worker (`express`) or n8n. |
| `EMAIL_PROVIDER` | — | `capture` | `capture` records emails without sending them. |
| `WHATSAPP_PROVIDER` | — | `disabled` | No WhatsApp messages. |
| `AI_PROVIDER` | — | `disabled` | Flo (chat assistant) off. Receipt reading uses its own Gemini key, which `prepaid` mode requires. |
| `AUTOMATION_WORKER_ENABLED` | — | `true` | Background notification worker on. |

If production uses the template values, **customers receive in-app notifications only** — no email and no WhatsApp — and Flo is off. Treat every "customer is notified" statement below as "an in-app notification is created; email/WhatsApp only if providers are configured".

---

## 1. Executive summary

RentFlow covers the whole rental process from browsing to closing the rental. It has one unified status model per reservation, a status model per allocated unit, and an append-only financial ledger. The **software checks are strongly automated**: availability, pricing, preventing double bookings, hold expiry, overdue detection, late-fee calculation, payment matching, document issuing and reminders all run without people. **Nearly every physical and financial step still needs a staff member to click a button.** The system computes the right answer but waits for a person to record it.

**What runs on its own (code-level):**
- Availability, quotes, allocation of specific units, and double-booking prevention (all done in database transactions).
- Hold expiry. Pending bookings that are not confirmed in time are expired and their equipment is released.
- In `prepaid` mode: a unique-amount NayaPay advance, Gmail → n8n → RentFlow email intake, Gemini receipt reading, a deterministic match between the email and the receipt, and **automatic confirmation** that also posts the deposit to the ledger and issues a receipt document.
- Zero-deposit bookings are confirmed instantly.
- The overdue status, "needs attention" flags (late-return risk, turnaround risk, unit taken out of service, missed pickup), late fees calculated at return, and invoice/receipt documents generated from the ledger.
- Reminders (pickup, return, overdue, settlement), waitlist alerts, a vendor daily briefing, and notifications for delivery failures.

**What is manual and blocks the next stage:**
1. **Approving bookings** in `manual` mode (and on the small-deposit "manual advance" path), within a 30-minute hold by default. If nobody acts, the booking expires.
2. **Payment exceptions.** Any doubt in matching sends the payment to a review queue that a person must resolve. A missing customer receipt upload alone blocks automatic confirmation.
3. **Preparation.** Staff must start preparation, mark every unit prepared, then mark the booking ready. Flo can prepare units, but it can never mark a booking ready.
4. **Checkout (handover).** Staff record the condition and accessories of every unit, the customer acknowledgement, and the money collected (rental charge balance, remaining deposit).
5. **Return.** Staff record the returned units and accessories.
6. **Inspection.** Staff inspect every unit (pass/fail, grade, checklist). AI photo analysis only advises.
7. **Charge decision.** Staff decide on damage or missing-accessory charges and type the amount.
8. **Deposit settlement.** Staff calculate and record the deduction and the refund, and send the refund money outside RentFlow.
9. **Completion.** Staff press "Complete rental".
10. **Extension decisions** (customer requests) and **maintenance completion**.

**Not implemented at all:** delivery/courier logistics, customer identity/document verification (customers are only told to "bring your ID"), lost/unreturned equipment handling (a rental with a unit that never comes back **can never be completed**), cancellation fees, no-show fees and automatic no-show cancellation, online payment of the balance or of charges, automatic refunds, and automatic expiry of extension requests.

**Notable inconsistencies:**
- The Terms of Service mention cancellation charges and customer liability for loss or theft. Neither exists in the software.
- The WhatsApp Flo message says "the shop then reviews it" even when bookings are confirmed by payment.
- The checkout form pre-fills the **full** deposit even when part of it was already paid online, so staff must correct the amount by hand.

---

## 2. Complete rental lifecycle flowchart

```mermaid
flowchart TD
  A[Browse equipment / packages<br/>catalogue, calendar, Flo, Event Planner] --> B[Choose period + items<br/>cart in browser session]
  B --> C[Quote: price, deposit,<br/>availability, payment preview]
  C -->|not available| W[Join waitlist] -->|auto alert when free| B
  C --> D[Submit reservation<br/>units allocated atomically]
  D --> E{Confirmation mode?}

  E -->|manual / legacy| M1[pending_confirmation<br/>hold 30 min default]
  M1 -->|STAFF approves| CONF[confirmed]
  M1 -->|STAFF rejects| REJ[rejected]
  M1 -->|nobody acts| EXP[expired - auto]

  E -->|prepaid, deposit = 0| CONF
  E -->|prepaid, tiny deposit| MA[pending: manual advance]
  MA -->|STAFF records advance + approves| CONF
  MA -->|nobody acts| EXP
  E -->|prepaid, deposit > 0| P1[pending: awaiting_payment<br/>unique amount, 40 min]
  P1 -->|customer pays NayaPay +<br/>uploads receipt| P2[verifying]
  P2 -->|email + receipt match| CONF
  P2 -->|any doubt| PR[needs_review<br/>STAFF reconciles]
  PR -->|STAFF confirms| CONF
  PR -->|hold ends| EXP
  P1 -->|no payment| EXP
  EXP -.late payment.-> REC[Reconciliation:<br/>STAFF refund or replacement booking]

  M1 & P1 & CONF -->|customer/staff cancels before start| CAN[cancelled]

  CONF -->|STAFF start preparation| PREP[preparing]
  PREP -->|STAFF mark each unit prepared| PREP
  PREP -->|STAFF mark ready| RDY[ready_for_pickup]
  RDY -->|STAFF replaces unit| PREP
  RDY -->|STAFF checkout: condition, ack,<br/>money; optional QR| ACT[active]
  CONF & PREP & RDY -->|not picked up +60 min| MP[missed_pickup flag only]

  ACT -->|end time passes, sweep| OVD[overdue]
  ACT & OVD -->|customer requests, STAFF approves| EXT[extended: endAt moves]
  EXT --> ACT
  ACT & OVD -->|STAFF records some units back| PRT[partially_returned]
  ACT & OVD & PRT -->|STAFF records all units back<br/>late fees auto-computed| AI[awaiting_inspection]
  AI -->|STAFF inspects each unit<br/>optional AI photo advice| INS{pass / fail}
  INS -->|fail| MNT[unit to maintenance<br/>STAFF completes repair later]
  INS --> CHG[STAFF charge decision<br/>damage / missing]
  CHG --> SET[STAFF settles deposit:<br/>deduct + refund, records payments]
  SET -->|STAFF complete| DONE[completed<br/>settled or outstanding]
  DONE -->|balance owed| REM[auto balance reminders]
  OVD -->|unit never returned| STUCK[NO PATH: rental cannot close]
```

**Legend:** "STAFF" = a vendor/staff action in the vendor portal. Everything else is automatic.

---

## 3. Detailed stage-by-stage explanation

Every stage below uses the same structure. "Flo" means the AI assistant. The customer version is "Ask RentFlow / Flo" and the vendor version is "Flo for Business". Flo **never** changes data itself. It can only *prepare* a confirmation card, and a person must click it.

### Stage 1 — Equipment and package discovery
- **Trigger:** The customer visits the storefront (`/equipment`, `/packages`, the home page), asks Flo, uses the Event Planner, or follows a waitlist alert.
- **Customer:** Browses, filters and opens listings. They can add items to a wishlist.
- **Staff:** Maintain listings, prices, deposits, packages, categories and units (inventory pages). Flo for Business can *prepare* listing, price, unit and package changes.
- **System:** Shows only active equipment in active categories, and packages whose components are all bookable. Shows availability signals.
- **Flo (customer):** `searchEquipment`, `listCategories`, `getEquipmentDetails`, `compareEquipment`, `searchPackages`, `findSubstitutes`, `getRentalPolicies`. Event Planner (`findEventEquipment`, `planEvent`) builds an estimate from the catalogue with budget comparison and alternatives, but reserves nothing.
- **n8n / jobs:** None (the waitlist evaluator only feeds back into this stage).
- **Status transitions:** None.
- **If nobody acts:** Nothing happens.
- **Dependencies:** Catalogue data maintained by staff.

### Stage 2 — Availability checking and date selection
- **Trigger:** The customer picks dates on the equipment/package calendar, or asks Flo `checkAvailability`.
- **Customer:** Chooses the start and end date and time.
- **Staff:** Nothing per booking. The vendor sets the turnaround buffer (default 60 min) in Operations settings.
- **System:** A monthly calendar per listing and quantity is built from the same engine that booking uses. It counts units that are `available` and not held by blocking reservations (live pending holds, confirmed, preparing, ready, out on rental), and it includes the turnaround buffer. Rules: the start must be in the future, at most 365 days ahead, and at most 90 days long.
- **Flo:** `checkAvailability`.
- **Status transitions:** None.
- **If nobody acts:** Nothing happens.

### Stage 3 — Cart, quotations and pricing
- **Trigger:** Items are added to the rental cart, or Flo is asked to quote.
- **Customer:** Builds a cart of one period plus several items and packages. The cart is stored in browser `sessionStorage` and holds no prices.
- **Staff:** None.
- **System:** `POST /quotes` re-prices on the server. Rental charge = daily periods plus extra hourly periods per unit. Deposit = the item's security deposit × quantity. Packages expand into their components. The quote carries a `quoteVersion` hash, and booking is refused with `QUOTE_CHANGED` if prices changed in between. In `prepaid` mode the quote also previews the advance: `verification: none | manual | automatic`, the minimum advance, and the hold minutes.
- **Flo:** `calculateQuote`, `prepareRentalRequest` (a confirmation card), `prepareRepeatRental`.
- **Notes:** There are no taxes, discounts, coupons or promotions. A "quotation" is never stored for later. It exists only on screen and in Flo proposals, which expire after about 10 minutes for actions.

### Stage 4 — Booking submission (cart, Flo or Event Planner)
- **Trigger:** The customer presses submit on the rental page, or clicks **Confirm** on a Flo proposal card. Event Planner plans go through the same proposal card.
- **Customer:** Must be signed in. Confirms.
- **System (one transaction):** Re-validates the period, items and price, and allocates **specific units** (all-or-nothing). Bumps revision counters to prevent concurrent double booking. Creates the reservation (`RF-XXXXXX`) in `pending_confirmation` with a hold. Writes the `reservation.created` event. Marks a matching waitlist entry fulfilled. Then applies payment terms (Stage 5).
- **Flo via WhatsApp:** Can prepare a proposal but cannot submit it. It sends a link and tells the customer to sign in on the website and confirm.
- **Notifications:** Customer "Request received" (with the payment instruction or "awaiting team"). Vendor "New request".
- **Status:** `(none) → pending_confirmation`. For zero-deposit prepaid bookings it goes straight on to `confirmed`.

### Stage 5 — Confirmation paths

#### 5a. Manual / legacy approval (`BOOKING_CONFIRMATION_MODE=manual`)
- **Trigger:** The booking is created.
- **Customer:** Waits.
- **Staff:** Opens the reservation and presses **Approve** (optional note) or **Reject** (reason) **before the hold expires (default 30 minutes, `RESERVATION_HOLD_MINUTES`)**. Flo for Business can prepare an approve/reject card (`prepareRentalDecision`).
- **System:** On approval, re-checks that the units are still in service and that nothing clashes. Snapshots the late-fee and turnaround policy onto the booking.
- **If nobody acts:** The expiry sweep (every 60 s) moves it to `expired`, releases the units and sends the customer "Request expired". **The customer must start again.**
- **Status:** `pending_confirmation → confirmed | rejected | expired`.

#### 5b. Prepaid — automatic NayaPay advance (`prepaid`, deposit large enough)
- **Advance amount:** ⌈deposit × 50 %⌉ + a **unique top-up of Rs 1–99**, so each open payment has a distinct amount. **Only the deposit counts. The rental charge is never part of the advance.** The amount is locked, and stays reserved for 24 h after the intent closes, so a late payment cannot match a newer booking.
- **Window:** 40 minutes (`PAYMENT_HOLD_MINUTES`). The booking hold equals this window.
- **Customer must:** (1) Send the **exact** amount by NayaPay to the shown payee in one transfer, and (2) **upload the receipt screenshot** on `/checkout/RF-…`. Up to 3 receipts are allowed. The customer may correct the extracted fields, but corrections never count as proof.
- **System:**
  1. n8n workflow **05** polls Gmail **every minute** for NayaPay notification emails and posts them to `/integrations/payments/nayapay/emails`.
  2. RentFlow records every email (`PaymentEmail`). Authenticated, parsed incoming transfers become `IncomingPayment: received`.
  3. Gemini reads the uploaded receipt in the background (amount, sender, institution, time, status, payee).
  4. The deterministic matcher pairs the email with the payment intent. It needs: an authenticated email, no service fee, PKR, the exact amount, a transaction time inside the window, the correct payee title, no competing payment of the same amount, exactly one candidate booking, and a **completed receipt reading that agrees** on amount, sender name, institution, time (±10 min), success status, payee and account.
  5. On a match, **one transaction**: payment `matched` → intent `confirmed` → reservation `confirmed` (re-checks hold and units) → ledger `deposit_collected` → `payment.verified` event (the vendor is notified and a receipt document is issued).
- **Grace:** If a receipt was uploaded before expiry and verification is still pending within 3 minutes of expiry, the window is extended **once** by 15 minutes.
- **Recovery sweep (every 30 s):** Re-reads stuck receipt readings, retries matching for payments received within the last 7 days, and sends a payment to review after 10 matching errors.
- **Flo:** Cannot confirm or reconcile prepaid bookings. They are refused by design.
- **If nobody acts:** With no payment, the booking `expires` and the intent `expired`. **If the customer paid but never uploaded a receipt**, the matcher keeps waiting (`waiting_for_receipt`). When the hold ends, the booking expires and the payment goes to reconciliation as a late payment.
- **Status:** Reservation `pending_confirmation → confirmed | expired | cancelled`. Intent `awaiting_payment → verifying → confirmed | needs_review | expired | cancelled`.

#### 5c. Prepaid — zero deposit
Confirmed automatically in the creation transaction (`confirmedVia: zero_deposit`). No staff action.

#### 5d. Prepaid — "manual advance" (deposit too small for a unique amount)
- If the deposit leaves no room for a Rs 1 top-up, the booking becomes `payment.mode = manual`.
- **Staff must** record the advance received (amount ≥ base advance, method cash/bank/card/wallet/other, and a reference unless cash) **and** approve before the hold expires. NayaPay is deliberately not accepted as a typed-in method.
- If nobody acts, it expires.

### Stage 6 — Payment exceptions and reconciliation
- **Trigger:** The matcher or the email intake sends a payment to `needs_review`. Reason codes include: unauthenticated email, service fee, wrong amount, paid before or after the window, ambiguous time in the last minute, multiple payments, payee mismatch, receipt mismatch or unreadable, duplicate receipt, no or multiple candidate bookings, hold expired, booking closed, matching failed, and unrecognised email format.
- **Staff (vendor Payments page `/vendor/payments`, case page `/vendor/payments/:caseId`):** Opens the case, compares the email against the booking against the receipt side by side, and picks one action. **Each action needs a written reason (≥ 5 characters).**
  - **Confirm**: apply a verified payment to a live pending booking. This reuses the confirmation transaction.
  - **Replacement booking**: for an expired or cancelled booking. Creates a new booking at **current prices** with fresh availability and confirms it with the late payment.
  - **Request correction**: asks the customer for clearer receipt details (at most 3 times). The customer is notified.
  - **Mark refund due**: the customer is notified "will be refunded".
  - **Record refund**: staff type the amount, date, method and refund reference after **sending the money outside RentFlow**. Optional proof upload. The customer is notified.
  - **Set aside** (duplicate / not a rental payment / other), or **Reopen**.
- **System assistance:** Overview counts, "holds ending soon" warnings (bookings under review whose hold ends within 15 minutes), and "deposits to return" on cancelled prepaid bookings.
- **If nobody acts:** The booking expires while under review (**holds are never extended automatically for reviews**). The money then needs a refund or a replacement booking. The case stays open indefinitely.
- **Flo:** None for reconciliation.

### Stage 7 — Equipment allocation and preparation
- **Allocation:** Automatic at booking. Specific units are chosen from free units in id order. **No staff choice.**
- **Trigger for preparation:** The booking is confirmed. A pickup reminder (24 h before) also alerts the vendor "Prepare RF-… — preparation has not started" if the status is still `confirmed`.
- **Staff (reservation detail page `/vendor/reservations/:id`):**
  1. **Start preparation** (`confirmed → preparing`).
  2. Physically pull each unit, check it and its accessories, then **Mark prepared** per unit (notes, verified accessories) or **Mark all as prepared**. Units in maintenance, retired, out or awaiting inspection are refused or skipped.
  3. **Mark ready** (`preparing → ready_for_pickup`) once every unit is prepared and still in service.
  4. If a unit is unavailable: **Replace unit**. The system lists free units of the same equipment, staff pick one with a reason, and a ready booking falls back to `preparing`.
- **System:** "Needs attention" flags when an allocated unit enters maintenance (`unit_unavailable`), when an overdue rental threatens a later booking of the same unit (`late_return_risk`), or when a legacy back-to-back booking leaves less than the buffer (`turnaround_risk`). Flags never change a booking. They resolve when the conflict is gone.
- **Flo for Business:** `preparePreparation` can start preparation and mark units prepared in one confirmed card. **It cannot mark the booking ready.** `preparationStatus` is read-only.
- **Customer notification:** "Ready for pickup" when it is marked ready.
- **If nobody acts:** The booking stays `confirmed` or `preparing`. Checkout is impossible until it is ready. At start + 60 min a `missed_pickup` flag and a vendor alert are raised. **Nothing is cancelled and the units stay blocked until the period ends.**

### Stage 8 — Customer identity and documentation
**Not implemented.** There is no identity capture, CNIC/ID upload, verification step, signed agreement or rental contract. The pickup reminder text says "Please bring your ID". Flo is instructed never to ask for CNIC numbers. Any ID check is entirely off-system, and no record is kept.

### Stage 9 — Pickup, delivery and handover
- **Delivery: not implemented.** There is no address, delivery fee, courier, slot or route. Every rental is a shop pickup and shop return.
- **Trigger:** The customer arrives while the booking is `ready_for_pickup`. Checkout is allowed from 2 h before the start, and only if no other booking needs the units before then.
- **Customer:** Optionally generates a **handover pass** (QR plus an 8-character code, valid 15 minutes, single use, locked after 5 wrong codes) on their reservation page. They inspect the equipment.
- **Staff (Checkout panel):**
  1. Optionally scan the QR or enter the code (`/vendor/handover/verify`).
  2. For **every** unit, record the condition grade (default "good"), condition notes and the accessories handed over (pre-filled from preparation).
  3. Optionally upload checkout photos per unit (evidence, needed later for AI inspection).
  4. Record money collected: **Payment** (rental charge, method, reference) and **Deposit** (pre-filled with the **full** deposit, even if part was paid online; the server rejects anything above the remainder).
  5. Tick "The customer checked the equipment and accepts its recorded condition", then **Complete checkout**.
- **System (one transaction):** Moves units to `checked_out` with custody, posts the agreed `rental_charge` to the ledger, records the payment and deposit, consumes the handover credential, sets status `active`, and fires the `rental.checked_out` event. The customer gets a "Picked up" message and an **invoice** document is issued.
- **Flo:** None. `manualWorkflow` points staff to the page.
- **If nobody acts:** See the missed pickup flag in Stage 7.
- **Status:** `ready_for_pickup → active`. Allocation `prepared → checked_out`. Unit `in_stock → checked_out`.

### Stage 10 — Outstanding balance collection
- **Before or at checkout:** The rental charge is not in the advance. It is collected **in person** and recorded by staff at checkout or later in **Finance** ("Record a payment or adjustment"). Staff can also record payments before checkout.
- **Online balance payment: not implemented.** A NayaPay transfer for a balance has no payment intent. It arrives in reconciliation as `no_matching_booking`, cannot be applied there (it only applies to pending bookings), and must be **set aside** there **and** recorded again by hand in Finance as a `rental_payment` with method `nayapay`. That is double entry.
- **After completion:** If closed with a balance, the customer gets a `payment_reminder` every 24 h (`settlementRepeatHours`). Staff can trigger one manually (Flo `prepareReminder`). There is no escalation and no end to the repetition.
- **Flo for Business:** `preparePaymentRecord` can prepare a `rental_payment` or `deposit_collected` record that staff confirm.

### Stage 11 — Active rental monitoring
- **System:** Return reminder 24 h before the end (suppressed if checkout or an extension message already told the customer). Overdue detection (Stage 13). Dashboard queues: preparation, pickup, returns, overdue, inspection, attention, settlement. Daily AI briefing (when enabled). Timeline view per rental.
- **Staff:** Monitor the dashboard queues. There is no live tracking (none is expected for pickup rentals).
- **Customer:** Sees status, the ledger (`CustomerFinance`), documents and a timeline. Can message the shop.

### Stage 12 — Extensions and cancellations

**Extensions**
- **Trigger:** The customer requests an extension on the reservation page (`active` or `partially_returned` only), or via a Flo `prepareRentalAction` card. Direct customer extension is disabled (`410 EXTENSION_REQUEST_REQUIRED`).
- **Staff:** Open the extension request queue, then **Approve** or **Reject** (with reason). Flo for Business offers `prepareExtensionDecision`. Staff can also extend directly ("Extend rental"), including overdue rentals.
- **System:** Re-quotes at approval time. Extension rent = price(new total) − price(current total) from the original price snapshot. For overdue rentals the elapsed overdue time is charged as **late fees only**, and rent restarts from the approval time. Checks for conflicts with later bookings of the same units (including the buffer). If the terms changed since the request, the request goes to `awaiting_customer` and the **customer must accept** the revised terms. It posts `extension_charge` and late fees, issues an **extension invoice**, and the customer gets "Extended".
- **If nobody acts:** The request stays `pending` **indefinitely**. It moves to `expired` only when someone next tries to act on it after it became impossible (lazy expiry). Meanwhile the rental runs past its end and becomes overdue, with late fees.
- **Request status:** `pending → approved | awaiting_customer → approved | rejected | withdrawn | expired`.

**Cancellations**
- **Customer:** Can cancel online only **before the start time** and only while `pending_confirmation`, `confirmed`, `preparing` or `ready_for_pickup`. A prepaid booking cannot be cancelled by the customer while its payment is `verifying` ("Contact the shop").
- **Staff:** Can cancel any pre-checkout booking with a reason, until the period ends.
- **System:** Releases the units and closes the payment intent. The customer gets "Cancelled".
- **Money:** **Not automatic.** A verified advance on a cancelled booking stays as a held deposit and appears in "deposits to return". Staff must record a `deposit_refund` in Finance and send the money themselves.
- **Cancellation fees: not implemented**, although the Terms say "Any cancellation charges that apply will be shown".
- **After checkout:** Cancellation is impossible. The rental can only end through a return.

### Stage 13 — Overdue rentals
- **Trigger:** `endAt` passes while units are still checked out.
- **System:** Reads show "overdue" immediately (computed from timestamps). The operations sweep (every 60 s) persists `overdue` and stamps `overdueSince` per unit. The customer gets an overdue notice and the vendor gets "Overdue". The customer then gets another overdue reminder every 24 h. Finance shows an **estimated** late fee (not posted). A `late_return_risk` flag is raised on any upcoming booking that needs the same unit within buffer + 24 h.
- **Late fee formula:** billable = overdue time − grace (default 30 min), rounded **up** to whole hours, × hourly fee per unit (default Rs 100). It is calculated per unit and **posted only at return** (or when staff extend an overdue rental).
- **Staff:** Must contact the customer (off-system or through Messages), decide on an extension, and resolve the conflicts with upcoming bookings (replace units, or cancel or contact the next customer).
- **If nobody acts:** Reminders continue every 24 h without limit. The estimated fee grows with **no cap**. There is no escalation, no automatic deduction from the deposit and no "lost" status.
- **Status:** `active/partially_returned → overdue`. It returns to `active` only if an extension moves `endAt` into the future.

### Stage 14 — Equipment return
- **Trigger:** The customer brings units back.
- **Customer:** Optionally shows a **return** handover pass (QR/code).
- **Staff (Return panel):** Select the returned units (a partial return is allowed). For each unit, record the accessories returned (pre-filled from checkout), issues the customer reported, and notes. Optionally upload return photos. Then **Record return**.
- **System:** Return time = server clock. **Missing accessories are worked out automatically** (handed out minus returned). The late fee per unit is finalised and posted. Units move to `awaiting_inspection` (unbookable until inspected). The status is re-derived: `partially_returned` or `awaiting_inspection`. Flags caused by this rental are refreshed. The customer gets a "Returned / Partial return" message, and a billing adjustment document is issued for late fees.
- **Flo:** None.

### Stage 15 — Condition inspection and damage assessment
- **Trigger:** A unit is in `returned` state (the "inspection" queue).
- **Staff (Inspection form per unit):** Grade (new → poor), checklist, damage description, fault description, notes, result **pass/fail**, recommended action (none/clean/repair/replace part/retire). Optionally upload inspection photos.
- **AI-assisted inspection (optional, advisory):** With checkout ("before") and return/inspection ("after") photos, staff can request a Gemini analysis. It returns *possible* findings (scratch, dent, crack, missing component, lens or connector damage, other) with certainty levels and a verification checklist. Staff must **accept, edit or dismiss** each finding and **still fill in the normal inspection form**. The analysis changes no records.
- **System:** **Pass** → the unit returns to `in_stock`, and its grade is updated. **Fail** → the unit is put on maintenance with a maintenance record created automatically, upcoming bookings holding the unit are flagged `unit_unavailable`, and the vendor gets an "Inspection failed" alert. Allocation → `inspected`. Customers are **not** told about the inspection result.
- **Flo:** None.

### Stage 16 — Missing equipment and penalties
- **Missing accessories:** Detected automatically at return. They drive a required charge decision.
- **Damage or missing-accessory charges:** For each inspection with findings (fail, missing accessories, or a damage description), staff **must** record a decision. Either **Charged**, with an amount typed by staff and a reason (there is no price list, replacement value or suggested amount in the system), or **Not charged** with a reason. Charged amounts are posted as `damage_charge` and `missing_accessory_charge`, the customer gets "Additional charges", and a billing adjustment document is issued.
- **Missing or unreturned whole units: not implemented.** There is no "lost", "stolen" or "written off" state, no replacement-cost field, no conversion of a long overdue into a loss, and no way to complete a rental while a unit is still `checked_out`. **Such a rental stays `overdue` forever, keeps sending reminders, and keeps the unit in custody.** Staff's only workaround would be recording a fake return, which corrupts the inventory and inspection data.
- **No-show penalties: not implemented.**

### Stage 17 — Security deposit deductions and refunds
- **System computes:** deposit held = collected − deducted − refunded, and balance = charges − payments. Completion is blocked while any deposit is still held.
- **Staff (Finance panel):**
  1. **Deposit deduction**: allowed up to min(held, balance owed). Staff type the amount.
  2. **Deposit refund**: up to the amount held. Staff choose the method and reference **after paying the customer outside RentFlow** (cash, bank, wallet). There is no NayaPay payout integration.
  3. **Refund** of an overpayment, and **adjustment** charges or credits (with reason).
- **System:** When the held deposit reaches 0, the customer gets a "Deposit settled" message and a **deposit refund receipt** is issued.
- **Vendor reminder:** "Settlement due" every 24 h after the last return while everything is inspected but the rental is not completed.
- **If nobody acts:** The rental sits in `awaiting_inspection` (settlement queue) with vendor reminders every 24 h. The customer's deposit is never returned.

### Stage 18 — Financial settlement and completion
- **Trigger:** All units inspected (the "settlement" queue).
- **Staff:** **Complete rental**. The server refuses while: any unit is uninspected, a late fee is not final, a charge decision is pending, any deposit is held, or the customer has overpaid (a refund must be recorded first). If a balance is owed, staff must tick "acknowledge outstanding" and add a note.
- **System:** `awaiting_inspection → completed`. `completion.financialStatus = settled | outstanding`. The customer gets "Rental completed". Outstanding balances trigger customer reminders every 24 h.
- **After completion:** The ledger is closed. No payments can be recorded for a `completed` rental (`FINANCE_CLOSED`). **A customer who pays an outstanding balance after closure cannot have it recorded.** This conflicts with the automatic balance reminders.
- **Flo:** None. Read-only `rentalFinancials`.

### Stage 19 — Customer communication, receipts and documentation
- **Notifications:** 30+ templates. In-app is always on. Email and WhatsApp depend on provider configuration and on customer consent and preferences. WhatsApp needs opt-in and a verified phone. Quiet hours apply. Documents are email-only.
- **Documents (automatic, PDF, immutable snapshot, numbered per type and year):** invoice (at checkout), extension invoice, billing adjustment (late fees, damage, missing items, manual adjustments), receipt (per payment and per deposit received), deposit refund receipt. They are marked "not tax invoices". Generation is triggered by ledger-affecting events in the automation worker.
- **Messaging:** Customer ↔ shop message threads. Unread messages trigger a delayed email to the customer.
- **Reviews:** Verified reviews after rentals. Staff reply manually or with a Flo `prepareReviewReply` card. There is no automatic review request after completion (not found).
- **Rental agreement or contract: not implemented.**

---

## 4. Reservation state-transition map

### 4.1 Reservation status (`Reservation.status`)

Source: `backend/src/modules/reservations/reservation.model.js` (`RESERVATION_TRANSITIONS`). Statuses after checkout are **derived from the unit allocations** (`operations/lifecycle.js`).

```mermaid
stateDiagram-v2
  [*] --> pending_confirmation: customer submits (or staff replacement)
  pending_confirmation --> confirmed: STAFF approve | AUTO payment verified | AUTO zero deposit | STAFF reconciliation
  pending_confirmation --> rejected: STAFF reject (non-prepaid only)
  pending_confirmation --> cancelled: customer or STAFF
  pending_confirmation --> expired: AUTO hold passed (60 s sweep)
  confirmed --> preparing: STAFF start prep (or Flo card)
  confirmed --> cancelled: customer (before start) or STAFF
  preparing --> ready_for_pickup: STAFF mark ready
  preparing --> cancelled
  ready_for_pickup --> active: STAFF checkout
  ready_for_pickup --> preparing: STAFF replaces a unit
  ready_for_pickup --> cancelled
  active --> overdue: AUTO end passed (60 s sweep)
  active --> partially_returned: STAFF partial return
  active --> awaiting_inspection: STAFF full return
  overdue --> active: STAFF extension
  overdue --> partially_returned: STAFF partial return
  overdue --> awaiting_inspection: STAFF full return
  partially_returned --> overdue: AUTO
  partially_returned --> active: extension
  partially_returned --> awaiting_inspection: STAFF last units returned
  awaiting_inspection --> completed: STAFF complete (all inspected + deposit settled)
  completed --> [*]
  rejected --> [*]
  cancelled --> [*]
  expired --> [*]
```

| From | To | Actor | Automatic? |
|---|---|---|---|
| — | pending_confirmation | Customer (or staff replacement) | Customer action |
| pending_confirmation | confirmed | Staff (manual / manual-advance) · System (payment verified, zero deposit) · Staff (reconciliation) | Depends on mode |
| pending_confirmation | rejected | Staff (non-prepaid only) | No |
| pending_confirmation | expired | System | **Yes** |
| any pre-checkout | cancelled | Customer (before start) / Staff (before end) | No |
| confirmed | preparing | Staff / Flo card | No |
| preparing | ready_for_pickup | Staff | No |
| ready_for_pickup | preparing | Staff (unit replacement) | No |
| ready_for_pickup | active | Staff (checkout) | No |
| active / partially_returned | overdue | System | **Yes** |
| overdue | active | Staff (extension approval) | No |
| active / overdue | partially_returned / awaiting_inspection | Staff (return) | No |
| awaiting_inspection | completed | Staff | No |

**Effective status:** Every read uses `effectiveStatus()`, so a pending booking whose hold has passed *shows* as `expired`, and a rental past its end *shows* as `overdue`, even before the sweep writes it.

### 4.2 Unit allocation state (per unit inside a reservation)
`allocated → prepared` (staff) `→ checked_out` (staff checkout) `→ returned` (staff return) `→ inspected` (staff inspection). Replacing a unit resets it to `allocated`.

### 4.3 Equipment unit
- Operational `status`: `available ⇄ maintenance → retired` (retired is final).
- Physical `physicalState`: `in_stock → checked_out → awaiting_inspection → in_stock`.
- A failed inspection opens maintenance automatically. Staff must **complete** maintenance (restored / kept out of service) to return the unit to `available`.
- Maintenance record: `open → in_progress → completed`.

### 4.4 Payment intent (prepaid advance)
`awaiting_payment → verifying` (receipt uploaded) `→ confirmed` (auto or staff). `→ needs_review` (auto) `→ confirmed | closed | cancelled | verifying` (staff correction request). `awaiting_payment | verifying → expired | cancelled` (with the booking). `expired | cancelled → needs_review` (a late payment arrives).

### 4.5 Incoming payment (money in the NayaPay account)
`received → matched` (auto) `| needs_review` (auto) `| ignored | refund_due` (staff). `needs_review → matched | ignored | refund_due` (staff). `refund_due → refunded` (staff, after sending the money). `ignored | refund_due → needs_review` (staff reopen).

### 4.6 Extension request
`pending → approved` (staff, same terms) `| awaiting_customer` (staff approve, terms changed) `→ approved` (customer accepts). `→ rejected | withdrawn | expired` (lazy).

### 4.7 Handover credential
`active → used` (consumed in checkout/return) `| superseded` (regenerated) `| locked` (5 wrong codes). Expires after 15 minutes.

---

## 5. Manual operations inventory

**Column key.** **Type:** P = physical, D = data entry, V = verification, C = communication, F = financial decision, A = approval. **Blocks?** = does the next stage wait for it. **Data exists?** = could existing system data support automating it. **Human truly needed?** = genuinely requires judgment or physical presence.

| # | Task & purpose | Who | When / frequency | Exact steps today | Interface | Type | Blocks? | Data exists? | Human truly needed? |
|---|---|---|---|---|---|---|---|---|---|
| M1 | **Approve / reject booking** (manual mode) | Staff | Every booking, within 30 min hold | Open reservation → Approve (note) or Reject (reason) | `/vendor/reservations/:id`; Flo card | A | **Yes**. Expires if missed | Yes: availability and allocation already validated at creation | **No** for routine bookings. Only for a policy or customer-risk judgment, which no rules capture |
| M2 | **Record manual advance + approve** (tiny-deposit prepaid) | Staff | Rare (deposit < base + Rs 1) | Verify money off-system → enter amount, method, reference → Approve | Reservation page | V, D, A | **Yes** | Partial | Verification yes, unless the payment arrives via NayaPay (then the system could match) |
| M3 | **Resolve payment review cases** | Staff | Every exception (wrong amount, late, missing receipt, duplicates, unmatched) | Open case → compare email/booking/receipt → choose confirm / replacement / correction / refund due / set aside, + reason ≥ 5 chars | `/vendor/payments/:caseId` | V, F, C | **Yes**. Booking expires during review | Yes: email, intent, receipt reading, reason codes all stored | Partly. Some codes (`waiting_for_receipt` with a valid authenticated email, `hold_expired` with exact amount) are mechanical. Fraud or mismatch needs judgment |
| M4 | **Send refunds of unusable payments** | Staff | Every refund-due case | Send money via bank or NayaPay app → Record refund (amount, date, method, reference) → optional proof upload | Payment case page | P (bank app), D, F | No (closes the case) | Amount yes; payout channel no | The decision may be mechanical. Executing the transfer is off-system |
| M5 | **Create replacement booking for late payment** | Staff | Each late payment where the customer still wants the booking | Case → Replacement (optional new dates) + reason | Payment case page | A, D | — | Yes | Mostly a customer-preference question (does the customer still want it?) |
| M6 | **Request receipt correction** | Staff | Unclear receipts | Write message to customer (max 3) | Payment case page | C | Yes (waits on customer) | Yes | Judgment on what is unclear |
| M7 | **Start preparation** | Staff | Every booking | Click Start preparation | Reservation page; Flo card | D | **Yes** | Yes | **No**. Pure status click |
| M8 | **Prepare each unit** | Staff | Every unit of every booking | Pull unit from shelf, check, verify accessories → Mark prepared (notes/accessories) or Mark all | Reservation page; Flo card | **P**, V, D | **Yes** | Accessory list partially (from listing/unit) | **Physical check yes**. The recording could be one action |
| M9 | **Mark ready for pickup** | Staff | Every booking | Click Mark ready | Reservation page | D | **Yes** (checkout requires it) | Yes: all units prepared is known | **No**. The system already knows when all units are prepared |
| M10 | **Replace unavailable unit** | Staff | When attention flag `unit_unavailable` appears | Open replacement list → choose unit + reason | Reservation page | D, A | Yes (ready blocked) | Yes: free units of same equipment computed | Usually no. Any free unit of the same equipment is equivalent unless condition matters |
| M11 | **Resolve late-return / turnaround risk** | Staff | When flags appear | Investigate; replace units, contact customers, or cancel | Dashboard "attention" queue | V, C, A | Potentially | Yes | Partly. Replacement could be suggested or automatic. Customer contact needs a human |
| M12 | **Handle missed pickup** | Staff | Each no-show (flag at start+60 min) | Contact customer; decide cancel or wait; cancel manually | Dashboard; reservation page | C, A | Units stay blocked | Yes | Decision is policy. No no-show policy exists in the system |
| M13 | **Verify identity / ID** | Staff | Every pickup (implied by reminder) | Look at ID off-system; nothing recorded | None | P, V | Informally | No | Yes (physical), but there is **no record at all** |
| M14 | **Verify handover QR/code** | Staff | Optional each pickup/return | Scan QR or type code | Handover verify | V | No (optional) | Yes | Scanning is physical; it is optional |
| M15 | **Checkout: record condition per unit** | Staff | Every unit at pickup | Choose grade, notes, accessories per unit | Checkout panel | P, V, D | **Yes** | Accessories pre-filled from preparation; grade defaults "good" | Physical inspection yes; data mostly a copy of the preparation step |
| M16 | **Checkout: upload evidence photos** | Staff | Optional per unit | Upload images | Reservation unit evidence | P, D | No (needed for AI inspection later) | — | Yes (taking photos) |
| M17 | **Checkout: collect rental charge + remaining deposit and record it** | Staff | Every checkout | Take cash/transfer → type amounts, method, reference. **Correct the pre-filled full deposit if an advance was paid** | Checkout panel / Finance | P, F, D | No (checkout proceeds without payment) | Yes: balance and deposit remaining are computed | Taking cash is physical. The amounts are known to the system, yet staff type them |
| M18 | **Customer acknowledgement tick** | Staff (on behalf of customer) | Every checkout | Tick the checkbox | Checkout panel | V | **Yes** (button disabled) | — | Yes, but the customer never confirms anything themselves |
| M19 | **Record later payments** | Staff | Any payment after checkout | Finance → Record payment (type, amount, method, reference) | Finance panel; Flo card | D, F | Completion requires a settled balance or an acknowledgement | Partial. NayaPay balance payments are already in the system as incoming payments | Cash yes. NayaPay transfers duplicate data already ingested |
| M20 | **Set aside NayaPay balance payments in reconciliation + re-enter in Finance** | Staff | Every NayaPay payment that is not an advance | Case → Set aside (other) + reason; then Finance → record rental_payment (nayapay) | Payments + Finance | D (duplicate) | No | **Yes**: the email already carries amount, time, sender | **No**. Pure duplicate entry |
| M21 | **Decide extension requests** | Staff | Each request | Review quote/conflicts → Approve / Reject (reason) | Extension request queue; Flo card | A | Rental keeps running; becomes overdue | Yes: quote and conflict check are computed | Only when conflicts exist or for policy. Conflict-free requests are mechanical |
| M22 | **Extend rental directly** | Staff | On customer phone call etc. | Extend rental form → new end → quote → confirm | Reservation page | D | — | Yes | Mostly no |
| M23 | **Chase overdue customers** | Staff | Each overdue rental | Contact customer off-system / messages | Messages; phone | C | Yes (return) | Automatic reminders exist | Escalation needs a human |
| M24 | **Record return** | Staff | Every return (full or partial) | Select units; per unit accessories returned, issues, notes → Record return | Return panel | P, D | **Yes** | Accessories pre-filled from checkout | Physical receipt yes; data mostly a copy |
| M25 | **Inspect each unit** | Staff | Every returned unit | Fill grade, checklist, descriptions, pass/fail, action → Record inspection | Inspection form | **P**, V, D | **Yes** | AI analysis can pre-suggest; outgoing condition known | **Yes**. Physical verification is genuinely needed |
| M26 | **Run and review AI inspection analysis** | Staff | Optional per unit | Request analysis → accept/edit/dismiss each finding → still fill form | Inspection analysis panel | V | No | Yes (photos) | Review yes; findings are not copied into the form automatically |
| M27 | **Charge decision for damage / missing accessories** | Staff | Every inspection with findings | Choose charged/not charged; **type amount**; reason | Finance / inspection | F, A | **Yes** (completion) | Missing accessories known; **no prices for accessories/damage exist** | Damage valuation yes; missing-accessory pricing could be rule-based if prices existed |
| M28 | **Deduct deposit for charges** | Staff | Every rental with charges and a held deposit | Finance → Deposit deduction, type amount (≤ min(held, owed)) | Finance panel | F, D | **Yes** (completion) | **Yes**: the maximum is computed by the server | **No**. Arithmetic already known |
| M29 | **Refund remaining deposit** | Staff | Every rental with a deposit (most) | Pay customer off-system → Finance → Deposit refund (amount, method, reference) | Finance panel | P/F, D | **Yes** (completion) | Amount known; payout not integrated | The transfer is off-system; the amount is mechanical |
| M30 | **Refund overpayment** | Staff | When balance < 0 | Pay off-system → Finance → Refund | Finance panel | P/F, D | **Yes** | Yes | Execution only |
| M31 | **Complete rental** | Staff | Every rental | Click Complete (note / acknowledge outstanding) | Reservation page | A | Closes lifecycle | Yes: every precondition is checked by the server | **No** when settled. Yes if writing off a balance |
| M32 | **Refund deposits on cancelled prepaid bookings** | Staff | Each cancellation after a verified advance | Find in "deposits to return" → Finance → deposit refund → send money | Payments overview + Finance | F, D | — (customer waits) | Yes | No for the decision; execution is off-system |
| M33 | **Cancel bookings** (staff) | Staff | As needed | Cancel + reason | Reservation page | A, C | — | — | Yes (policy) |
| M34 | **Complete maintenance** | Staff | Every failed inspection / fault | Start → notes → Complete (restored / kept out) | `/vendor/maintenance` | P, D | Unit unavailable until done | — | Repair is physical |
| M35 | **Retry / resolve uncertain notification jobs** | Staff | When a provider send is uncertain or failed | Automation page → Retry or Resolve | `/vendor/automation` | V | No | Yes | Partly. Retrying is deliberately manual to avoid duplicates |
| M36 | **Send manual reminders** | Staff | Ad hoc | Flo `prepareReminder` card | Flo | C | No | Yes | No (scheduler already sends) |
| M37 | **Maintain catalogue, prices, deposits, units, packages** | Staff | Ongoing | Inventory pages / Flo cards | Inventory | D | Prerequisite | — | Yes (business decisions) |
| M38 | **Configure policies** (buffer, late fee, reminders) | Staff | Occasional | Settings pages | Settings / Automation | D | — | — | Yes |
| M39 | **Handle write-off of a never-returned unit** | Staff | Rare | **No supported procedure** | None | — | Rental can never complete | — | Yes, but the software has no path |
| M40 | **Physically hand over / receive equipment** | Staff + customer | Every rental | At shop counter | — | P | Yes | — | **Unavoidable** |

### Unavoidable physical tasks vs unnecessary manual software steps

**Unavoidable (physical or real judgment):** pulling and checking units (M8), the physical handover and receipt (M40), checking condition at checkout and return (M15/M24 *observation*), the physical inspection (M25), valuing damage (M27 damage part), repair work (M34), handling cash, verifying ID physically (M13), and fraud or ambiguity judgment in payment review (part of M3). Any payout transfer (M4/M29/M30/M32) stays manual while there is no payout integration.

**Software steps that need manual intervention today although the system already has the data:**
- M1 routine approvals (manual mode).
- M7 start preparation and M9 mark ready. Pure status clicks whose conditions the system can evaluate.
- M10 choosing a replacement unit (free units are already computed).
- M17 retyping known balance and deposit amounts. The deposit pre-fill is wrong when an advance exists.
- M19/M20 entering NayaPay balance payments that were already ingested from email (double entry).
- M21 conflict-free extension approvals (the quote and conflict check are already computed).
- M28 deposit deduction arithmetic, M29/M30 refund amounts (computed), and M31 completion clicks when all checks pass.
- M3 for purely mechanical review codes (a valid email with a missing receipt upload; the hold expiring during a review the system created).
- M15/M24 re-entering accessory lists already captured at preparation or checkout (pre-filled, but each must be re-confirmed per unit).

---

## 6. Existing automation inventory

**Classification:** **Fully automatic** = no person involved. **Needs staff confirmation** = the system prepares, a person clicks. **Assists manual process** = information or suggestions only.

| Automation | What it does | Trigger / schedule | Classification | Notes / verification |
|---|---|---|---|---|
| Availability engine | Free units per period with turnaround buffer; calendars | On request | Fully automatic | Implemented |
| Quote / pricing | Daily + hourly pricing, deposits, packages, quote version | On request | Fully automatic | No taxes or discounts |
| Unit allocation | Picks specific units at booking, all-or-nothing, concurrency-safe | Booking transaction | Fully automatic | Requires a MongoDB replica set (production refuses to start without one) |
| Hold expiry | `pending_confirmation → expired`, releases units, closes intent, notifies | In-process sweep every 60 s (`RESERVATION_SWEEP_SECONDS`) | Fully automatic | Implemented |
| Zero-deposit confirmation | Confirms instantly | At creation (prepaid mode) | Fully automatic | Only in `prepaid` mode |
| Unique-amount advance | Base advance + unique Rs 1–99 top-up, amount lock and 24 h cooldown | At creation | Fully automatic | Prepaid mode |
| NayaPay email intake | Gmail polled, emails forwarded with headers, authentication verdict, parsed, stored | n8n workflow 05, every 1 min | Fully automatic | Exported with `active:false`; live status **unverified**. Depends on the Gmail credential in n8n |
| Receipt reading | Gemini extracts receipt fields; deterministic normalisation and comparison | After customer upload; retried by sweep | Fully automatic (evidence only) | Rate limited (3/min, 15/day per customer by default) |
| Payment matching + auto-confirmation | Deterministic rules → confirm booking + post deposit + receipt + vendor alert | On email ingest, on receipt read, sweep every 30 s | Fully automatic | Can be paused (`PAYMENT_AUTO_CONFIRM_PAUSED`). Requires the customer's receipt upload |
| Payment grace | One 15-min extension when verification is pending near expiry | Payment sweep | Fully automatic | — |
| Payment recovery | Re-match received payments (7 days), re-read stuck receipts, send to review after 10 errors | Payment sweep every 30 s | Fully automatic | — |
| Payment exception routing | Sends doubtful payments to `needs_review` with reason codes | Matcher | Assists manual process | Resolution is manual (M3) |
| Reconciliation workspace | Side-by-side comparison, eligibility checks, hold warnings, deposits to return | On page view | Assists manual process | All actions manual with a reason |
| Overdue detection | Persists `overdue`, stamps `overdueSince`, notifies customer and vendor | Operations sweep every 60 s | Fully automatic | Status is also derived at read time |
| Late-return risk flags | Flags upcoming bookings threatened by an overdue unit (buffer + 24 h) | Operations sweep | Assists manual process | Never changes bookings |
| Turnaround risk flags | Flags back-to-back bookings shorter than the buffer (14-day horizon) | Operations sweep | Assists manual process | — |
| Unit-unavailable flags | Flags bookings holding a unit that entered maintenance | On maintenance open | Assists manual process | Staff must replace the unit |
| Missed-pickup flag | Flag + vendor alert at start + 60 min (configurable) | Operations sweep | Assists manual process | No cancellation, no fee |
| Late-fee calculation | Deductible grace, hourly rounding up, per unit; posted at return | At return / overdue extension | Fully automatic | Estimate shown while overdue |
| Missing-accessory detection | Handed out − returned | At return | Fully automatic | Charging is manual |
| Rental status derivation | active / partially_returned / overdue / awaiting_inspection from allocations | Every write and read | Fully automatic | — |
| Inspection fail → maintenance | Opens a maintenance record, takes the unit out of service, flags affected bookings | On failed inspection | Fully automatic (consequence of a manual inspection) | — |
| AI-assisted inspection | Gemini compares before/after photos, suggests possible findings | Staff request | Assists manual process | Advisory only; nothing is copied into the form |
| Maintenance intelligence | Rule-based indicators per unit (not predictive) | On page view | Assists manual process | Never takes units out of service |
| Financial ledger + summaries | Charges, payments, deposit held, balance, expected balance | Always | Fully automatic (calculation) | Recording of entries is mostly manual |
| Completion guard | Blocks completion until all conditions hold | On complete | Fully automatic (validation) | Completion itself is manual |
| Document generation | Invoice, extension invoice, billing adjustment, receipt, deposit refund receipt (PDF, numbered, immutable) | Automation worker on ledger events | Fully automatic | Email-only delivery. Production delivery unverified |
| Event outbox | Every business change writes an event in the same transaction | Always | Fully automatic | — |
| Notification planner | Event → in-app notifications + email/WhatsApp jobs, respecting consent, preferences, quiet hours | Automation worker every 5 s | Fully automatic | External sends depend on providers (templates show `capture` / `disabled`) |
| Pickup reminder (+ vendor "prepare" alert) | 24 h before start | Reminder scheduler | Fully automatic | Runs in RentFlow, or in n8n W3 every 5 min when n8n owns scheduling, with fallback if the n8n heartbeat is older than 15 min |
| Return reminder | 24 h before end | Reminder scheduler | Fully automatic | — |
| Overdue reminders | Every 24 h while overdue | Reminder scheduler | Fully automatic | No limit |
| Customer balance reminders | Every 24 h after completion with an outstanding balance | Reminder scheduler | Fully automatic | No limit; payments cannot be recorded afterwards (finance closed) |
| Vendor settlement reminders | Every 24 h after the last return while all units are inspected but the rental is not completed | Reminder scheduler | Fully automatic | — |
| Stale reminder suppression | Skips reminders more than 180 min late (after downtime) | Scheduler | Fully automatic | — |
| Waitlist evaluation | Notifies waitlisted customers when the full selection becomes free; fairness and cooldown | On availability events + n8n W5 every 10 min | Fully automatic | Nothing is held for the customer |
| Daily business briefing | Deterministic facts + AI summary of priorities | Once per Karachi day if enabled | Assists manual process | — |
| Delivery failure alert | Daily vendor alert if any notification failed or is uncertain | Reminder scheduler | Assists manual process | Retry is manual (M35) |
| Notification delivery (email Brevo / WhatsApp WAHA) | Send, retries with backoff, provider deduplication windows, "uncertain" parking | Express worker or n8n S4/S5/W2/W4/W6 | Fully automatic (with manual exception resolution) | n8n evidence files show simulated runs and a "controlled live Brevo verification (isolated environment)" on 2026-12-08/09, **not production** |
| Provider receipts (delivery status) | Brevo / WAHA webhooks update delivery status | n8n W8/W9 | Fully automatic | Unverified in production |
| Handover QR / code | Single-use, 15-min credential consumed in checkout/return | Customer generates; staff scans | Assists manual process | Optional |
| Flo customer (web) | Search, compare, availability, quote, policies, my reservations, rental details, extension quote, documents, waitlist, substitutes, event planner; prepares rental requests, cancellations, extension requests and acceptance of revised terms | Customer chat | Needs customer confirmation | Every change needs the customer's click |
| Flo on WhatsApp | Same engine via n8n F1–F3; linked accounts only for private data | WhatsApp messages | Assists / prepares; **submission must happen on the website** | `WHATSAPP_PROVIDER=disabled` in templates |
| Flo for Business (vendor) | Read tools for rentals, finance, inventory, customers, reviews, briefing. Prepare cards: approve/reject rental, prepare units (incl. start preparation), approve/reject extension, listing/price/unit/package changes, record payment or deposit, send reminder, reply to review | Staff chat | Needs staff confirmation | **Cannot** do checkout, return, inspection, charge decision, deposit deduction/refund, completion, cancellation, refunds, prepaid confirmation or reconciliation (it points to the manual page instead) |
| Human handoff (Chatwoot) | Flo hands the conversation to a person on request or frustration | Rules | Assists | A recent commit removed general support entry points; current state not traced in depth |
| Automation control | Single delivery owner, pause switch, routing to n8n, heartbeat fallback | Configuration + n8n W7 | Fully automatic (safety) | — |

---

## 7. Exception and edge-case workflows

| # | Scenario | What happens today | Manual? |
|---|---|---|---|
| E1 | Manual-mode booking not approved in 30 min | Auto-expired, units released, customer told to re-book | Customer must redo it |
| E2 | Prepaid: customer never pays | Expires after 40 min | Automatic |
| E3 | Prepaid: customer pays but **does not upload a receipt** | The email waits (`waiting_for_receipt`). The booking expires at the window end. The payment becomes a late or closed-booking case | **Staff**: refund or replacement booking |
| E4 | Prepaid: customer uploads receipt but pays wrong amount | Review (`amount_mismatch`). The hold is not extended | Staff confirms (if within deposit bounds), refunds, or requests correction |
| E5 | Payment in the last minute of the window | Review (`payment_time_ambiguous`) | Staff |
| E6 | Payment after expiry | Review (`paid_after_window` / `booking_closed`) | Staff: replacement (current prices, fresh availability) or refund |
| E7 | Two payments of the same amount in the window / two bookings expecting the amount | Review (`multiple_payments` / `multiple_candidates`) | Staff |
| E8 | NayaPay deducted a service fee / non-PKR | Review | Staff |
| E9 | Email fails authentication / unknown layout / truncated | Stored as `needs_review` email; no incoming payment | Staff (cannot confirm from an unauthenticated email) |
| E10 | Receipt reading fails (Gemini error) | Retried by the sweep; holds the decision ≤ 10 min, then review | Automatic, then staff |
| E11 | Same receipt reused / re-encoded | Refused by hash and transaction-id unique indexes | Automatic |
| E12 | Matching keeps crashing | After 10 errors → review `matching_failed` | Staff |
| E13 | Automatic confirmation paused | Matches wait (`automatic_confirmation_paused`) | Staff un-pauses or reconciles |
| E14 | Every unique amount for a deposit in use | Booking refused (409 `PAYMENT_AMOUNTS_EXHAUSTED`) | Customer retries later |
| E15 | Customer cancels a confirmed prepaid booking | Cancelled; the advance stays held; listed under "deposits to return" | **Staff refunds manually** |
| E16 | Customer tries to cancel while payment verifying | Refused ("contact the shop") | Staff |
| E17 | Allocated unit goes to maintenance before pickup | `unit_unavailable` flag + vendor alert | **Staff replaces the unit** |
| E18 | Previous renter overdue on a unit needed for the next booking | `late_return_risk` flag | Staff replaces or contacts |
| E19 | Customer doesn't show up | `missed_pickup` flag at +60 min; units blocked until end | **Staff decides / cancels** |
| E20 | Early pickup (> 2 h before start) | Refused | — |
| E21 | Prices change between quote and submit | `QUOTE_CHANGED` with a fresh quote | Customer re-confirms |
| E22 | Concurrent bookings for the last unit | One wins (transaction conflict), the other gets `INSUFFICIENT_AVAILABILITY` | Automatic |
| E23 | Extension conflicts with another booking | Approval refused (`EXTENSION_CONFLICT`) | Staff |
| E24 | Extension terms change before approval | `awaiting_customer` | Customer must accept |
| E25 | Extension request left undecided | Stays pending; rental becomes overdue; lazy expiry | Staff |
| E26 | Partial return | `partially_returned`; remaining units can still go overdue (overdue wins) | Staff |
| E27 | Unit never returned | **No path. Rental stuck `overdue`, reminders forever, cannot complete** | No supported procedure |
| E28 | Damage found | Fail → auto maintenance + flags; charge decision required | Staff |
| E29 | Charges exceed deposit | Deduct the held deposit; remainder owed; complete as "outstanding" with acknowledgement | Staff |
| E30 | Customer pays the outstanding balance after completion | **Cannot be recorded** (finance closed on completed rentals), while reminders keep asking for it | No supported procedure |
| E31 | Customer pays the balance by NayaPay | Arrives as an unmatched case | Staff sets aside + re-enters in Finance |
| E32 | Overpayment | Completion blocked until a refund is recorded | Staff |
| E33 | Notification provider timeout after the call | Job `uncertain`; never auto-resent outside the dedupe window | Staff retry/resolve |
| E34 | Server restart during sweeps | All sweeps are idempotent and conditional; reminders deduplicated by key; stale reminders skipped | Automatic |
| E35 | n8n scheduler down | RentFlow runs reminders and waitlist itself if the heartbeat is older than 15 min | Automatic |
| E36 | MongoDB without transactions | Production refuses to start; dev refuses bookings (503) | — |
| E37 | Handover code entered wrong 5 times | Credential locked; the customer regenerates | Customer |

---

## 8. Operational bottlenecks

### 8.1 Repetitive staff actions
- **Seven or more mandatory clicks per rental across stages**: start preparation → prepare units → mark ready → checkout → return → inspect each unit → (charge decision) → deposit deduction → deposit refund → complete. Several are pure state confirmations with no new information (start preparation, mark ready, complete).
- **Per-unit forms** at checkout, return and inspection scale linearly with quantity. A 10-unit package means 10 condition entries at checkout, 10 return entries and 10 inspection forms.
- **Deposit settlement is done for almost every rental**, and the refund amount is always "whatever is still held" once charges are decided.

### 8.2 Duplicate data entry
- Accessories are entered at preparation, re-confirmed at checkout and re-confirmed at return (pre-filled each time, but each needs review).
- NayaPay balance payments are recorded by the email ingestion **and** retyped in Finance, after being "set aside" in reconciliation.
- Money amounts the server already computes (remaining deposit, balance, maximum deduction, refundable amount) are typed by staff.
- AI inspection findings that staff accept are **not** carried into the inspection form. The damage description is written again.

### 8.3 Unnecessary approvals
- Manual-mode booking approval when availability and allocation are already guaranteed.
- Conflict-free extension requests with unchanged terms.
- "Complete rental" when every guard is already satisfied and the balance is zero.
- "Mark ready" when every unit is already prepared.

### 8.4 Tasks that require constant monitoring
- **The 30-minute manual approval window** (and the 40-minute prepaid window while a case is under review). Missing it loses the booking.
- The payment review queue, because holds are never extended for reviews.
- The attention queue (unit unavailable, late-return risk, missed pickup).
- The extension request queue (requests never time out).
- The automation page for uncertain or failed deliveries.

### 8.5 Processes that stall without staff intervention
| Stalls at | Effect |
|---|---|
| Manual approval | Booking expires |
| Payment review | Booking expires; money needs a refund |
| `confirmed` / `preparing` | Customer cannot be checked out; missed pickup |
| Extension request `pending` | Rental runs overdue; late fees accrue |
| Missed pickup | Units blocked until the period ends; no cancellation |
| `awaiting_inspection` | Units unbookable (`awaiting_inspection` physical state) until inspected; **this reduces availability for later customers** |
| Charge decision / deposit settlement | Deposit never returned; rental never completed |
| Maintenance | Unit stays out of service indefinitely |
| Never-returned unit | Rental can never close |

### 8.6 Information already available but entered manually
- Remaining deposit at checkout (and the pre-fill is wrong after an online advance).
- Balance due at checkout.
- Maximum deposit deduction and refund amounts.
- NayaPay payment details for balance payments.
- Which replacement units are free.
- Whether every unit is prepared (for "mark ready").
- Missing accessory lists (detected, but have no price).

### 8.7 Disconnected workflows
- **Reconciliation vs Finance:** reconciliation only handles advances on pending bookings. Every other money movement lives in Finance. A NayaPay payment outside the advance falls between them.
- **Refunds:** "refund due" and "refund recorded" in reconciliation, and "deposit refund" in Finance, are two separate refund mechanisms. Neither executes the payout.
- **AI inspection vs the inspection form:** separate records, no transfer.
- **WhatsApp Flo vs website:** proposals prepared on WhatsApp must be confirmed on the website.
- **Missed pickup flag vs cancellation:** the flag doesn't feed any cancellation or fee path.
- **Completed-rental reminders vs a closed ledger:** the system asks for money it can no longer record.

### 8.8 Missing automation triggers (observed gaps, not proposals)
- No reminder to the customer to **upload the receipt** after a payment email arrives without one (E3). The only signal is the `waiting_for_receipt` reason code.
- No customer reminder shortly before the payment window or hold expires.
- No timeout for extension requests.
- No escalation path for overdue rentals beyond repeating reminders.
- No automatic customer notification of inspection results (pass, or no-charge decisions).
- No review request after completion (not found in code).
- No trigger from "all units inspected and nothing chargeable" to settlement.

### 8.9 Inconsistent customer and vendor states / messaging
- **Terms of Service vs system:** "Any cancellation charges that apply will be shown" — none exist. "You are responsible for loss, theft…" — no loss handling exists. "You may cancel … before it is handed over" — the code allows cancellation only **before the start time**, not before handover.
- **WhatsApp Flo** says "the shop then reviews it" even where bookings are payment-confirmed.
- **Pickup reminder** says "Payment and the refundable deposit are settled at the shop", even when part of the deposit was paid online in advance.
- **Checkout form** pre-fills the full deposit regardless of the advance already received (staff must edit it, or the server rejects the entry).
- **Customer balance reminders after completion** conflict with `FINANCE_CLOSED`.
- **Prepaid vs manual "pending" meaning:** the vendor pending count excludes prepaid bookings (correctly), but staff see two kinds of "pending" with different owners (customer payment vs shop approval).
- Customers get no message when inspection passes or a "not charged" decision is made. They only hear "Deposit settled" once staff record the refund.

---

## 9. Relevant source files and implementation references

**Backend core — reservations**
- `backend/src/modules/reservations/reservation.model.js` — statuses, transitions, allocation, extension, attention, payment metadata
- `backend/src/modules/reservations/reservations.service.js` — quote, create (allocation), confirm/reject/cancel, prepaid terms, replacement booking
- `backend/src/modules/reservations/availability.js`, `pricing.js`, `time.js` — availability engine, price formula
- `backend/src/modules/reservations/expiry.js` — hold expiry sweep
- `backend/src/modules/reservations/paymentStage.js` — approval and payment-stage filters
- `backend/src/modules/reservations/reservation.routes.js` — customer and vendor reservation APIs

**Payments**
- `backend/src/modules/payments/payment.config.js` — advance formula, defaults (50 %, 40 min, 15 min grace, 24 h cooldown)
- `backend/src/modules/payments/paymentIntent.model.js`, `incomingPayment.model.js`, `paymentEmail.model.js` — payment states
- `backend/src/modules/payments/intents.service.js` — intent creation, receipts, grace, closing, ledger posting
- `backend/src/modules/payments/emailIngestion.js`, `nayapayEmail.js` — Gmail/NayaPay email parsing
- `backend/src/modules/payments/receiptExtraction.js`, `receipts.service.js` — Gemini receipt reading
- `backend/src/modules/payments/matching.service.js` — deterministic matching, auto-confirmation, recovery sweep
- `backend/src/modules/payments/reconciliation.service.js`, `reconciliation.routes.js` — staff reconciliation actions
- `backend/src/modules/payments/checkout.service.js` — customer payment page state

**Operations (fulfilment to completion)**
- `backend/src/modules/operations/rental.service.js` — preparation, ready, checkout, return, inspection, charge decision, completion, unit replacement
- `backend/src/modules/operations/lifecycle.js` — derived status, late-fee formula, ledger summary
- `backend/src/modules/operations/finance.service.js`, `ledger.model.js` — manual ledger entries and rules
- `backend/src/modules/operations/extension.service.js`, `extensionRequest.service.js`, `extensionRequest.model.js` — extensions
- `backend/src/modules/operations/handover.service.js`, `handover.model.js` — QR/code handover
- `backend/src/modules/operations/overdue.js`, `missedPickup.js`, `attention.js` — operations sweep and flags
- `backend/src/modules/operations/maintenance.service.js`, `maintenance.model.js`, `inspection.model.js`
- `backend/src/modules/operations/queues.js` — vendor work queues
- `backend/src/modules/operations/settings.model.js` — turnaround and late-fee defaults
- `backend/src/modules/operations/operations.routes.js` — operations APIs

**Automation and notifications**
- `backend/src/server.js` — starts all sweeps and workers
- `backend/src/modules/automation/events.js` — event catalogue
- `backend/src/modules/automation/planner.js` — event → template/audience routing
- `backend/src/modules/automation/templates.js` — all message texts
- `backend/src/modules/automation/reminders.js`, `runner.js`, `worker.js`, `settings.js` — schedules and delivery
- `backend/src/modules/automation/waitlist.js`, `waitlistFulfillment.js`
- `backend/src/modules/automation/control.js`, `integrations.routes.js` — n8n integration endpoints
- `backend/src/modules/billing/documents.service.js`, `pdf.js` — financial documents

**AI**
- `backend/src/modules/ai/tools.js`, `proposals.js`, `rentalActions.js`, `eventPlanner/*` — customer Flo
- `backend/src/modules/businessAi/tools/*`, `businessAi/actions/*` — Flo for Business read tools and prepared actions
- `backend/src/modules/businessAi/intelligence/briefing.js` — daily briefing
- `backend/src/modules/vendorAi/inspection.js`, `analysis.js` — AI-assisted inspection
- `backend/src/modules/maintenanceIntelligence/intelligence.service.js`
- `backend/src/modules/whatsapp/*` — Flo on WhatsApp; `backend/src/modules/chatwoot/*` — human handoff

**Frontend**
- Customer: `frontend/src/features/rental/*` (RentalPage, cart, PeriodPicker, CheckoutPaymentPage, ReceiptUpload, ReservationDetailPage, CustomerExtension, CustomerFinance, HandoverPass)
- Vendor: `frontend/src/features/vendor-reservations/VendorReservationDetailPage.jsx`, `frontend/src/features/operations/*` (HandoverForms, FinancePanel, UnitsPanel, VendorExtensionRequests, MaintenancePage, dashboard queues), `frontend/src/features/payments/*` (reconciliation), `frontend/src/features/vendor-ai/*`
- Terms: `frontend/src/routes/_customer/terms.jsx`

**n8n**
- `integrations/n8n/phase2/workflows/*.json` — 05 (NayaPay intake, 1 min), W1–W13, S1–S6, F1–F3
- `integrations/n8n/workflows/01–04` — earlier lifecycle/reminder/waitlist/delivery-failure workflows
- `integrations/n8n/phase2/evidence/*.json` — local, simulated and isolated-live test runs (not production)

**Deployment**
- `deploy/env/rentflow.production.env.example`, `deploy/azure/rentflow.azure.env.example`, `backend/src/config/env.js`

---

## 10. Unimplemented or partially implemented processes

| Process | Status | Detail |
|---|---|---|
| Delivery / courier / logistics | **Not implemented** | Pickup and return at the shop only |
| Customer identity & document verification | **Not implemented** | Only "bring your ID" in a reminder; nothing recorded |
| Rental agreement / contract / e-signature | **Not implemented** | Only a staff-ticked acknowledgement checkbox at checkout |
| Lost / stolen / never-returned equipment | **Not implemented** | No state, no replacement value, no closure path |
| Replacement-value or accessory price list for penalties | **Not implemented** | Staff type charge amounts |
| Cancellation fees / policy tiers | **Not implemented** | The Terms mention them |
| No-show handling / automatic cancellation / fee | **Not implemented** | Flag + alert only |
| Online payment of the rental charge / balance / extra charges | **Not implemented** | Only the deposit advance is paid online (prepaid mode) |
| Automatic refunds / payouts | **Not implemented** | All refunds are executed outside RentFlow and recorded by hand |
| Automatic deposit deduction / settlement | **Not implemented** | Amounts are computed; staff record them |
| Automatic preparation / ready / completion | **Not implemented** | Staff clicks |
| Extension request timeout | **Partial** | Lazy expiry only when acted on |
| Overdue escalation | **Partial** | Repeating 24 h reminders, no limit, no escalation |
| Payments after completion | **Not supported** | Ledger closed, reminders continue |
| Prepaid confirmation without a customer receipt | **Not supported (by design)** | An authenticated email alone never confirms |
| AI inspection → inspection form | **Partial** | Advisory analysis, not carried over |
| WhatsApp booking submission | **Partial** | Prepared on WhatsApp, confirmed on the website |
| Flo for Business: checkout, return, inspection, charges, deposit, completion, cancellation, refunds, reconciliation | **Not implemented** | Flo links to the manual page |
| Review request after completion | **Not found** | — |
| Customer notification of inspection outcome | **Not implemented** | Only charges and deposit settlement are notified |
| Taxes / discounts / promotions | **Not implemented** | Documents state "not a tax invoice" |
| Quotation documents (saved / sent quotes) | **Not implemented** | Quotes are live calculations only |

### What I could not verify
- **Anything in production:** which confirmation mode is live, whether n8n workflows are imported and active (all exports show `active:false`, which is normal for exports), whether the Gmail/NayaPay credential works, which email/WhatsApp/AI providers are enabled, whether sweeps run (they need `AUTOMATION_WORKER_ENABLED` and a replica set), and real-world success rates of matching and receipt reading.
- The repository's n8n evidence files record local, simulated and "controlled live Brevo verification (isolated environment)" runs on 8–9 December 2026. They are **not** production evidence.
- I did not run the application or the tests. This audit traces code paths. Some UI behaviours (for example the deposit pre-fill rejection) are inferred from the form code plus the server validation, not observed.
- The Chatwoot human-handoff path was only lightly inspected. A recent commit removed general support entry points.
