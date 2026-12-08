# Waterline — redesign spec for Liquidation Guard

Date: 2026-12-08 · Branch read: `feature/radar-levels` · Status: proposal, nothing in the app is changed.
Prototype: [`prototype/index.html`](prototype/index.html) (self-contained, opens from the file system).

Evidence labels used below: **[proto]** = built and checked in the prototype (headless Chrome, 1440 and 375 px, dark and
light, reduced motion); **[plan]** = designed here, not built; **[estimate]** = a size or cost not measured in this repo.

---

## 1. Concept

**Name: Waterline.** The mark price is a waterline. Every position sits at a depth below it (its distance to
liquidation); a price move raises the water. The existing system is already called "Depth gauge", so this extends the
identity instead of replacing it.

Three ideas carry the whole design:

1. **The scroll is the price.** On the landing page, scrolling drags SOL down across the *real* liquidation histogram.
   Bars the line crosses drain to ghosts and a counter adds up what was liquidated. The marketing page demonstrates the
   product's core function (what-if) with production data, so the "wow" is also the explanation.
2. **Every feature is a card, dealt by role.** Perps trader / Borrower / Everything deal a ready board. Cards glide to
   their new places when the role changes. Customising is "lifting" cards off the board, not a dashboard builder.
3. **Motion means something.** A card moves only when its data, place or risk changed. Decorative loops are limited to
   two: the live dot and the risk rail of a card that is under 10% from liquidation.

What makes it not a generic dark crypto dashboard: an editorial serif for the few large statements (headlines only),
mono numerals that roll like an instrument, one accent colour, risk colour reserved for risk, and a light theme that is
a first-class paper-like surface rather than an inverted dark one.

---

## 2. Visual language

### 2.1 Type

| Role | Face | Where | Size / line / tracking |
|---|---|---|---|
| Display | **Instrument Serif** (via `next/font/google`, self-hosted, CSP-safe); prototype falls back to Iowan Old Style / Palatino / Georgia | Landing h1/h2, role names. Never inside data cards | h1 `clamp(2.6rem, 6.2vw, 4.9rem)` / 0.98 / −0.015em; h2 `clamp(2rem, 4.4vw, 3.4rem)` / 1.02 |
| UI | Geist (existing) | Everything else | 13 px controls, 14 px body, 15–16 px lede; card title 13/600 |
| Numbers | Geist Mono (existing), `tabular-nums`, `"zero"` | Every figure | Card hero number `clamp(34px, 9cqw, 54px)`/600/−0.035em; tile value 18/600; table 13 |
| Eyebrow | Geist Mono 11/16, 0.08em, uppercase (existing `.eyebrow`) | Labels, venue tags | — |

Italic serif in `--muted` is the second voice inside a headline ("*before the market does.*"). The serif is decision 2
for the owner; if rejected, Geist 600 at the same sizes works and nothing else changes.

### 2.2 Colour tokens

All existing variables in `app/globals.css` keep their names and values (dark and light). Risk, series and lending
colours are unchanged, so the CVD-checked long/short pair and the "colour + icon + text" rule stay valid.

New tokens (add to both theme blocks):

| Token | Dark | Light | Use |
|---|---|---|---|
| `--deep` | `#04060a` | `#e9ecf1` | Bottom of chart wells ("below the waterline"): `linear-gradient(var(--surface-2), var(--deep))` |
| `--shadow-lift` | `0 1px 0 rgb(255 255 255/.05) inset, 0 28px 70px -18px rgb(0 0 0/.85)` | `0 2px 4px rgb(16 24 40/.06), 0 30px 60px -20px rgb(16 24 40/.32)` | Lifted cards (customise, drag, sheet, hero float) |
| `--radius-card` | `18px` | same | Cards. Existing `--radius: 12px` stays for inner wells, `10px` for tiles |
| `--ease-out` | `cubic-bezier(.2,.8,.2,1)` | same | Already used inline in globals.css; name it |
| `--ease-io` | `cubic-bezier(.65,0,.35,1)` | same | Programmatic tweens (jump to liquidation) |
| `--spring` | CSS `linear()` spring, see prototype `:root` | same | Odometer digits, switch knob, card drop, shelf |
| `--t-fast / --t-base / --t-slow / --t-scene` | `120 / 240 / 420 / 700 ms` | same | The only four durations |

