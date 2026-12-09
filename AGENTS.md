# Notes for coding agents

- Before adding or changing any text or styling in the UI, read [`docs/UI-RULES.md`](docs/UI-RULES.md)
  (text: numbers first, say it once, method in one place, one name per thing, no AI tells;
  visuals: space, surface tone and the three-step elevation scale instead of strokes, one stroke level per area, five type sizes).
  `test/uiCopy.test.ts` checks banned phrases and sentence length; do not widen its allow-list to make
  a new sentence pass.
- Run `npx vitest run` and `npx next build` before committing.
