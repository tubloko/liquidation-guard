# Map history and cascade replay (/map/[symbol])

2026-12-09, branch `feat/map-history`. Purpose: shareable content on volatile days ("SOL −24% on Dec 4: here is what
the map had in the way"). It lives on /map (explore), behind a "History" button in the chart card; the cockpit is
unchanged.

## What the data branch holds

| File | Since | Granularity | Content |
|---|---|---|---|
| `history/<M>-<day>.json` | 2026-12-01 (written by `scripts/snapshot.ts` on `main`) | every snapshot, ~10 min (~144-172 rows/day) | time, slot, mark, long/short totals. **No buckets.** |
| `map-<M>.json` in each `data` commit | 2026-12-01 (1,196 commits on 2026-12-09) | every snapshot | the full bucket map |
| `history/maps/<M>-<day>.json` | **new**: collector after release; earlier days by `scripts/history-backfill.ts` | the first snapshot of each UTC hour | the full bucket map (`MarketMap`), ~80-105 KB/day/market raw, ~33 KB gzip |
| `history/days.json` | **new**, same | — | days with row files and hourly-map files per market |

Lending levels have no history (only the latest `lending-SOL.json`, and old copies in git). History views show perps only.

## Views and URLs (`lib/data/historyUrl.ts`)

- `/map/SOL/at/2026-12-04T22` — the stored map of that UTC hour at its own mark ("Mark", time instead of age).
- `/map/SOL/replay/2026-12-04T00/2026-12-04T2310` — replay from the map for the first time to the second (≤ 7 days).
  Levels = the start map; path = the ~10-min marks of the row files; a long counts once the running low reaches its bucket
  midpoint, a short once the running high does (`lib/data/replay.ts`, same rule as the map tiles). Shown next to the
  measured long open interest, which also falls when positions close. Reduce motion: no animation, Before / After.
- Preset: the largest ≥ 5% peak-to-trough move within 24 h in the loaded days (`biggestMove`).
- The address bar follows the view (replaceState, debounced); "Share" copies it; "Now" returns to `/map/SOL`.
- Each URL has its own link card (`app/map/[symbol]/{at,replay}/…/opengraph-image.tsx`, `lib/og/historyRoutes.tsx`):
  a card of a time that is over is cached a day at the CDN; missing data gives the generic card with a 1-minute cache.
  The pages are the same client shell for every time (on-demand static, `generateStaticParams` → `[]`).

The history bar is a lazy chunk (`components/map/MapHistory.tsx`), loaded when opened. Biggest walls (`lib/data/walls.ts`,
under the chart) replaced the two "Largest long / short clusters" cards: the top 5 clusters ~1% wide ahead of the mark.

## Before / after release

The app reads history under `NEXT_PUBLIC_DATA_BASE_URL` (this repo's `data` branch, then `kroklabs-data`). Until
`history/maps/` exists there, "History" shows "Could not read the map history" / "No stored maps" and the link cards
fall back. To fill it (owner's go needed: it pushes to the `data` branch):

    git clone --single-branch --branch data https://github.com/<owner>/<repo>.git data-branch
    npx tsx scripts/history-backfill.ts --repo data-branch      # idempotent; reads git objects only
    git -C data-branch add history && git -C data-branch commit -m "data: hourly map history backfill" && git -C data-branch push

The collector writes the hourly maps itself only once this branch is merged into `main` (the snapshot job runs from
`main`); run the backfill again after that to fill the gap. Screenshots: `scripts/map-history-screenshots.mjs`.
