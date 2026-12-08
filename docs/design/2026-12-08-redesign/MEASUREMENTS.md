# Waterline — measurements (step 1 and 2)

Date: 2026-12-08 · Branch `feature/waterline` · Machine: the developer's Mac · Browser: system Chrome 158.0.8127.108,
headless, driven by the repo's `playwright-core`. Scripted traces, not the DevTools Performance panel.

## 1. Preset re-deal with a 20-row positions table at 4× CPU (SPEC §8.3 stopping rule)

How: `scripts/measure-redeal.mjs` opens the dev-only story `/design/board?rows=20` (20 synthetic position rows: 14 in
the Jupiter card as a table, 6 in the Phoenix card as stacked rows; real map / lending snapshots; real 5 s marks) at
1440×900, sets `Emulation.setCPUThrottlingRate` to 4 and switches Perps trader → Borrower → Everything → Perps trader
several times, once per technique. It records a Chrome trace (compositor `DrawFrame` events between the `redeal:ready`
and `redeal:end` user-timing marks), `requestAnimationFrame` gaps and long tasks on the main thread, and the time from
the click to `ready`.

Raw output: [`measurements/redeal-run1.json`](measurements/redeal-run1.json) (3 rounds, 9 switches per technique),
[`measurements/redeal-run2.json`](measurements/redeal-run2.json) (4 rounds, 12 switches per technique).

| | View Transitions (`vt`) | FLIP via WAAPI (`flip`) |
|---|---|---|
| Compositor frames presented / expected at 60 Hz, run 1 | 260 / 269 | 261 / 263 |
| Compositor frames presented / expected, run 2 | 347 / 361 | 357 / 347 |
| Dropped compositor frames during the motion (gap ≥ 2 frames), run 1 / run 2 | **0 / 0** | **13 / 0** (one switch stalled for 227 ms) |
| Longest gap between presented frames, run 1 / run 2 | 22.5 ms / 19.2 ms | 226.9 ms / 21.2 ms |
| Click → motion can start (median / max), run 1 | 120.7 ms / 194.4 ms | 37.5 ms / 104.0 ms |
| Click → motion can start (median / max), run 2 | 118.9 ms / 166.9 ms | 26.9 ms / 112.7 ms |
| Longest main-thread rAF gap during the motion, run 1 / run 2 | 233 ms / 167 ms | 217 ms / 133 ms |
| Long tasks (> 50 ms) during click → end, run 1 | 8 (56–102 ms) | 5 (51–125 ms) |

Reading:

- With view transitions the motion itself did not drop a compositor frame in 21 switches: the cards are snapshots, so
  the main-thread work React does after the update (new cards mounting, effects, a poll starting) does not reach the
  animation. The same main-thread work is visible as rAF gaps up to 233 ms, and under FLIP it stalled one motion for
  227 ms (13 frames) in run 1, because FLIP animates the live DOM.
- The cost of view transitions is before the motion: about 120 ms (max 194 ms) from the click to the first moving
  frame at 4× CPU, against about 30 ms (max 113 ms) for FLIP. Unthrottled this is roughly a quarter of that. It is an
  input delay, not a dropped frame.

### Re-run after the review fixes (same day, same script, 4 rounds = 12 switches per technique, three runs)

Raw: [`measurements/redeal-after-review-run1.json`](measurements/redeal-after-review-run1.json), `-run2`, `-run3`.

| | View Transitions (`vt`) | FLIP via WAAPI (`flip`) |
|---|---|---|
| Dropped compositor frames, run 1 / 2 / 3 | **9 / 0 / 0** (the first switch of run 1 had one 164 ms gap) | **1 / 1 / 0** (single frames, 26–27 ms gaps) |
| Click → motion can start, median (max), run 1 / 2 / 3 | 164 (242) / 158 (237) / 159 (257) ms | 39 (120) / 35 (104) / 33 (105) ms |

All five runs together (57 switches per technique): view transitions had dropped frames in 1 switch (9 frames),
FLIP in 3 switches (13, 1 and 1 frames). The click delay of view transitions grew from about 120 ms to about 160 ms
at 4× CPU after the Wallet groups and Add collateral cards got more content.

