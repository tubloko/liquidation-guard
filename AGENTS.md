# Notes for coding agents

- Before adding or changing any text or styling in the UI, read [`docs/UI-RULES.md`](docs/UI-RULES.md)
  (text: numbers first, say it once, method in one place, one name per thing, no AI tells;
  visuals: space, surface tone and the three-step elevation scale instead of strokes, one stroke level per area, five type sizes;
  use the primitives in `components/ui/` (Button, Badge, Tile, Field, Segmented, Surface, Dialog/Sheet …, see
  `docs/ui-components.md`) instead of writing their classes, strokes or colours by hand; card surfaces get the spotlight via `Surface`).
  `test/uiCopy.test.ts` checks banned phrases and sentence length, `test/uiPrimitives.test.ts` checks raw classes, strokes
  and colours; do not widen their allow-lists to make new code pass.
- Run `npx vitest run` and `npx next build` before committing.