Risk semantics (unchanged thresholds, matching the gauge ticks): **safe** ≥ 10% away (`--safe`, check icon), **watch**
5–10% (`--risk`, warning icon), **danger** < 5% (`--liquidated`, warning icon), **liquidated** ≤ 0 (solid
`--liquidated` badge, flame icon), **unknown** (`--unknown`). Colour is never the only carrier: badge text + icon
everywhere, and position left/right of the mark is the second encoding for long/short.

One correction found while building: `--short` and `--liquidated` are nearly the same hue, so a "liquidated" bar cannot
be shown by recolouring. Swept bars are drawn as **ghosts** (26% fill + a 2 px solid cap) over a red wash. **[proto]**

Contrast: text tokens are the existing ones (already AA on their surfaces). New pairs introduced here — `--risk` text on
`--surface` in the hero number, pill text on `--risk` / `--accent` in the chart — were eyeballed, not measured;
measuring them is part of PR 1. **[plan]**

### 2.3 Spacing and grid

4 px base. Card padding 16; gap between cards 14 (10 on phones); inner gap 12; tile padding 10×12.
Board grid: 12 columns ≥ 1001 px, 6 columns 641–1000 px, 2 columns ≤ 640 px. Page max-width 1180 px (was 1152).

### 2.4 Card anatomy

```
┌─▂▂▂──────────────────────────────────────────┐   ▂▂▂  drag handle (customise mode only)
│ [icon] Title  VENUE TAG            ● live     │   header 48 px: icon chip, title, venue tag, age/status
│▌                                              │   ▌ risk rail (3 px, only when the card carries a level)
│▌ body                                         │   body: one job per card
│                                               │
├───────────────────────────────────────────────┤
│ </> provenance: how this number is made       │   footer 11 px: trust line, always present
└───────────────────────────────────────────────┘
```

- `container-type: inline-size` on every card. Internals respond to the **card's** width (container queries), not the
  viewport: the positions table becomes stacked rows under 640 px of card width, stat tiles go 4→2 columns under
  700 px, the venue tag hides under 230 px. This is what makes S/M/L real. **[proto]**
- Elevation: resting `--shadow`; hover adds a pointer spotlight (radial gradient following the cursor, opacity only);
  lifted `--shadow-lift`.
- Sizes: **S** = 3/12 columns (half width on phones), **M** = 6/12, **L** = 12/12. On phones M and L are full width.
- Trust lives in three fixed places: the non-hideable chip bar under the page title (read-only · no keys · computed
  from chain · open source · map snapshot age), each card's footer provenance line, and each card's header age.

---

## 3. Card catalogue

States every card supports (generic shell, built in the prototype — preview them from the customise tray):

| State | Look | Rule |
|---|---|---|
| live | Pulsing dot in header | Data within its freshness window |
| loading | Skeleton blocks in the body, header stays | First load only; refreshes never show skeletons |
| empty | Icon + one sentence + (where useful) one action | "No open positions on Phoenix for this wallet." |
| error | Warning icon, what failed, "last good values are kept", Retry | Never a guessed number |
| stale | Amber "stale · 7 h" badge, body desaturated to 35% and 75% opacity | Past the freshness limit (`lib/data/freshness.ts`) |