Kept: `vt` (the spec's default). This is a judgement, not a clean pass: read strictly, the stopping rule ("switch to
FLIP if the view-transition re-deal drops frames") was hit once in 57 switches, on the first switch after load, and
FLIP also dropped frames (in 3 of 57). View transitions are kept because their motion is the designed one (cards
that leave fade out, size changes morph instead of stretching), while FLIP's advantage is a shorter click delay
(about 35 ms against about 160 ms at 4× CPU). If that delay matters more on real phones, set `REDEAL_TECHNIQUE` to
`"flip"` in `lib/ui/redeal.ts` (or try `?technique=flip` on the story); nothing else changes.

### Warm-up (step 3)

The board now runs one empty view transition while the page is idle after the deal-in and skips it as soon as the
snapshot is taken (`prewarmRedeal` in `lib/ui/redeal.ts`). Two more runs of the same script (3 rounds = 9 switches
each): 0 dropped compositor frames in 18 switches, longest gap 17.7 ms; the first switch after load took 175 ms and
222 ms from click to motion and dropped nothing. Too few runs to call the first-switch stall gone, but it did not recur.

### Route transitions, as shipped (stable React), checked in Chrome 158

First built with Next's `experimental.viewTransition` (commit `7e65a1d`); replaced after review because that flag
moves production to the react-experimental channel (§5). Now: our own links and `router.push` calls run the
navigation inside `document.startViewTransition` and wait for the new route to commit.

Scripted navigation home → /wallets → /map/SOL, then back, back, forward:

- Both link navigations ran as view transitions with the page cross-fade, and the map card morphed as one shared
  element both times (`c-map` group animated). The map page's loading skeleton carries the name, so the morph does
  not wait for the snapshot.
- Back / forward: plain navigation, never animated (by design now; with the flag one in three was).
- Reduced motion: no transition is started at all; no page error in either mode; `data-vt` is cleared afterwards.
- A navigation lands at the top of the new page (the App Router alone left the cockpit 1,250 px down after a click
  from the landing); history navigation keeps the browser's restored position.
- Not checked: Safari, Firefox (no API: plain navigation by construction), real devices.

Limits of this measurement: headless Chrome on one machine; no real display, no Safari or Firefox, no phone; frame
timing comes from trace events, not from a screen recording. Firefox and older browsers without the API get the
instant swap.

## 2. Live ticks on the same page at 4× CPU

How: the same story, 21 s idle at 4× CPU (4 ticks of the shared 5 s mark source), a `longtask` observer and a
`MutationObserver` on the Jupiter positions table.

- Long tasks over 50 ms: **0**.
- Table rows or cells replaced by a tick: **0** (React updates text nodes and the gauge's `--v`; no row is rebuilt).
- A tick that lands during a re-deal is held and applied after it (`lib/ui/tickGate.ts`, unit-tested); the browser's
  own `document.activeViewTransition` also counts as busy where it exists (it does in this Chrome).

Not done from the spec's ideal: ticks still go through a React render of the cards, not through direct text-node
writes; row order still follows each render's risk sort rather than only the 20 s refresh.

After the review, position rows are memoised by what they show (`PositionRow` in `components/cockpit/PositionsTable.tsx`).
Measured with `scripts/measure-ticks.mjs` (31 s idle, 4× CPU, 20 rows, three markets ticking every 5 s):

| Main-thread time per second of wall time | Before | After |
|---|---|---|
| Script | 6.3 ms | 6.1 ms |
| Style recalculation | 25.3 ms | 15.9 ms |
| Layout | 0.6 ms | 0.3 ms |
| All tasks | 151.3 ms | 124.5 ms |
| Long tasks over 50 ms in the window | 1 (92 ms) | 1 (52 ms) |

Reading: script time for a tick was already small and the memo did not move it measurably (6.3 → 6.1 ms/s is within
noise; one run each). Most main-thread time on an idle board is style and compositing of the running effects, not
React. The whole board still re-renders per tick through the context; splitting that was not worth it at this cost.
Raw: `measurements/ticks-before-review.json`, `measurements/ticks-after-review.json`.

## 2b. Mark-price requests per open tab

One request = one market read (`perps-api.jup.ag/v1/market-stats`). Counted in Chrome over a real minute per page
(`scripts/measure-requests.mjs`, raw: `measurements/mark-requests.json`); the model is unit-tested
(`lib/ui/markSchedule.ts`).

| Open tab | Requests / minute | Before the redesign | Step 1 as first committed |
|---|---|---|---|
| Landing (hero map; the header ticker shares its SOL read) | **6** | 7.5 | 12 |
| Cockpit, empty watchlist, phone | **0** | 18 | 36 |
| Cockpit, empty watchlist, ≥ 1280 px (header ticker only) | **4** | 18 | 36 |
| Cockpit, wallet without open Jupiter positions | **4** | 18 | 36 |
| Cockpit, open positions in one market | **12** (model; no such wallet was opened) | 18 | 36 |
| Cockpit, open positions in SOL, BTC and ETH | **36** (measured on the synthetic story) | 18 | 36 |
| Map page (one market, every 5 s as before) | **12** | 12 | 12 |

The 5 s cadence is kept only for markets with open Jupiter positions; everything else reads SOL every 15 s (hero map
10 s). The header ticker is not mounted below 1280 px, so it reads nothing there. Other polls (positions every 20 s,
map snapshots, Phoenix) are unchanged and not counted here.

## 3. Contrast of the new colour pairs (WCAG 2.x, measured from the tokens in `app/globals.css`)

`test/contrast.test.ts` computes these on every test run; text pairs must be ≥ 4.5:1, marks ≥ 3:1.

| Pair (foreground on background) | Used for | Dark | Light |
|---|---|---|---|
| `--risk` on `--surface` | hero number in a watch card | 10.18 | 5.43 |
| `--liquidated` on `--surface` | hero number in a danger card, down tint | 6.24 | 5.48 |
| `--safe` on `--surface` | hero number in a safe card, up tint | 9.62 | 5.06 |
| `--muted` on `--surface` | provenance footer, venue tag, state text | 6.36 | 6.16 |
| `--muted` on `--surface-2` | tile label, header ticker | 6.00 | 5.49 |
| `--accent-ink` on `--accent` | pill on the accent | 8.80 | 6.33 |
| `--surface` on `--risk` | pill on the risk colour | 10.18 | 5.43 |
| `--bg` on `--liquidated` | solid Liquidated badge | 6.48 | 5.02 |
| `--lend-down` / `--lend-up` on `--surface-2` | lending tile values | 6.54 / 6.36 | 5.79 / 5.17 |
| `--risk` on its 13% badge tint | stale badge | 8.16 | 4.55 |
| `--muted` on `--deep` | axis text in a chart well | 6.72 | 5.20 |
| `--accent` on `--surface-2` (mark, 3:1) | icon chip, tick ring | 8.48 | 5.65 |

Findings:

- `--faint` on `--surface` is 3.17 (dark) / 3.10 (light): below AA. The prototype used it for the provenance footer
  and the venue tag; the app uses `--muted` there, and a test keeps `--faint` out of the card shell CSS.
- Not a new pair, found while measuring: the existing light-theme **Safe badge** (`--safe` on its 13% tint) is 4.23:1,
  under AA for 11 px bold text. Existing `--long` / `--short` text on `--surface-2` in the light theme is 3.57 / 4.10.
  Left unchanged in these steps (the spec keeps existing token values); worth a separate fix.

## 4. Lighthouse, landing page, mobile (step 4)

Lighthouse 13.7.0 (`npx lighthouse <url> --only-categories=performance --form-factor=mobile`, default simulated
throttling), headless system Chrome, production build served locally (`next start`), three runs each.

| | Performance score | FCP | LCP | TBT | CLS | Speed index |
|---|---|---|---|---|---|---|
| Home page before step 4 (commit `7e65a1d`) | 100 / 85 / 85 | 0.76 s | 0.76 / 4.32 / 4.31 s | 3–12 ms | 0 | 0.75–1.54 s |
| New landing, first build | 83 / 84 / 84 | 0.90 s | 4.59–4.83 s | 16–62 ms | 0 | 1.20–1.23 s |
| New landing, as committed | **100 / 100 / 100** | 0.91 s | 0.91 s | 5–11 ms | 0 | 1.22–1.24 s |

What moved it: on both the old and the first new page, every hero element faded in from opacity 0, so nothing counted
as painted with the first frame and the largest paint was attributed to a line in the hero map a moment later, after
the scripts (simulated LCP 4.3–4.8 s). The headline now rises with a transform only, so it is the largest paint and
lands with the first frame. First paint is about 0.15 s later than before (more CSS and the serif).

Limits: a local server (no real network latency or CDN), simulated throttling, three runs. Not measured: the deployed
site, a real phone, scrolling performance of the story (only checked that it renders and that its numbers are right).

## 5. First Load JS (`npm run build`), with and without `experimental.viewTransition`

| Route | With the flag (`ec7ab61`, react-experimental) | As shipped (stable React, hand-rolled wrapper) |
|---|---|---|
| Shared by all | 115 kB | **103 kB** |
| `/` | 220 kB | **209 kB** |
| `/w/[address]`, `/wallets` | 280 kB | **269 kB** |
| `/map/[symbol]` | 140 kB | **129 kB** |
| `/design/board` (gated) | 250 kB | 239 kB |

For reference, before the redesign (`feature/radar-levels`): shared 103 kB, `/` 200 kB, `/w` 250 kB, map 125 kB. The
landing's own code grew by about 5 kB (the story, the deck); the wrapper costs under 1 kB.

## 6. Landing end-to-end checks (`scripts/check-landing.mjs`), Chrome 158

At 1440 and 375, motion on and reduced (16 runs of each example link: from the top, and after scrolling through the
story and back):

- Every example link navigates, the cockpit opens at scroll position 0 with its title visible under the header,
  positions load (1, 3 and 1 rows at the time), Back returns to the landing.
- Viewing an example does not change the watchlist (it stays empty); "Add to watchlist" adds it.
- The story's map link lands at the top of the map page; "Paste a wallet" puts the cursor in the address field.
- Story counters: one layout over 41 scroll positions at each of 1440, 1280, 1024 and 375 px (row height and every
  column's position and width constant; no value clipped). Row: 723×87 px at 1440 and 1280, 637×81 at 1024, 343×59
  at 375.
- No page error and no unhandled rejection. Requests that answered 404 during the run, none of them from page code
  added here: `/_vercel/insights/script.js` (the Vercel analytics script exists only on Vercel; local server only),
  `perp-api.phoenix.trade` (Phoenix answers 404 for a wallet that never traded there; the app treats it as "no
  positions"), and `raw.githubusercontent.com/.../data/lending-SOL.json` (the lending file is not on the `data`
  branch yet, so the app falls back to the bundled copy, which is why "Lending levels" shows its too-old state).
