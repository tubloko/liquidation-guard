# Waterline redesign — prototype and spec (2026-12-08)

- [`SPEC.md`](SPEC.md) — concept, visual language, card catalogue, presets, motion spec, implementation plan.
- [`prototype/index.html`](prototype/index.html) — one self-contained file. No build, no network requests.

Nothing in the app was changed; these three files are the whole change.

## Open it

Double-click `prototype/index.html`, or:

```
open "docs/design/2026-12-08-redesign/prototype/index.html"
```

Use a current Chrome or Edge for the full effect (view transitions + scroll-driven CSS). Safari 26 should show the same;
Firefox shows everything except the deck un-fan and the progress bar, with instant route changes. Only Chrome was tested.

## What to click

1. **Scroll the landing slowly.** The hero tilts with the pointer. Then the sticky story: your scroll moves the SOL
   price, bars drain, the counters run, four captions hand over. Keep scrolling: the card deck un-fans.
2. **Pick a role card** (Perps trader / Borrower / Everything) or press **Open cockpit**: the hero map card morphs into
   its place on the board.
3. In the cockpit, **switch presets** in the top right: cards glide to new places.
4. **Customise**: drag a card by the pill on its top edge (or focus the pill and use arrow keys); use the two header
   buttons to resize or hide; re-add hidden cards from the tray; try **Preview state** (loading / empty / error /
   stale); **Reset preset**; **Done**. Reload: the layout is still there (localStorage).
5. **What-if card**: drag over the chart, or press **Jump to first liquidation** and watch the card take the hit.
6. **Add collateral** (in "Closest to liquidation"): drag the amount, the new liquidation price rolls.
7. **Open full map** on the map card: it grows into the map page. Switch SOL/BTC/ETH, Perps/Lending/Both, the window,
   hover the bars. **Back to cockpit** shrinks it back.
8. Wait 5 s anywhere: the header ring completes and the changed digits roll.
9. **Reduce motion** switch in the header: every effect falls back (the story becomes a normal stacked section). The
   sun icon switches light/dark.
10. Narrow the window to 375 px (or use device emulation): bottom tab bar, two S cards per row, stacked position rows.

## What is real and what is not

- Real: SOL, BTC and ETH liquidation buckets, marks and totals from the `origin/data` snapshot generated
  2026-12-08 12:34 UTC (aggregates only). Every "liquidated by a move" number is computed from them in the page.
- Synthetic: the wallet (`7Gde…VxKt` is not a real address), its four positions, the wallet group list, borrow rows.
- Sample: the lending figures and the lending chart shape ($350.7k / $7.74M / $304M are copied from the existing
  screenshot, not from a current snapshot).
- Simulated: the 5 s mark ticks are a random walk.

## Five decisions for the owner

1. **Direction.** Go with "Waterline" (scroll-as-price story + dealt cards), or keep the current look and take only the
   card system?
2. **Serif headlines.** Add Instrument Serif (self-hosted through `next/font`, landing only) for the large statements,
   or stay all-Geist?
3. **How far customising goes in v1.** Order + size + hide per preset, as prototyped — or presets only first, customise
   in a later PR?
4. **Dependencies.** Zero new packages (hand-rolled drag and odometer, as in the prototype), or allow `@dnd-kit`
   (MIT, ≈ 15 KB gzip, estimate) for sturdier touch drag and built-in screen-reader instructions? GSAP is not
   recommended: its licence is not an open-source licence.
5. **Motion switch in production.** Follow the system setting only, or also ship a visible "Reduce motion" switch in
   the header/footer as in the prototype?