| Card | Purpose | Sizes (default first) | Mobile | Maps to today |
|---|---|---|---|---|
| **Closest to liquidation** | The one number: smallest distance, whose it is, where it dies; depth strip with every position as a dot; shortcuts to add collateral and what-if | M, L | Full width, first | `Stat` "Closest" in `Cockpit.tsx` + new strip |
| **Wallet summary** | Open positions, total size, PnL, burn/hour | M, L, S | 2×2 tiles | The 4 `Stat` tiles in `Cockpit.tsx` |
| **What if the price moves?** | Slider over the map; PnL, wiped out on the way, your positions liquidated, liquidates before you | L, M | Full width; chart 210 px; native range input | `WhatIfPanel.tsx` (`MarketSlider`, `Strip`) |
| **Positions · Jupiter Perps** | Table per venue | L, M | Stacked rows, 3-column label grid | `PositionsTable.tsx` filtered by venue |
| **Positions · Phoenix** | same | M, L | same | same |
| **Positions · GMTrade** | same shell, planned | M, L | same | new adapter **[plan]** |
| **Liquidation map** | Histogram for SOL/BTC/ETH; expands to the full map route | M, L | Full width | `HeroMap.tsx` / `LiquidationHistogram.tsx` |
| **5% move**, **10% move** | Real OI liquidated by that move, down and up | S, M | Side by side (2 per row) | `Stat` tiles in `MapView.tsx` |
| **Alerts** | Threshold, in-tab switch, Telegram switch, last alert | M, S | Full width | `InTabAlerts.tsx`, `TelegramSubscribe.tsx` |
| **Wallet groups** | Wallets with label, colour, group, closest distance | M, S | Full width | `WatchlistPanel.tsx`, `WalletGroup.tsx`, `WalletChip.tsx` |
| **Lending levels** | Debt liquidated by 5% / 10% and the step-area chart | M, L | Full width | `LendingTiles` in `MapView.tsx`, lending series of the histogram |
| **Borrow positions** | Kamino, marginfi, Jupiter Lend, Save: debt, collateral, liquidation SOL price, distance | M, L | Stacked rows | new; maths exists in `lib/lending/*` for the market side **[plan]** |
| **Pro alerts** | Waitlist form with consent | M, S | Full width | `ProAlertsWaitlist.tsx` |
| **Add collateral** | Entry point to the sheet | S, M | Half width | Button in `PositionsTable.tsx` → `AddCollateralSheet.tsx` |
| **How this is computed** | Four trust facts + link to README method table | S, M | Half width | Footer text today |

The add-collateral **sheet** stays a modal flow (4 steps). New in the preview step: dragging the amount rolls the new
liquidation price and fills the distance gauge live. **[proto, step 2 only]**

---

## 4. Role presets and customise

Presets are ordered lists of card ids plus size overrides — data, not layouts:

- **Perps trader**: closest, summary, what-if, Jupiter, Phoenix, map, 5%, 10%, alerts, add collateral, trust, wallets.
- **Borrower**: closest, lending levels, borrow positions (L), 5%, 10%, alerts, map, wallets, Pro alerts (S), trust.
- **Everything**: all cards.

Rules:

- First visit: the role is asked once, on the landing page (three role cards) or defaults to Perps trader when a wallet
  is opened directly. A wallet with only lending positions should default to Borrower. **[plan]**
- Storage: `localStorage["lg:layout:v1"] = { preset, layouts: { [preset]: { order: string[], sizes: {id: "s"|"m"|"l"} } } }`
  through the existing `createLocalStore` (`lib/hooks/localStore.ts`), so it syncs across tabs and never throws. Unknown
  ids are dropped on read; new cards added in a release are appended hidden, with a "1 new card" hint on Customise.
  Nothing leaves the browser.
- Switching a preset never destroys a customised layout: each preset keeps its own.

**Customise interaction** (how it feels: you lift the cards, the board shows its grid, you put them down) **[proto]**:

1. "Customise" → the board gets a dotted grid and a dashed outline; cards go dashed, lift (`--shadow-lift`), their
   content dims to 55% and stops taking clicks; a pill handle appears on the top edge; size and hide buttons appear in
   the header; a tray springs up from the bottom (above the tab bar on phones).
2. **Reorder**: drag the handle. The card follows the pointer at 1.02 scale with an accent ring; other cards slide out
   of the way (FLIP, 360 ms). Drop: spring settle (420 ms). Keyboard: focus the handle, arrow keys move the card one
   place; each move is announced ("Wallet summary moved to position 1 of 12").
3. **Resize**: the size button cycles the sizes that card allows; the board reflows with a view transition.
4. **Hide**: the card leaves the board and appears as a chip in the tray; click the chip to deal it back at the end.
5. **Reset preset** restores that role's default. **Done** (or leaving the page) saves.

No free-form canvas, no pixel resizing, no nested groups: order + size + visibility cover the need and cannot produce a
broken board.

---

## 5. Motion spec

Global rules:

- **Only `transform` and `opacity` animate.** Gauges use `scaleX` (today they animate `width`; change in PR 1). Bars on
  canvas are repainted, not laid out. Two deliberate exceptions, both tiny: the 14 px tick ring
  (`stroke-dashoffset`) and the stale state's `filter: saturate()` (applied once, not animated).
- **No `will-change` in CSS.** WAAPI and CSS transitions promote layers for the duration automatically. The only
  permitted manual use is setting it on a card at drag start and removing it at drag end if profiling shows a hitch.
