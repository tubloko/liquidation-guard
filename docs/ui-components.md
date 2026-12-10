# UI components: reuse decision and the primitives

2026-12-09. The basic UI elements are shared React components with fixed variants (`components/ui/`), instead of
CSS classes written by hand in every file. The classes in `app/globals.css` stay as their implementation; callers
pass props. `test/uiPrimitives.test.ts` enforces it (see "Guard").

## Reuse check (before building)

What we needed, measured in this repo on `feature/waterline` (HEAD 29b24a0):

| Need | State before | Gap |
|---|---|---|
| Buttons, chips, badges, pills, tiles, wells, inputs, segmented control | CSS classes (`.btn`, `.seg` …) applied by hand in 36 files, 158 class lines | no fixed variants; size overrides (`!min-h-7 !w-7`, `!w-[30px]`) repeated by hand |
| Dialog (RPC settings) and two sheets (add collateral, Kamino) | own markup, Escape handled (RPC: `useModal`; sheets: own effect), backdrop click closes, add-collateral focuses its input | **no focus trap, no focus return on close**, background not inert; the three shells duplicated their backdrop/panel markup |
| Popover (card "i") | `InfoPopover`: Escape and outside click close, focus returns to the button | none |
| Switch (tab alerts, motion) | `role="switch"` + `aria-checked` buttons | none |
| Segmented control | `role="group"` + `aria-pressed`, or `role="tablist"` + `aria-selected` buttons | tablists have no arrow-key roving focus (Tab reaches every tab) |
| Bundle | First Load JS `/` 209 kB, `/w/[address]` 276 kB | budget: do not grow meaningfully |
| CSP | `lib/security/csp.mjs`: `style-src 'self' 'unsafe-inline'` | inline styles from a library would be allowed |
| React | 19.2.9 | |

Candidates inspected (npm registry, 2026-12-09; all MIT, repository github.com/radix-ui/primitives, peer React
`^16.8 || ^17 || ^18 || ^19`, no install scripts in the package or its dependencies):

| Package | Version | Size (minified / gzip, measured: rolldown bundle of the package with React external) | Would fix |
|---|---|---|---|
| `@radix-ui/react-dialog` | 1.3.4 | 43.4 kB / 14.3 kB (pulls react-remove-scroll, focus-scope, dismissable-layer, portal, presence) | focus trap + return, inert background, scroll lock |
| `@radix-ui/react-toggle-group` | 1.2.4 | 25.3 kB / 8.4 kB (roving-focus, direction) | arrow-key roving focus in segmented controls |
| `@radix-ui/react-slot` | 1.5.3 | 3.6 kB / 1.6 kB | `asChild` for button-styled links |
| `@radix-ui/react-popover`, `react-tooltip`, `react-switch` | 1.3.4, 1.4.4, 1.4.4 | (popper-based; not measured) | nothing we lack |

shadcn/ui is not a package: it copies Radix-based component source into the repo with Tailwind classes, so it brings
the same Radix dependencies plus a second class vocabulary next to ours.

**Decision: own thin components over our existing classes; no new dependency.**
- The RPC dialog is opened from the header on every page, so Radix Dialog would add about 14 kB gzip to the shared
  First Load JS of `/` and `/w` (about 7% of `/`) to fix one gap (focus containment) that a 30-line hook fixes.
- Toggle-group's arrow-key navigation is a nicety, not a gap: every option is reachable with Tab and has its state
  (`aria-pressed` / `aria-selected`). Not worth 8 kB.
