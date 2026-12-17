# RentFlow Lahore catalogue — pricing research manifest

Research date: **13 December 2026**. All amounts are PKR, whole rupees.

RentFlow prices every listing **per rental day** (`pricing.dailyRate`), with an optional hourly
rate (left empty for this catalogue: event furniture, tents and catering stock are not hired by
the hour in Lahore) and a **refundable security deposit** (`pricing.securityDeposit`). The
deposit is held and returned; it is never rental revenue. Package prices are not entered: the
existing package engine sums the component day rates and deposits (no discount engine exists,
so packages show **no savings** — see "Limitations" in `README.md`).

Every listing in `items.js` carries `basis`:

- `sourced` — the day rate is a rate published by a Lahore rental house for **the same model**,
  on the date above (source listed below);
- `calibrated` — no published rate for this exact model; set relative to a published rate for a
  closely comparable item (named in `ref`);
- `estimated` — demonstration estimate; no usable published per-item rate was found.

## 1. Sources consulted

| # | Source | What it provided | Unit | Notes |
|---|---|---|---|---|
| S1 | ShutterHub Rentals, Muslim Town, Lahore — https://shutterhubrentals.com/ (rendered catalogue, 99 items) | 51 published day rates for cameras, lenses, lights, audio, tripods, gimbals, monitors | per day ("rental day ends at midnight") | Security = original Lahore CNIC kept + guarantor; no cash deposit amount published |
| S2 | WeddingWala — https://www.weddingwala.pk/wedding-generators/lahore | Indicative generator ranges: 25–50 kVA PKR 18,000–35,000; 100–150 kVA 40,000–75,000; 200–350 kVA 85,000–160,000; diesel billed separately PKR 6,000–12,000/hour | **per event** (6–8 h function), operator not included | Page says these are market ranges, not quotes |
| S3 | AV Live — https://avlive.com.pk/events-services ("2026 Pakistan Event Production & AV Rate Card") | P2.5 LED main-stage wall PKR 180,000–650,000/day; line-array concert audio 220,000–780,000/event | per day / per event, crew/transport unstated | Full-production service rates, not dry hire |
| S4 | iBoothMe Pakistan — https://iboothme-pk.pages.dev/ | Photo-booth package PKR 35,000 for 4 hours; extra hour 4,500–5,000 | per 4-hour event, attended service, excl. GST | Service price (operator, prints), not equipment hire |
| S5 | The Projector Shop (Google Sites) sound-system page, via web search | Basic portable PA PKR 3,000–5,000/day; high-end PKR 6,000–20,000/day | per day | Pakistan-wide guide figure |
| S6 | News report, Rawalpindi tent services (Jan 2024), via web search | Iron chair PKR 150/day, better chair 200, table 200, white sheet 150, tent canopy 300/day | per day, per piece | Older, different city; rates reported as election-inflated (+50%) |
| S7 | rentabazar.com (all 26 ads) | No event-equipment listings | — | Not usable |

## 2. Directly sourced and calibrated day rates (S1, ShutterHub, 13 Dec 2026)

Final split across the 100 listings: **8 sourced, 13 calibrated, 79 estimated**.

| Listing | Basis | RentFlow rate | Published reference |
|---|---|---:|---|
| Sony α7 III | sourced | 3,000 | S1 Sony A7 III 3,000 |
| Sony α7 IV | sourced | 5,000 | S1 Sony A7 IV 5,000 |
| Sony α7S III | sourced | 5,000 | S1 Sony A7S III 5,000 |
| Sony α7R V | sourced | 8,000 | S1 Sony A7R V 8,000 |
| Sony FX3 | sourced | 7,000 | S1 Sony FX3 7,000 |
| Sony FE 24-70mm F2.8 GM II | sourced | 3,500 | S1 3,500 |
| Sony FE 35mm F1.4 GM | sourced | 3,000 | S1 3,000 |
| DJI Ronin-S | sourced | 2,000 | S1 2,000 |
| Sony FE 85mm F1.4 GM (first version) | calibrated | 2,500 | S1 FE 85mm GM **II** 3,000 |
| Canon EOS R6 Mark II | calibrated | 5,000 | S1 Sony A7 IV 5,000 (same class) |
| Sigma 24-70mm F2.8 DG DN Art | calibrated | 2,000 | S1 Sigma 28-70 DG DN 1,500 |
| DJI Ronin-SC / DJI RS 2 | calibrated | 1,500 / 2,500 | S1 Ronin-S 2,000, RS 4 2,500 |
| Godox AD200Pro | calibrated | 1,500 | S1 Godox AD600BM 2,000 |
| Manfrotto photo tripod / fluid-head video tripod | calibrated | 800 / 1,000 | S1 KingJoy VT-2500 1,000 |
| Shure PG wireless, Sennheiser ew handheld | calibrated | 1,500 | S1 Sennheiser EW 112 G3 1,500 |
| Sennheiser ew 100 G3 kit with Rode Reporter | calibrated | 2,000 | S1 EW 112 G3 1,500 + handheld mic |
| Behringer Eurolive B212D | calibrated | 3,000 | S5 basic PA 3,000–5,000/day |
| Indoor LED video wall (per m²) | calibrated | 12,000 | S3 P2.5 wall 180,000–650,000/day, crewed |