- **Tables are never re-rendered by a tick.** A 5 s tick writes text nodes and CSS variables only; row order changes
  only on a 20 s refresh, and then with FLIP.
- **Charts repaint on demand**: one `requestAnimationFrame` per chart per frame at most, and only while the canvas is on
  screen (IntersectionObserver).
- **Scroll**: CSS scroll-driven animations where the effect is pure presentation (progress bar, card deck);
  one passive, rAF-throttled scroll handler for the story because it computes numbers. No scroll-jacking, no smooth-scroll
  library: native scrolling only.
- **Reduced motion**: `prefers-reduced-motion: reduce` sets `data-motion="reduce"` on `<html>` before paint (same
  inline script that sets the theme). Every effect below has a stated calm fallback. The prototype exposes the switch
  in the header to demo them; whether production also ships a manual switch is decision 5.

| # | Effect | Trigger | Duration · easing | What moves | Technique | Reduced-motion fallback |
|---|---|---|---|---|---|---|
| M1 | Hero rise | Page load | 700 ms · ease-out, 70 ms stagger | Opacity, translateY 18 px | CSS transition | Static |
| M2 | Hero tilt | Pointer over hero (hover devices) | 500 ms · ease-out | `rotateX/Y` ≤ 7° on the card stack, floating card at `translateZ(60px)` | CSS vars set from one pointermove | Flat, no tilt |
| M3 | **The Sweep** (story) | Scroll through a 380 vh section with a sticky stage | Scroll-linked | Price line, ghosting bars, red wash, counters, 4 captions cross-fading (420 ms) | Passive scroll → rAF → canvas paint; text via `textContent` | Section becomes normal flow: all four captions listed, chart drawn once at the −10% state |
| M4 | Reading progress | Scroll | Scroll-linked | 2 px bar `scaleX` | `animation-timeline: scroll(root)` under `@supports` | Hidden |
| M5 | **Deck un-fan** | Deck enters viewport | Scroll-linked, `entry 0% → cover 42%` | 7 mini cards from a fanned pile (translate, rotate ≤ 10°, scale .86) to their grid cells | `view-timeline` on the deck, `animation-timeline: --deck`; unsupported browsers show the final grid | Final grid |
| M6 | Section reveal | Enters viewport | 700 ms · ease-out | Opacity, translateY | IntersectionObserver adds a class once | Static |
| M7 | **Route morph** | Navigation home ↔ cockpit ↔ map | Named groups 460 ms · ease-out; root old 220 ms out, new 420 ms in | The map card is one shared element across all three routes (`view-transition-name: c-map`); everything else cross-fades with a 14 px rise; the top bar is excluded | View Transitions API | Instant swap |
| M8 | Board deal-in | First cockpit open | 700 ms · ease-out, 45 ms stagger by card index | Opacity, translateY 26 px, scale .97 | CSS animation, class removed after | Static |
| M9 | **Preset re-deal** | Role change, hide, show, resize, reset | 460 ms · ease-out | Every card glides/resizes to its new cell; leaving cards fade | View Transitions API, one name per card (`c-<id>`) | Instant |
| M10 | Drag reorder | Handle drag in customise | Neighbours 360 ms · ease-out; drop 420 ms · spring | Dragged card follows pointer; neighbours FLIP | Pointer events + WAAPI (view transitions block input, so not used here) | Card still follows the pointer; neighbours jump |
| M11 | Customise tray | Enter/leave customise | 420 ms · spring | translateY, opacity | CSS transition | Appears |
| M12 | **Odometer** | A live number changes | 700 ms · spring per digit | Digit columns `translateY`; whole value tints green/red for 900 ms | Per-digit column, transform only; a visually hidden text node carries the value for screen readers | Text swap, no tint |
| M13 | Gauge and depth dots | Tick | 600–700 ms · ease-out / spring | `scaleX`, `translateX` | CSS transition | Jump |
| M14 | Map grow | Chart first on screen; market/series/window change | 1100 ms · ease-out | Bars rise in a wave outward from the mark | Canvas, progress per bar from distance to mark | Drawn complete |
| M15 | What-if drag | Range input | Immediate | Line, ghost bars, wash, tiles | Canvas repaint per input event, no fetch | Same (it is direct manipulation) |
| M16 | Jump to first liquidation | Button | 900 ms · ease-in-out | Slider value tween | rAF | Value set at once |
| M17 | **Liquidation thud** | What-if crosses one of *your* liquidation prices | Shake 320 ms, flash 520 ms | Card translateX ≤ 5 px, red overlay opacity .22 → 0, badge flips to Liquidated | Existing `thud` / `flash` keyframes | No shake/flash; badge and an `aria-live` message only |
| M18 | Risk rail breathe | Card level is watch or danger | 2.6 s loop | Opacity of a 3 px rail | CSS animation | Solid rail |
| M19 | Pointer spotlight | Hover a card | 240 ms fade | Radial gradient position (CSS vars), opacity | One delegated pointermove | Off |
| M20 | Tick ring | Always (header) | 5 s linear loop | Ring fills until the next mark | SVG dash offset | Full ring, static |
| M21 | Cluster bars | Map page open | 800 ms · ease-out | `scaleX` of row background | CSS transition | Final width |
| M22 | Waitlist check | Submit | 420 ms · ease-out | Check path draws, label changes | SVG dash | Label change |
| M23 | Sheet | Open | 320 ms · ease-out; backdrop 200 ms | translateY 28 px, scale .98, opacity | `<dialog>` + CSS | Appears |

