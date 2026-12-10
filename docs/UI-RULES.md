# UI rules: text and visuals

Read this before you add or change any text or styling in the app. The rules come from the
2026-12-08 copy and density review, which found 880–1,090 words on a single-position page,
about three quarters of them repeating something already on screen. Follow them as you write;
then a whole-site review is not needed again. `test/uiCopy.test.ts` enforces the checkable part.

## Product: simple first

The product will keep growing; the screen must not. A new feature ships as an opt-in card,
a preset, or a step inside an existing flow — never as one more block on every default view.

1. **The default view answers one question:** how close is each position to liquidation, and
   what can I do about it. Anything else is a card the user adds or a preset that includes it.
2. **One job per screen.** The cockpit watches, a sheet acts, the map explores, Method explains.
   Do not mix them.
3. **A new feature names its user and its trigger** (which preset, which moment) before it is
   built. If it has neither, it goes behind "More cards".
4. **Hide what does not apply.** No empty cards for venues the wallet does not use; no controls
   for actions the viewer cannot take.
5. **When in doubt, leave it out of the default** and watch the feedback.
6. **Phones get the phone view** of `/w/<wallet>` (`components/phone/PhoneView.tsx`, rules in `lib/layout/phone.ts`):
   the closest position (or the one an alert named) with its one action, one row per other position, "Full view" for
   the board. Nothing else goes into it; a new card lives on the board.

## Text

1. **Numbers first.** A label is 1–3 words; the number is the content.
   "Burn / h $1.20", not "Burn per hour · fees + funding you pay".
2. **Say it once.** One idea per card, one place per number. If another card already shows
   the value, link or highlight; do not repeat it in a sentence.
3. **Cut sentences that describe the screen.** "It is highlighted below", "SOL at the current
   mark", "Drag to see" next to a chart that obviously drags.
4. **Method lives in one place.** "How this is computed" goes in the card's info popover and
   the Method page, never in a card footer or a paragraph under a card.
5. **A trust claim once per page.** "Read-only", "no keys", "computed from chain",
   "open core" appear in the footer and the proof section only.
6. **Two text tiers only.** Warning (amber icon, ink colour, 13 px, always visible) and data.
   No third tier of small grey prose.
7. **Warnings state the consequence, not the mechanism.** "Map 7 h old: open-interest numbers
   may be out of date", not "the collector is a GitHub schedule, which can run late". Never
   name our infrastructure (GitHub, Vercel, QStash, Upstash, Redis) in the UI.
8. **Error pattern:** what failed · what may be wrong · Retry/Retrying.
   "Could not read Phoenix. Open positions may be missing. Retrying."
9. **One name per thing** (table below). Add a row before introducing a new term.
10. **Sentence case.** No uppercase eyebrow above a title that says the same thing. A header tag
    only when it is a real venue or market (Jupiter Perps, Phoenix, SOL).
11. **No debug output** in the UI ("2 account reads + 9 listing scans").
12. **No AI tells:** colon-chained explanations, "simply", "in short", "just", "seamlessly",
    hedging pairs, lists of three for rhythm ("built, guarded, simulated and shown"),
    "Nothing was guessed", "real" as an intensifier.
13. **Safety text is never cut, only moved up and shortened.** What is signed, what leaves the
    browser, when alerts stop: keep these visible at the moment of the decision.

Limits: a button is 1–3 words; a card title 1–3 words; a sentence in the UI ≤ 20 words; a
visible paragraph ≤ 2 sentences. Longer explanations belong on the Method or Privacy page.

### One name per thing