Other S1 rates recorded for reference only (models not stocked): Aputure LS 600c Pro II 5,000;
LS 600d 4,000; Atomos Ninja V 2,000; Amaran 300c 3,000; DJI RS 5 3,000; Hollyland Mars 400S Pro
2,000; Desview R7SIII 5,000; combo boom stand 2,000.

The per-item mapping (`basis`, `ref`) for every listing is in the `items-*.js` files and is
exported to `pricing-manifest.csv` by `node scripts/catalog/lahore/report.js`.

## 3. Estimated categories and how they were set

No Lahore business publishes per-piece dry-hire rates for furniture, tents, décor, catering
ware, cooling, power or party machines (S6/S7; most vendors quote by phone or per event).
These rates are **demonstration estimates**, anchored to the few data points above:

- **Furniture**: S6 gives PKR 150–200/day for iron chairs and 200 for basic tables (2024,
  Rawalpindi). Folding chairs 150, cushioned banquet chairs 200, resin Chiavari 300; round
  banquet tables 1,000; sofas 4,000–7,500 per piece.
- **Tents**: the S6 figure of 300/day is a cloth canopy panel, not a structure. Pop-up canopies
  4,000, shamianas 5,000, pagodas 12,000, and the 6 × 12 m frame marquee 30,000 (structure only).
- **Generators**: S2 is per event, with fuel and operator separate. RentFlow lists **dry hire per
  day, fuel excluded**: 2 kVA open-frame petrol 3,500; 20 kVA silent diesel 15,000 (the smallest
  S2 band, 25–50 kVA, is 18,000–35,000 per event).
- **Sound**: S5's 3,000–5,000/day for a basic portable PA sets 3,000 per powered speaker;
  mixers and DJ controllers 1,500–8,000 by class. Concert line arrays are not listed (S3 is a
  crewed production rate).
- **LED video wall**: 12,000 per m² per day, so a 3 × 2 m wall is 72,000/day for cabinets and
  controller, well below the crewed S3 P2.5 rate of 180,000+, as expected for dry hire.
- **Photo booth**: S4 prices an attended 4-hour service at 35,000. RentFlow lists the kiosk
  only (no attendant, no prints) at 9,000 per day.

## 4. Security-deposit methodology

Deposits are refundable, never revenue, and are set per listing (not a flat percentage) from:

1. **Replacement value band** (approximate Pakistani retail, Dec 2026):
   under 10k → deposit about 1–2 × day rate; 10k–100k → 15–30 % of value;
   100k–500k → 8–15 % of value; over 500k → 6–10 % of value, capped by local practice.
2. **Portability / theft risk**: small, high-value, easily resold items (cameras, lenses,
   wireless mics, power stations) are pushed to the **top** of their band.
3. **Damage risk**: fragile or consumable-adjacent items (glassware, crockery, neon, LED
   panels, projectors) carry a per-piece deposit large enough to cover typical breakage.
4. **Bulk low-value items** (chairs, linen, cutlery sets): a small per-piece deposit so that a
   100-chair order still produces a sensible total (e.g. 100 × 500 = 50,000).
5. **Heavy installed items** (marquees, staging, generators): moderate deposits, because theft
   is unlikely and the risk is mainly damage, which an inspection settles.

Lahore rental houses commonly hold a CNIC and a guarantor instead of a large cash deposit (S1);
RentFlow's deposits are the platform's own policy and are shown separately from rent in every
quote (rental charges, refundable deposit, total due upfront).
