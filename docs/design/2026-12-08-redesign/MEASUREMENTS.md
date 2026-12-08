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

Kept: `vt` (the spec's default). The stopping rule asks to switch to FLIP if the view-transition re-deal drops frames;
it dropped none. FLIP stays in `lib/ui/redeal.ts` behind the same call (`REDEAL_TECHNIQUE`, or `?technique=flip` on
the story) and is the drag-reorder technique the customise step needs anyway.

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

Not done from the spec's ideal: ticks still go through a React render of the cards (cheap here: no long task), not
through direct text-node writes; row order still follows each render's risk sort rather than only the 20 s refresh.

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