Performance budget: no long task above 50 ms from a tick; chart paint under 4 ms at 1440 px (≈ 240 bins); view
transitions limited to ≤ 16 named elements. These are targets to verify with the Performance panel on the real app in
each PR — the prototype was checked for correctness and layout, not profiled. **[plan]**

---

## 6. The signature moments

1. **The Sweep.** You scroll; SOL falls from $60.31. A blue line travels left across 2,827 real positions. Each long it
   passes turns into a ghost with a red cap, a wash rises behind the line, and three large mono counters run: price,
   move, and "longs liquidated on the way" (to $4.87M at −10%, about $12.5M at −22% in the 2026-12-08 12:34 UTC
   snapshot). Four serif captions hand over at 16%, 50% and 78% of the section. At the end a marker appears — the demo
   wallet's long — with "$3.70M in 228 positions goes before it", and the call to action.
2. **The deck.** Seven cards lie fanned in a pile. As the section scrolls in, they slide apart into a grid, purely from
   scroll position. Below, three role cards. Choosing one opens the cockpit already dealt for that role.
3. **One map, three places.** The hero's map card, the cockpit's map card and the full map page are the same element to
   the eye: "Open cockpit" shrinks it into its board cell; "Open full map" grows it to the page. No page ever "loads".
4. **Re-deal.** Click Borrower: positions cards fade, lending cards arrive, and every card that stays glides to its new
   cell in one 460 ms movement. The same motion answers hide, show, resize and reset.
5. **Instrument numbers and the thud.** Every 5 s the header ring completes and the changed digits roll, tinted by
   direction. Drag the what-if line through your liquidation price: the card takes one short hit, flashes, and the
   badge reads Liquidated.

---

## 7. Landing narrative

| Beat | Content | Motion |
|---|---|---|
| 1. Promise | "Know your liquidation price *before the market does.*" Address field (pre-focused on desktop), three trust items. Right: tilted map card with the floating "Closest to liquidation" card | M1, M2, M14 |
| 2. The book | "Every bar is *real money.*" — count of positions, "decoded from chain, not modelled" | M3 step 1 |
| 3. The move | "Now the price *starts to fall.*" | M3 step 2 |
| 4. The cascade | "Liquidations *feed liquidations.*" — the −10% number | M3 step 3 |
| 5. You | "Where are you *in this queue?*" — marker + CTA | M3 step 4 |
| 6. Cards | "Every feature is a card. *Deal your own hand.*" — deck, then three role presets | M5, M6 |
| 7. Proof | "Read-only. *Checkable.*" — no keys; computed from chain (189 prices within $0.005); age always shown; MIT | M6 |

The example-wallet buttons from today's home page move under the address field as a second row (not in the prototype;
real public example addresses must not appear in design files). The story section uses the latest snapshot already
fetched for `HeroMap`, so it adds no request.

---

## 8. Implementation plan for this codebase

### 8.1 Library choices

Preference order was: platform first, then the smallest MIT package.

