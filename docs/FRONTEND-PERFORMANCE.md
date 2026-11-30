# RentFlow frontend performance report (Phase 9F)

**Lab measurements only.** Every number below comes from a headless browser on one
development laptop against a local, in-memory backend. These are **not** field (real-user)
metrics. They say nothing about Core Web Vitals in production, and nothing here measures INP.

## Methodology

- **Tool:** `npm run perf:measure` (`playwright.perf.config.js`, `e2e-perf/measure.spec.js`).
- **Build:** the frontend **production build** (`vite build`), served by `vite preview` —
  never the dev server.
- **Backend:** the isolated e2e API — in-memory MongoDB, mock AI, capture-only notifications.
- **Dataset (synthetic):**
  - 1 vendor and 1 customer;
  - 1 equipment item with 3 units and 1 generated image;
  - 1 checked-out rental, created through the real API before measuring.
- **Cache:** cold. Every load uses a new browser context that reuses only the sign-in cookies.
- **Profiles:**
  - _desktop:_ 1440×900, no throttling (localhost);
  - _throttled:_ 390×844, 4× CPU slowdown, 150 ms RTT, 1.6 Mbps down / 750 kbps up (CDP
    emulation, similar to Lighthouse's mobile preset — still a lab simulation).
- **Metrics (browser APIs):**
  - FCP (paint timing);
  - LCP (last `largest-contentful-paint` entry);
  - CLS (layout shifts without recent input, summed over the load);
  - **long-task blocking after FCP**: Σ(long task − 50 ms) until the network is idle. This
    approximates Lighthouse TBT. It is **not** INP.
  - transfer sizes and request counts (Resource and Navigation Timing).
  - For Analytics only: the longest Event Timing entry for a real click on the Financials tab
    (a lab interaction latency). Load metrics are taken **before** that click, so the chart
    chunk it triggers doesn't count as page load.
- **Runs:** 5 loads per page and profile, reporting the **median**.
- **A/B setup:** the 9E baseline (commit `f8cb8af`, built from `git archive` into
  `frontend/dist-perf-baseline`) and the 9F final tree were measured **back to back in one
  session** (10:40 and 10:50 UTC, 29 Nov 2026).
- **Environment:**
  - Chromium 159.0.8154.6 (Playwright, headless);
  - Windows 11 (10.0.26300), Intel Core i5-8365U at 1.6 GHz, 8 logical CPUs;
  - Node v26.
  - Raw results: `design-review/performance/ab-baseline.json` and `ab-final.json` (local,
    git-ignored), plus earlier single-session runs `baseline.json` and `final.json`.

## Results (median of 5, cold cache)

### Desktop (unthrottled)

| Page                      | FCP ms (9E → 9F) | LCP ms    | CLS               | JS transfer kB    | Total kB          | Requests |
| ------------------------- | ---------------- | --------- | ----------------- | ----------------- | ----------------- | -------- |
| Customer homepage         | 272 → 260        | 508 → 508 | 0.002 → 0.002     | 134.3 → 135.5     | 215.8 → 217.2     | 29 → 30  |
| Catalogue                 | 252 → 260        | 528 → 536 | 0.002 → 0.002     | 133.3 → 134.4     | 214.9 → 216.2     | 29 → 30  |
| Equipment details         | 268 → 268        | 732 → 720 | **0.147 → 0**     | 141.1 → 142.3     | 222.7 → 224.1     | 37 → 38  |
| Rental cart               | 268 → 264        | 468 → 444 | 0 → 0             | 138.6 → 139.7     | 220.1 → 221.5     | 31 → 32  |
| Customer rental detail    | 272 → 272        | 580 → 576 | **0.150 → 0**     | 146.5 → 147.7     | 228.1 → 229.5     | 37 → 38  |
| Ask RentFlow              | 264 → 264        | 516 → 512 | **0.068 → 0**     | 140.7 → 141.9     | 222.3 → 223.6     | 29 → 30  |
| Vendor dashboard          | 256 → 252        | 424 → 416 | 0 → 0             | 128.8 → 129.9     | 210.4 → 211.7     | 22 → 23  |
| Reservations list         | 260 → 260        | 536 → 536 | 0 → 0             | 132.7 → 133.8     | 214.3 → 215.5     | 27 → 28  |
| Vendor reservation detail | 268 → 268        | 576 → 584 | 0 → 0             | 151.9 → 153.6     | 233.4 → 235.4     | 36 → 38  |
| Analytics                 | 272 → 276        | 536 → 576 | **0.078 → 0**     | **257.0 → 148.5** | **338.6 → 230.3** | 37 → 39  |
| Automation                | 272 → 268        | 560 → 560 | **0.049 → 0.005** | 145.5 → 146.7     | 227.0 → 228.4     | 36 → 37  |
| Maintenance               | 276 → 260        | 472 → 460 | 0 → 0             | 148.2 → 149.9     | 229.8 → 231.7     | 38 → 40  |

- **Analytics interaction** (Financials tab click, longest event): 32 ms → 32 ms.
- **Long-task blocking after FCP:** 0–12 ms on every page, before and after.
- **Every page is within the investigation targets in this profile:** LCP ≤ 2.5 s, CLS ≤ 0.1.

### Throttled (4× CPU, 1.6 Mbps, 150 ms RTT)

| Page                      | FCP ms      | LCP ms      | CLS               | Blocking after FCP ms |
| ------------------------- | ----------- | ----------- | ----------------- | --------------------- |
| Customer homepage         | 2936 → 2476 | 6812 → 5072 | 0.004 → 0.004     | 936 → 585             |
| Catalogue                 | 3072 → 2504 | 6428 → 4796 | 0 → 0             | 864 → 526             |
| Equipment details         | 3248 → 2536 | 7988 → 5712 | **0.688 → 0**     | 976 → 591             |
| Rental cart               | 3172 → 2520 | 6004 → 4476 | 0.001 → 0.001     | 694 → 469             |
| Customer rental detail    | 3160 → 2556 | 5864 → 6116 | **0.608 → 0.001** | 1036 → 669            |
| Ask RentFlow              | 3080 → 2988 | 7280 → 7064 | **0.722 → 0.001** | 948 → 827             |
| Vendor dashboard          | 2796 → 2952 | 5104 → 5308 | 0 → 0             | 855 → 820             |
| Reservations list         | 2888 → 3020 | 5728 → 5516 | 0 → 0             | 1140 → 895            |
| Vendor reservation detail | 2928 → 3184 | 8192 → 7684 | 0 → 0             | 1209 → 1074           |
| Analytics                 | 2516 → 3148 | 5140 → 5820 | **0.235 → 0**     | 880 → 1112            |
| Automation                | 2552 → 3140 | 4708 → 6044 | **0.389 → 0**     | 806 → 1250            |
| Maintenance               | 2556 → 3264 | 4708 → 6044 | 0 → 0             | 688 → 1061            |

**These timings are not reliable enough to claim gains or losses.**

- In each 10-minute run, the earlier pages (customer) measured faster in the final run and the
  later pages (vendor) slower. Vendor pages whose code did not change moved by up to 0.7 s
  (FCP). That is environment drift on a laptop under 4× CPU emulation, not a code effect.
- An earlier pair of runs taken hours apart showed the same drift in the opposite direction
  (`baseline.json` and `final.json`).
- What is reliable in this profile: **CLS** (deterministic, removed on six pages), transfer
  sizes and request counts. Under throttling, LCP is 4.5–8 s on every page, above the 2.5 s
  target.

## Bundle analysis (production build, raw / gzip)

| Chunk                         | 9E baseline        | 9F final            | Loaded                     |
| ----------------------------- | ------------------ | ------------------- | -------------------------- |
| `index` (main)                | 358.50 / 112.74 kB | 358.83 / 112.89 kB  | every page                 |
| `index.css`                   | 56.24 / 11.17 kB   | 57.02 / 11.25 kB    | every page                 |
| `AnalyticsPage`               | 431.22 / 123.04 kB | **30.17 / 9.25 kB** | Analytics route            |
| `charts` (new)                | —                  | 402.40 / 114.05 kB  | only when a chart is shown |
| `VendorReservationDetailPage` | 46.32 / 12.76 kB   | 46.49 / 12.80 kB    | reservation detail         |
| `AutomationPage`              | 22.63 / 7.22 kB    | 23.38 / 7.36 kB     | Automation                 |
| `MaintenancePage`             | 21.53 / 6.54 kB    | 21.57 / 6.56 kB     | Maintenance                |
| `EquipmentForm` + page        | 9.93 / 3.44 kB     | 11.90 / 4.43 kB     | equipment create/edit      |
| `EquipmentDetailPage`         | 9.93 / 3.22 kB     | 8.43 / 2.99 kB      | equipment detail           |
| `PackagesManagePage`          | 6.91 / 2.71 kB     | 8.95 / 3.45 kB      | packages                   |

Raw and gzip sizes are different measurements and are never compared with each other.

- **Main chunk composition** (source-map attribution, raw minified bytes):
  - React DOM 202 kB;
  - React Router 97 kB;
  - app shell and layouts ≈ 35 kB (both portal shells ≈ 13 kB, Lucide icons 6 kB);
  - scheduler 3 kB.

  The framework dominates. Lazily loading one portal's shell would save only about 6 kB raw
  for the other portal's visitors, so it was not done.

- **Analytics (before 9F):** Recharts was 255 kB, plus about 135 kB of its d3, redux, immer
  and decimal dependencies, all in the Analytics page chunk — although the default Overview
  tab and the Maintenance tab draw no chart.
- **No duplicate dependencies** in the attribution (one copy each of React, Router, Recharts
  and d3).
- **No cross-portal feature imports**, apart from the two shells in the main chunk (above).
- **No development-only code in production:** the design preview (`/dev/design`) and test
  helpers are absent from `dist` (checked by searching the build output).

## Optimisations implemented

1. **Charts lazily loaded.** The Recharts plots moved to `analytics/charts.jsx` and load
   through `React.lazy` into a fixed-height placeholder. Analytics' initial JavaScript fell
   from 257 to 149 kB transferred (−42%); its total transfer from 339 to 230 kB.
2. **Layout shift removed at its sources** (found with layout-shift attribution, see
   `PERF_DEBUG=1`):
   - the customer footer was pushed down as content arrived → `main` has a minimum height of
     one viewport;
   - the Analytics AI area rendered before the figures → it renders after them;
   - the Automation status block grew from a one-line loading text → a skeleton with the
     same footprint.
3. **No regressions introduced elsewhere.** Bundles of restructured pages changed by +1–2 kB
   raw; the main chunk changed by +0.3 kB (page titles).

## Other checks

- **Duplicate requests:** none. Each page makes 3–7 API calls (session, health, unread count,
  page data), listed per page in `PERF_DEBUG` output.
- **Fonts:** self-hosted variable fonts (`@fontsource-variable`), loaded with
  `font-display: swap` from the bundle; no external font requests. Only the Latin subsets
  of Inter and Space Grotesk load (the other subsets are behind `unicode-range`).
- **Images:**
  - product images keep their aspect-ratio boxes, so they cause no layout shift;
  - catalogue images are lazy except the first tiles;
  - private evidence is still loaded only on vendor pages, through the authenticated
    endpoint, at original quality.

## Remaining bottlenecks and limitations

- **Request chain:** this is a client-rendered single-page app. A page must load
  `index.html`, then the main JS, then the session check (`/auth/me`) and the route chunk,
  then the page data. At 150 ms RTT and 4× CPU, that chain gives the 4.5–8 s throttled LCPs
  above. Shortening it (server rendering, preloading data, inlining the session) is an
  architectural change and was not attempted.
- **Charts on first use:** when a chart is first shown on a slow connection, the 114 kB
  gzipped chart chunk has to download. A placeholder of the chart's height is shown
  meanwhile.
- **Measurement scope:**
  - local lab only, one machine, Chromium only;
  - no field data and no INP;
  - throttled timings drift by several hundred milliseconds between runs.
  - Production servers (compression, HTTP/2, CDN caching) would change transfer timings.

## Phase 10D lab snapshot (30 Nov 2026)

`PERF_LABEL=phase10d PERF_RUNS=3 npm run perf:measure` on the Phase 10D tree (same harness,
production build, local API; medians of 3 cold runs). Throttled profile (390×844, 4× CPU,
150 ms RTT, 1.6 Mbps):

| Page                      | LCP (ms) | CLS   | API requests | JS transfer (KB) |
| ------------------------- | -------- | ----- | ------------ | ---------------- |
| Customer homepage         | 2232     | 0.004 | 5            | 135.5            |
| Catalogue                 | 2220     | 0.021 | 4            | 134.5            |
| Equipment details         | 2764     | 0     | 5            | 142.4            |
| Rental cart               | 2208     | 0     | 3            | 139.8            |
| Customer rental detail    | 3240     | 0     | 5            | 147.8            |
| Ask RentFlow              | 2484     | 0     | 5            | 141.9            |
| Vendor dashboard          | 2060     | 0     | 4            | 130.0            |
| Reservations list         | 2384     | 0     | 4            | 133.8            |
| Vendor reservation detail | 2924     | 0     | 5            | 153.8            |
| Analytics                 | 2584     | 0     | 7            | 148.6            |
| Automation                | 2868     | 0     | 5            | 146.8            |
| Maintenance               | 2576     | 0     | 4            | 150.0            |

- The layout-stability work of Phase 9F holds (CLS ≤ 0.021, below the 0.1 "good" threshold).
- These LCP values are much lower than the Phase 9F final run, although Phase 10D changed the
  bundle only trivially (the API base-URL resolver and two labels). The difference is **not**
  attributed to Phase 10D and **no mobile speed improvement is claimed**: lab throttling on a
  shared developer machine varies between sessions, and 3 runs were taken instead of 5.
- The harness serves the build with `vite preview` and the API on another port. In the
  same-origin deployment the requests are the same; real latency depends on the host, region,
  TLS and the user's network and was **not** measured (no deployment).
- Sequential API requests per page (3–7) are unchanged. No caching of availability, custody
  or financial responses was added.