| Use | Not |
|---|---|
| Wallets | Wallet groups · watchlist · Watched wallets · Manage wallets |
| Burn / h | Burn per hour |
| Distance | Distance to liq. · from liquidation · to liquidation |
| Liq. price (tables) / liquidates at (sentences) | liquidation price · liquidated at · first to go at |
| Liquidated | Wiped out · force-sells · no longer exists · unwinds |
| Before you | Liq. first · Liquidates before you · goes before it |
| Map | market map · liquidation map · map snapshot |
| Biggest walls | Largest clusters · liquidation walls · clusters |
| Replay (a price move over a stored map) | cascade animation · playback · simulation |
| Full map | Open full map · Open the full map |
| Preview (watch-only) / the action name (owner) | Preview add · connect to add collateral |
| Reduce (close part of a Jupiter position's size) | Close part · Partial close · Decrease · Reduce size |
| Add margin (Hyperliquid's name; Reduce also names its partial close) | Add collateral on a Hyperliquid row · Top up |
| Tab alerts | in-tab · in this tab |
| Watch · Danger · Imminent (alert tiers) | Liquidation risk · critical · liquidation close |
| Auto (default alert line per protocol) | default threshold · smart |
| Retrying. | It retries on its own |
| If liquidated · penalty | Liquidation cost · bonus · premium · liquidation fee (GMTrade's own name, "fee", is kept) |
| Open core (MIT): the public library, linked through `CORE_REPO_URL` (`lib/brand/name.ts`) | Open source · open-source code (the app itself is not public) |

## Visuals

1. **Separate with space and surface tone, not lines.** A card is a surface on the page
   background; it needs no outline. Inside a card, group with spacing and a slightly different
   surface, not a box.
2. **A stroke has to earn its place.** Allowed: form inputs and their focus ring; the
   keyboard focus outline everywhere; a state outline that carries meaning (danger, selected);
   row separators in a table with 4+ columns. Not allowed: outlines on cards, tiles, chips that
   are not interactive, decorative frames, a box inside a box.
3. **One stroke level per area.** If a container already has an edge, nothing inside it gets one.
4. **No hairline under every header or above every footer.** Space does that job.
5. **Five type sizes:** 11 mono (labels), 13 (body and controls), 15 (emphasis), 20 (tile
   values), 28+ (page and hero numbers). No 11.5 / 12 / 12.5 side by side.
6. **Chips and badges are rare.** A badge marks a state the user must notice (Danger, Stale).
   Not a label for something the layout already says.
7. **Empty and unavailable cards collapse** to one line: icon · title · sentence · Retry.
8. **Motion carries meaning** (a number changing, a card arriving), never decoration, and
   every effect has a calm fallback under Reduce motion.
9. **Depth instead of lines.** Three elevation tokens, each a tight contact shadow plus a wide
   ambient one (`app/globals.css`, both themes). `--elev-1`: a card at rest. `--elev-2`: a card
   under the pointer or a lifted card (hover adds a slightly lighter top in dark; pressed settles
   back to 1). `--elev-3`: anything that floats over content: popover, tooltip, sheet, dialog,
   on the `--raised` surface. One elevation per area: tiles, rows, wells and chips inside a card
   stay flat (a clickable row answers hover with a tone step), table rows never get a shadow.
   Hover changes shadow and tone only; a transform lift is skipped under Reduce motion. No glow,
   no coloured shadows, no inset highlight line.

## Ask Krok: the one exception

Owner 2026-12-10: everything AI gets its own look, "accented, gradiented, animated, magic dust", so it is noticed.
This is the only place where Visuals 8 (decorative motion) and 9 (glow, coloured shadows) do not apply.

1. **Scope: `[data-ask]` only.** Gradients, glow and sparkles live on elements that carry `data-ask` or sit inside
   one (header entry, ✦ card entry points, the panel, the home page Ask line). Nothing else on the site borrows them.
2. **One stylesheet, one palette.** All of it is in `components/ask/ask.css` and goes through the `--ai-*` tokens,
   defined for every theme. No `--ai-*` and no `ask-*` animation in `app/globals.css` or in a component outside
   `components/ask/`; no hard-coded colour in Ask components either.
3. **Text stays AA** in every theme: ink on the gradient (`--ai-ink`), gradient text on the surfaces.
4. **Motion is decoration, so it must cost nothing and stop on request.** CSS animations only (no canvas, no script
   loop); every loop pauses in a hidden tab (`--kl-play`); under Reduce motion (site switch or system setting) every
   Ask animation is off and the sparkles are static.
5. **Meaning keeps its colours.** Risk levels, Long / Short and PnL inside an answer use the normal tokens, never the
   AI gradient. The text rules above apply to Ask copy unchanged.

`test/askLook.test.ts` enforces 1, 2, 3 and the stop rules of 4.

## Use the primitives

Buttons, links that look like buttons, chips, badges, pills, tiles, wells, inputs, segmented controls, level boxes,
card surfaces and modal shells are components in `components/ui/` with fixed variants (`docs/ui-components.md`).
Pass props (`<Button variant="ghost" size="sm" icon>`); `className` is for layout only. Never write their classes
(`btn …`, `badge`, `tile`, `card` …), a stroke utility (`border`, `ring`, `outline`, `divide-`) or a hex / rgb colour
in a component outside `components/ui/`. Card surfaces get the pointer spotlight via the primitive (`Surface`); tiles,
rows and floating layers do not. A real exception (a table row separator, a state outline, a data colour) goes into
the allow-list of `test/uiPrimitives.test.ts` with its reason; a size that repeats a third time becomes a variant.