| Need | Choice | Version | Size | Why |
|---|---|---|---|---|
| Route and board transitions | **View Transitions API** via `document.startViewTransition` (as shipped: no React `<ViewTransition>`, no Next flag; see R3) | Next 15.5, React 19.2 stable | 0 KB | Shared-element morphs without a library. Chrome/Edge 111+, Safari 18+, Firefox 144+ for same-document; older browsers get an instant swap |
| Scroll-linked presentation | **CSS scroll-driven animations** (`animation-timeline`) under `@supports` | — | 0 KB | Chrome/Edge 115+, Safari 26+; Firefox shows the final state |
| Reveal on scroll | IntersectionObserver | — | 0 KB | Already enough |
| Drag reorder | **Hand-rolled** pointer + FLIP (≈ 60 lines, as in the prototype) — or `@dnd-kit/core` 6.3.1 + `@dnd-kit/sortable` 10.0.0, MIT | — | 0 KB, or ≈ 15 KB gzip **[estimate]** | The board is a single sortable list. dnd-kit only if touch auto-scroll and screen-reader drag instructions are wanted out of the box (decision 4) |
| Rolling numbers | **Hand-rolled** odometer (≈ 25 lines) — alternative `@number-flow/react` 0.6.2, MIT | — | 0 KB, or ≈ 8 KB gzip **[estimate]** | Our numbers have fixed formats; the simple column roll suffices |
| Springs | CSS `linear()` easing | — | 0 KB | No JS physics needed |

Considered and not proposed:

- **motion** (formerly framer-motion) 15.0.2, MIT: good, but the `m` + `LazyMotion` path still adds ≈ 5 KB + 15 KB gzip
  **[estimate from its docs]** and everything it would do here (layout animation, presence) is covered by View
  Transitions + WAAPI. Revisit only if Firefox-without-view-transitions polish becomes a requirement.
- **lenis** 1.3.30, MIT, ≈ 5 KB gzip **[estimate]**: smooth-scroll hijacking. Rejected: it fights native scrolling,
  costs main-thread time on a data page and is an accessibility risk.
- **gsap** 3.15.1: licence is GreenSock's "Standard 'no charge' license" (npm `license` field), **not an OSI licence**.
  Free to use, but with usage restrictions and no right to relicense, which sits badly next to an MIT repo that others
  fork. Rejected on licence; not needed technically.

CSP: nothing above adds a script origin, inline style injection beyond what `style-src 'unsafe-inline'` already allows,
or a font origin (`next/font` self-hosts Instrument Serif).

### 8.2 Component map

New:

- `components/card/Card.tsx` — shell: header, risk rail, footer provenance, state overlay (`loading|empty|error|stale`),
  `view-transition-name`, edit tools. `components/card/registry.ts` — id → `{ title, venue, icon, sizes, component }`.
- `components/board/Board.tsx` (grid + FLIP drag + keyboard), `CustomiseTray.tsx`, `PresetSwitch.tsx`;
  `lib/layout/presets.ts`, `lib/layout/store.ts` (on `createLocalStore`).
- `components/ui/Odometer.tsx`, `components/ui/TickRing.tsx`.
- `components/home/SweepStory.tsx`, `components/home/Deck.tsx`.
- `components/cards/*` — thin wrappers that put existing components inside `Card`.

Existing → card:

| Existing | Becomes |
|---|---|
| `cockpit/Cockpit.tsx` (511 lines: data loading + page layout) | Keeps data loading and context; its JSX layout is replaced by `<Board>`. The 4 `Stat`s split into Closest and Summary cards |
| `cockpit/PositionsTable.tsx` | One instance per venue inside a Positions card; add container-query stacked rows |
| `cockpit/WalletGroup.tsx`, `watchlist/*` | Wallet groups card (the `/wallets` page stays as the full manager) |
| `whatif/WhatIfPanel.tsx` | What-if card, unchanged logic; add thud on crossing (keyframes exist) |
| `map/LiquidationHistogram.tsx`, `HeroMap.tsx`, `MapView.tsx` | Map card + full route; `Stat` tiles become the 5% / 10% cards; `LendingTiles` becomes the Lending levels card |
| `alerts/InTabAlerts.tsx`, `TelegramSubscribe.tsx` | Alerts card |
| `waitlist/ProAlertsWaitlist.tsx` | Pro alerts card |
| `collateral/AddCollateralSheet.tsx` | Unchanged flow; restyled sheet; entry card |
| `app/design/page.tsx`, `components/design/MultiWalletPreview.tsx` | Remove once the board ships |