- `asChild` is not needed: `ButtonLink` renders our router link (`TLink`) or a plain anchor itself.
- The focus gap is fixed in our own `Dialog`/`Sheet` shell (commit "Modal shells: keep focus inside, return it on
  close"): focus moves into the panel on open (the sheets keep focusing their amount input), Tab and Shift+Tab wrap
  inside the panel, focus returns to the opening control on close. Escape and backdrop click behave as before.

## The primitives

| Component | File | Props (fixed variants) | Class it owns |
|---|---|---|---|
| `Button` | `components/ui/Button.tsx` | `variant`: primary · secondary (default) · ghost; `size`: xs 28 · sm 30 · md 36 (default) · lg 46; `icon` (square) | `.btn`, `-primary`, `-ghost`, `-xs`, `-sm`, `-lg`, `-icon` |
| `Fab` | same | none: the one floating action button (Feedback), primary lg pill, fixed bottom-right above the safe area, `--elev-3`, hidden while any `aria-modal` dialog or sheet is open and in print | `.fab` |
| `ButtonLink` | same | as Button + `href`; "/…" → `TLink` (view transition), `transition={false}` → plain `next/link`, other hrefs → `<a>` | same |
| `buttonClass()` | same | the class list, only for an element that is neither a button nor a link (the connected-wallet label) | same |
| `Chip`, `ChipButton` | `components/ui/primitives.tsx` | static label / small inline action; ChipButton `level` (watch · danger …): level tint, ink text, icon in the level colour (the market pulse chip) | `.chip`, `button.chip[data-level]` |
| `Badge` | same | `level`: safe · watch · danger · liquidated · unknown; none = neutral | `.badge` (+ `data-level`) |
| `Pill` | same | `side`: long · short | `.pill`, `-long`, `-short` |
| `LevelBox` | same | `level`, `as`: div · li | `.lvl-box`: level-coloured state outline + tint (was five copies of an inline style) |
| `Tile` | same | `as`: div · section · p · span; optional `label` / `value` / `valueClassName` / `sub` slots (the `.k` / `.v` / `.s` stat layout) | `.tile` |
| `Well` | same | — | `.well` |
| `Field`, `Select`, `TextArea` | same | `invalid` (→ `aria-invalid`); TextArea: multi-line, resizes vertically; Select draws its own chevron 12 px from the edge and keeps 34 px of right padding for it | `.field`, `.field-area`, `select.field` |
| `ToggleChip` | same | `pressed` (→ `aria-pressed`): one of several on/off options, 30 px tall; pressed = selected-state outline + accent tint | `.chip.chip-toggle` |
| `Segmented` | same | `mode`: pressed (group, `aria-pressed`) · tabs (tablist, `aria-selected`) · nav (links, `aria-current`); `options`, `value`, `onChange`, `disabled`, `itemClassName` | `.seg` |
| `Surface`, `useSpotlight` | `components/ui/Surface.tsx` | `variant`: card (`.wcard`, default) · panel (`.card`); `as`; `plain` (no surface: the same component used as a card body) | `.wcard`, `.card.spot` |
| `Dialog`, `Sheet` | `components/ui/Sheet.tsx` | `labelledBy`, `heading`, `onClose`, `locked` (signing: both ways to close disabled) | backdrop + `.card[role=dialog].sheet-in` |
| `Drawer` | same | as Sheet; a panel on the right edge (Ask Krok from 768 px): no dimmed backdrop, the page stays visible and clickable, a press outside (except `[data-drawer-keep]`) or Escape closes it, focus contained and returned | `.card[role=dialog].drawer-in` |

**Themes.** `<html data-theme>` takes `dark` (default, also with nothing stored), `light`, `ember` and `graphite`
(`lib/ui/theme.ts`; token blocks in `app/globals.css`). `ThemeSwitcher` (header, `components/ui/ThemeSwitcher.tsx`): a
two-tone disc that opens a radio group of theme tiles; pointing at or focusing a tile previews the theme on the page,
Enter / Space / click keeps it, Escape or leaving puts the previous one back. `ThemePicker` (footer) is the same choice as
a `Select`. A tile draws another theme's colours through `.theme-scope[data-theme]`, never with literals. A new theme
needs a complete token block and must pass `test/contrast.test.ts` (AA text, 3:1 marks, level / accent / side colours
apart for normal and red-green colour-blind vision; a floor is never lowered to let a theme in). Compare themes with
`scripts/theme-screenshots.mjs`.

`className` on a primitive is for layout only (margin, flex, width, grid placement). Remaining size overrides, left
as they were (pixel-identical) and listed here so they are not copied: the wallet-add row uses `!min-h-10` on a
field and two buttons (40 px, matching each other); some fields use `!min-h-8` / `!min-h-9` and padding for an
inline icon. A size that repeats a third time becomes a variant.

**Spotlight.** Every card-level surface (elevation 1) is a `Surface`, and every `Surface` has the pointer spotlight:
board cards, landing deck cards, role cards, proof cards, the hero example card, the hero map panel, /map chart card, the Wallets list panel, the waitlist panel. Not on tiles, wells and rows inside a card, and not on
dialogs, sheets, popovers or the wallet menu (elevation 3). Mouse only (`pointerType === "mouse"`, CSS
`@media (hover: hover)`), off under Reduce motion (in-app switch and system setting: the head script sets
`data-motion`, CSS hides the layer, the hook returns early), one rect read and two custom properties per animation
frame, opacity only in CSS.

## Guard

`test/uiPrimitives.test.ts`, for TSX outside `components/ui/`:
- no class a primitive owns (`btn*`, `chip`, `badge`, `pill*`, `tile`, `well`, `field`, `seg`, `lvl-box`, `card`,
  `wcard`, `spot`) in any `className` (string, template literal, nested ternary, helper call);
- no Tailwind stroke utility with a width (`border`, `border-[trblxy]`, `border-N`, `ring`, `ring-N`, `outline`,
  `outline-N`, `divide-*`);
- no hard-coded colour (`#hex`, `rgb()`, `hsl()`), Open Graph images excepted (Satori has no CSS variables);
- exceptions only through `ALLOW`, each with a reason and an exact count (a ratchet; stale entries fail too).
  Today: table row separators (MapView 2, WhatIfPanel 1), danger outlines of the sheet error boxes (2), selected
  state rings in Wallets (4), the wallet menu's `.card` (a popover), `themeColor` metadata, synthetic and fallback
  wallet colours (data).

## Changed pixels (deliberate, small)

- Ghost icon buttons in the in-tab alert banner and the Wallets list (rename, remove, clear search) are `size="xs"`:
  corner radius 9 → 8 px, visible only on hover (they were the only 28 px buttons with the 36 px radius).
- The cancel button of the wallet label editor is a square 30 px `sm` icon button (was 36 × 30).
- The what-if readout box tint is the shared `LevelBox` 8% (was 9%).
- `.card` panels (hero map, Wallets list, waitlist) get `position: relative; isolation: isolate` for the spotlight
  layer; nothing inside them was positioned against an outer ancestor.