Chart rendering: the histogram is SVG today (one `<rect>` per bin). Keep SVG for the map page (hover, a11y, link-card
parity) and animate growth with one CSS transform per bar group; use the canvas renderer from the prototype only for the
scroll story, where every frame repaints ~240 bars. Decide after measuring (risk R2).

### 8.3 Order of work (4 PRs)

1. **Tokens and card shell.** New tokens, `Card`, state overlay, gauge `width → scaleX`, Odometer + tick ring on the
   existing cockpit numbers, reduced-motion attribute script, measured contrast for new pairs. No layout change.
   Done when: existing pages look the same except cards/gauges/numbers; `npm test` and typecheck pass; screenshots
   regenerated.
2. **Board and presets.** Registry, presets, layout store, `Board` replacing the cockpit layout, preset switch with view
   transitions, customise mode (hide/size/reorder, keyboard, tray). Done when: three presets work on a real wallet at
   1440 and 375; layout survives reload and a second tab; an unknown id in storage is ignored (unit test).
3. **Routes and map.** Route transitions (as shipped: hand-rolled `startViewTransition` wrapper, R3), shared `c-map` element across home/cockpit/map, map page in the
   new shell, lending levels and 5%/10% as cards, map grow animation. Done when: back/forward work with transitions;
   Firefox without the API navigates normally.
4. **Landing.** Serif (if approved), hero, Sweep story, deck, role cards, proof. Done when: the story's numbers equal
   `swept()` computed from the same snapshot in a unit test; reduced-motion renders the stacked version; Lighthouse
   mobile performance is not below the current home page.

Stopping rule: if PR 2's view-transition re-deal drops frames with a real 20-row positions table (Performance panel,
4× CPU throttle), switch re-deal to FLIP via WAAPI (already written for drag) before going further.

### 8.4 Risks

| # | Risk | Handling |
|---|---|---|
| R1 | View transitions snapshot every named card; a 5 s tick landing mid-transition shows a stale frame for ≤ 460 ms | Defer tick application while `document.activeViewTransition` exists |
| R2 | Canvas vs SVG for the map: canvas loses per-bar DOM for a11y and tests | SVG stays the source of truth on the map page; canvas only in the story, with an `aria-label` summary |
| R3 | ~~`experimental.viewTransition` is an experimental Next flag~~ **Resolved 2026-12-08 (owner): not shipped.** The flag switches production to the react-experimental channel (+12 kB shared JS). | Stable React. Route morphs use `document.startViewTransition` around `router.push` on our own links (`lib/ui/routeTransition.ts`, `components/ui/RouteTransition.tsx`); the re-deal uses the same API directly. Back / forward are not animated. Reduced motion and browsers without the API take the plain navigation path. Numbers in `MEASUREMENTS.md` §5 |
| R4 | Sticky story on phones with dynamic toolbars | Uses `svh`; verified at 375×812 in headless Chrome only — check on a real phone (the README already notes phones are untested) |
| R5 | Container-query stacked tables change Playwright selectors in `scripts/screenshots.mjs` | Update in PR 2 |
| R6 | Serif adds a font file (~20–30 KB woff2 **[estimate]**) on the landing | `display: swap`, landing only, subset latin |
| R7 | Borrow positions card needs per-wallet lending reads that do not exist yet | Ships as "planned" state until the adapters exist; presets work without it |
| R8 | More cards = taller phone page (prototype perps preset ≈ 4,700 px at 375) | Presets on phones start with fewer cards; the rest sit in the tray |

---

## 9. What was verified in the prototype

Headless Chrome (system Chrome through the repo's `playwright-core`), no console or page errors:

- 1440×900 dark and light: landing, four story positions, deck, cockpit in all three presets, customise mode, a real
  pointer drag (summary moved before closest; order persisted), state preview, what-if jump to first liquidation,
  collateral sheet, map page.
- 375×812 touch: landing, story, cockpit, customise; horizontal overflow 0 px.
- `prefers-reduced-motion: reduce`: story renders as a stacked static section.

Not verified: Safari and Firefox rendering, real-device touch drag, frame timing, screen-reader output, measured
contrast of the new colour pairs.
