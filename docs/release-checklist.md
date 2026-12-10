# Release runbook: Krok Labs on kroklabs.com

The single ordered list for release day, after the Solana Perps hackathon result (production `main` is frozen until
then). Decisions: `liq-radar/decisions.md`, 2026-12-09 entries (brand Krok Labs, domain kroklabs.com, free and no
sign-up, repo private after the release). Prepared on branch `feat/release-ready`, 2026-12-09.

Every step is marked **owner** (the person with the accounts: Vercel, GitHub, Squarespace, Google Admin, Upstash,
Telegram) or **agent** (the coordinator / a coding agent, in a terminal, with the owner's go). Values in `<…>` are
filled in on the day. Stages are in order; do not start a stage before the previous one's check passes.

State found on 2026-12-09 (read-only checks):

| What | Now |
|---|---|
| Vercel project | `liquidation-guard` (team `tublokos-projects`), production = `main`, host `solana-liquidation-guard.vercel.app` |
| Production env (names) | `NEXT_PUBLIC_SITE_URL` (= the legacy host, Production + Preview), `SOLANA_RPC_URL`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, `CRON_SECRET`, `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`, `NEXT_PUBLIC_TELEGRAM_BOT`, `FEEDBACK_CHAT_ID` |
| kroklabs.com DNS (Squarespace) | apex A = 198.49.23.144, 198.49.23.145, 198.185.159.144, 198.185.159.145 (Squarespace "Coming Soon"); `www` CNAME `ext-sq.squarespace.com`; MX `1 smtp.google.com`; TXT `v=spf1 include:_spf.google.com ~all`; DKIM TXT at `google._domainkey`; no CAA, no AAAA |
| Map data | `snapshot.yml` in the app repo, started by an Upstash QStash schedule (workflow_dispatch, minutes 3-59/10), writes the `data` branch (1,191 commits, `history/` since 2026-12-01); the app reads `raw.githubusercontent.com/tubloko/liquidation-guard/data` |
| Alerts schedule | QStash calls `/api/alerts/run` every 5 min (Bearer `CRON_SECRET`); `alerts.yml` is a backup GitHub schedule (~2 runs/day) |

## 0. Pre-merge decisions (owner decides; recommendations below)

- [x] **Waitlist limits** — DECIDED 2026-12-10: lowered to 3 per IP per hour and 100 per hour in total (owner: «на годину
      можна даже менше»). Was (`lib/waitlist/waitlist.ts`): 5 requests per IP per hour, 300 per hour in total, 20,000
      entries, 12-month expiry). Owner OK'd these on 2026-12-04. **Recommendation: keep.** Nothing changed since: the
      goal is audience, and 300 sign-ups an hour is far above any realistic launch spike. Change only if the waitlist
      shows "busy" in the first week.
- [x] **Separate Upstash database for waitlist + feedback (+ metrics)** — DECIDED 2026-12-10 (final): NO, keep ONE shared
      database (owner: «нам ненада друга база … у нас ні одного ше»; revisit only if limits ever bite). Waitlist and
      feedback fall back to `UPSTASH_REDIS_REST_*` by themselves. Metrics do NOT fall back to the alerts database on
      purpose, so set `METRICS_REDIS_REST_URL` / `METRICS_REDIS_REST_TOKEN` on Production to the SAME values as
      `UPSTASH_REDIS_REST_*` (owner, hidden-input script) — otherwise usage counts stay off. On 2026-12-04 the owner chose the shared database
      (`UPSTASH_*`, also used by Telegram alerts). Since then feedback writes there too (`feedback:v1` + its rate
      windows). **Recommendation: separate it before the public launch.** Reason: every waitlist/feedback request,
      including refused ones, spends 2–6 Redis commands *before* the global limit refuses it (the counters are in
      Redis), so a distributed spam wave can use up the free plan's 500K commands/month, and then the Telegram alerts
      stop for everyone. A free Upstash account allows only 1 database (upstash.com/pricing/redis, read 2026-12-09), so
      a second one means either a pay-as-you-go database with a budget cap (cost at our volume: cents) or a second free
      account. Code is ready: set `WAITLIST_REDIS_REST_URL` + `WAITLIST_REDIS_REST_TOKEN`; feedback follows the
      waitlist's database automatically. If the owner keeps the shared database, nothing changes in code.
- [x] **marginfi fixed-price banks** — DECIDED 2026-12-10: keep them out. (two banks with `Fixed` oracle setup, prices 1.193 / 1.342, left out of the SOL
      group on 2026-12-04, owner «ok»). **Recommendation: keep them out.** A fixed price does not move with SOL, so a
      borrower in those banks has no SOL liquidation trigger; drawing them on the SOL map would be wrong. Revisit only
      if marginfi switches them to a live oracle. (Their deposits were not measured: unverified.)
- [x] **Licence** — DECIDED 2026-12-10: open core under MIT, the private app all rights reserved (see stage 6). Was (owner): `LICENSE` stays MIT and untouched on this branch. Already published MIT code stays MIT; the
      owner decides whether later code gets a different licence (and then updates `LICENSE` and `package.json`).

- [x] **marginfi signed transaction without `pulse_health`** — DECIDED 2026-12-10: keep as built (marginfi's own app omits it).
- [x] **Jupiter Reduce** — DECIDED 2026-12-10: allow closing 100% of a position; longs may receive the payout in USDC.

## 1. Prepare (any day before; nothing user-visible)

- [ ] **owner** — Vercel → project → Settings → Domains → Add `kroklabs.com` (Vercel suggests `www.kroklabs.com` too:
      add both). They show "Invalid configuration" until DNS changes; the live site is not affected.
- [x] **owner** — Vercel → Analytics → Enable Web Analytics for the project — DONE 2026-12-08 (owner, 2FA step;
      `/_vercel/insights/script.js` answers 200 on production and preview, re-checked 2026-12-10). Production counts
      visitors only after the merge: the `<Analytics />` component ships with it.
- [x] **owner** — Google Admin → Directory → Users → (your user) → User information → Alternate email addresses →
      add `hello@kroklabs.com` (done 2026-12-10). Send a test mail to it.
- [ ] **owner** — (if decided in 0) create the waitlist/feedback Upstash database and add its two env vars to
      Production.
- [ ] **owner** — create the EMPTY public repo for map data (name e.g. `kroklabs-data`, no README, no licence, no
      .gitignore). See stage 5 for everything else; creating it early is harmless.

## 2. Merge and deploy (the domain is not live yet)

- [ ] **agent** — on `feature/waterline` (or the release branch the owner names): merge `feat/release-ready` WITHOUT its
      LAST commit "release: remove open-source mentions" (17960bc, replaced by `feat/open-core-copy`, stage 6), and merge
      `feat/open-core-copy`. `npx vitest run` and `npx next build` green; push the branch; wait for the preview.
- [ ] **owner** — check the preview: home, `/w/<a wallet>`, `/map/SOL`, Feedback, Telegram subscribe link.
- [ ] **owner** — merge to `main` (GitHub PR merge). Vercel deploys production on `solana-liquidation-guard.vercel.app`
      with `NEXT_PUBLIC_SITE_URL` still = the legacy host: same URLs as today.
- [ ] **agent** — verify production on the legacy host:
      - `curl -sI https://solana-liquidation-guard.vercel.app/` → 200;
      - OG: `curl -s https://solana-liquidation-guard.vercel.app/ | grep -o 'og:image" content="[^"]*"'` → an
        absolute `opengraph-image` URL that returns `image/png`; open it: no "Jupiter Perps + Phoenix" chip;
      - snapshots: `https://raw.githubusercontent.com/tubloko/liquidation-guard/data/index.json` `generatedAt` < 20 min
        old and the map page shows that age;
      - alerts: next QStash run → `/api/alerts/run` 200 (Upstash → QStash → Logs, **owner**); a test subscription
        gets the `/start` reply (it now ends with the site URL);
      - feedback: one test message from the dialog arrives in the owner's Telegram (**owner** confirms);
      - analytics: one page view appears in Vercel Analytics within ~1 min (**owner** confirms).

## 3. Domain (DNS at Squarespace)

Values: Vercel API `GET /v6/domains/kroklabs.com/config?projectIdOrName=liquidation-guard`, read 2026-12-09:
`recommendedIPv4` rank 1 = `216.198.79.1`, `64.29.17.1` (rank 2, the older value: `76.76.21.21`);
`recommendedCNAME` rank 1 = `8189ba83c50af137.vercel-dns-017.com.` (project-specific; rank 2: `cname.vercel-dns.com.`).
Vercel's docs say to use the values shown for your project in Settings → Domains
(vercel.com/docs/domains/working-with-domains/add-a-domain, …/set-up-custom-domain, both read 2026-12-09) and that
each project has a unique CNAME target. **On the day, copy the values Vercel shows; if they differ from these, Vercel's
screen wins.**

- [ ] **owner** — Squarespace → Domains → kroklabs.com → DNS settings:
      1. Delete the Squarespace defaults for the website: the four apex A records (198.49.23.144, 198.49.23.145,
         198.185.159.144, 198.185.159.145) and `www` CNAME `ext-sq.squarespace.com`. (In Squarespace these may be a
         "Squarespace Defaults" preset: delete the preset, not the Google records.)
      2. Add `A` host `@` → `216.198.79.1` and `A` host `@` → `64.29.17.1` (the values Vercel shows).
      3. Add `CNAME` host `www` → `8189ba83c50af137.vercel-dns-017.com` (the value Vercel shows).
      4. **Keep untouched:** `MX @ 1 smtp.google.com`, `TXT @ v=spf1 include:_spf.google.com ~all`, the DKIM `TXT` at
         `google._domainkey`, and any other Google verification TXT. Do not change nameservers.
- [ ] **agent** — after propagation (minutes to hours): `dig +short A kroklabs.com` = the Vercel IPs only;
      `dig +short CNAME www.kroklabs.com` = the Vercel target; `dig +short MX kroklabs.com` still `1 smtp.google.com.`;
      `dig +short TXT kroklabs.com` still has the SPF line. Send a mail to `hello@kroklabs.com` again.
- [ ] **owner** — Vercel → Settings → Domains: both show "Valid configuration" and a certificate. Edit
      `www.kroklabs.com` → Redirect to `kroklabs.com` (308). (Vercel's docs prefer `www` as primary; the decision was the
      apex `kroklabs.com`, which Vercel supports with the A record.)
- [ ] **owner** — Vercel → Settings → Environment Variables → `NEXT_PUBLIC_SITE_URL` (Production) =
      `https://kroklabs.com`; Preview may stay on the legacy host. Redeploy production (Deployments → … → Redeploy;
      `NEXT_PUBLIC_*` are build-time).
- [ ] **agent** — verify on the new domain: `curl -sI https://kroklabs.com/` 200 with a valid certificate;
      `og:image` now starts with `https://kroklabs.com/`; the wallet cockpit loads positions (the `/api/rpc` origin
      check accepts `kroklabs.com`, `www.kroklabs.com` and the legacy host); a feedback message from
      `https://kroklabs.com` arrives; a test alert link starts with `https://kroklabs.com/w/`.

## 4. Redirect the old host

- [ ] **owner** — Vercel env (Production) `REDIRECT_OLD_HOST_TO` = `https://kroklabs.com`, then redeploy. Effect
      (`lib/site.mjs`, next.config redirects): page requests to `solana-liquidation-guard.vercel.app` get a 308 to the
      same path and query on kroklabs.com. `/api/*` on the old host keeps answering (Telegram webhook and QStash may
      still point there); preview hosts are never redirected. Unset + redeploy turns it off.
- [ ] **agent** — `curl -sI 'https://solana-liquidation-guard.vercel.app/w/<wallet>?pos=x'` → 308,
      `location: https://kroklabs.com/w/<wallet>?pos=x`; `curl -s -o /dev/null -w '%{http_code}'
      https://solana-liquidation-guard.vercel.app/api/rpc` → 405 (served, not redirected).
- [ ] **owner** — Upstash → QStash → Schedules: change the alerts schedule's URL to
      `https://kroklabs.com/api/alerts/run` (same headers). Optional, the old host keeps working.
- [ ] **owner** — Telegram webhook on the new domain (optional, same reason). With the bot token and webhook secret
      from your password manager, in your own terminal:
      `curl -s "https://api.telegram.org/bot<TOKEN>/setWebhook" --data-urlencode "url=https://kroklabs.com/api/telegram" --data-urlencode "secret_token=<TELEGRAM_WEBHOOK_SECRET>"`
      then `…/getWebhookInfo` shows the new URL and no `last_error_message`.
- [ ] **owner** — BotFather: `/setname` (if it should read Krok Labs), `/setdescription`, `/setabouttext` (one line:
      tagline + `kroklabs.com`), `/setuserpic` (the Krok Labs avatar). X @kroklabs: bio link `https://kroklabs.com`,
      avatar and header from the brand assets (`x-header-1500x500`).

## 5. Map data off the app repo (before the repo goes private)

Recommendation, evidence and numbers: "Map data: options compared" at the end. Files: `ops/kroklabs-data/`.

- [ ] **owner** — the empty public repo from stage 1 exists: `<owner>/kroklabs-data`.
- [ ] **agent** — `ops/kroklabs-data/bootstrap.sh git@github.com:<owner>/kroklabs-data.git` from the app repo
      checkout. Pushes `main` (README + `.github/workflows/snapshot.yml`) and the current `data` branch with its full
      history; refuses a non-empty target. (Tested 2026-12-09 against a local bare repo: 1,191 commits, `history/` kept.)
- [ ] **agent** — map history (docs/map-history.md), once `feat/map-history` is in `main`: with the owner's go, run
      `scripts/history-backfill.ts` on a clone of the `data` branch and push `history/maps/` + `history/days.json`
      (fills the hours before the collector started writing them). Check `/map/SOL/at/<a past hour>` and its link card.
- [ ] **agent** — make a read-only deploy key: `ssh-keygen -t ed25519 -N "" -C kroklabs-data-collector -f <tmp>/key`.
- [ ] **owner** — app repo → Settings → Deploy keys → Add: title `kroklabs-data collector`, the `.pub` content,
      **Allow write access OFF**.
- [ ] **owner** — `kroklabs-data` → Settings → Secrets and variables → Actions:
      secrets `APP_DEPLOY_KEY` (the private key file's content), `SOLANA_RPC_URL` and `LENDING_RPC_URL` (same values as
      the app repo's secrets, if set); variable `APP_REPO` = `<owner>/<app repo>` (and `APP_REF` only if not `main`).
      Then the agent deletes `<tmp>/key*`.
- [ ] **owner** — `kroklabs-data` → Actions → "Market map snapshot" → Run workflow (main, lending `force`). Agent
      checks: run green, a new commit on `data`, `https://raw.githubusercontent.com/<owner>/kroklabs-data/data/index.json`
      fresh, `lending-SOL.json` present.
- [ ] **owner** — GitHub → Settings → Developer settings → Fine-grained token for QStash: repository `kroklabs-data`
      only, permission Actions: Read and write. Upstash → QStash → the snapshot schedule: URL
      `https://api.github.com/repos/<owner>/kroklabs-data/actions/workflows/snapshot.yml/dispatches`, header
      `Authorization: Bearer <new token>`, body `{"ref":"main"}`; cron unchanged (`3-59/10 * * * *`). Revoke the old
      token (it had Actions access to the app repo).
- [ ] **owner** — app repo → Settings → Secrets and variables → Actions → Variables: `SNAPSHOT_IN_APP_REPO` = `off`
      (the app repo's `snapshot.yml` / `lending.yml` jobs skip; they also skip by themselves once the repo is private).
- [ ] **owner** — Vercel env (Production and Preview) `NEXT_PUBLIC_DATA_BASE_URL` =
      `https://raw.githubusercontent.com/<owner>/kroklabs-data/data`; redeploy. CSP already allows
      `raw.githubusercontent.com`.
- [ ] **agent** — after 30 min: `kroklabs-data` has 3 new `data` commits from QStash runs; `/map/SOL` shows an age
      < 20 min; the browser's network tab reads `kroklabs-data`, not `liquidation-guard`.

## 6. Open core + private app (owner decision 2026-12-09: «2 репо … опенсорс з МІТ, інший приватний» → «так, в план»)

The app goes private, but the parts people want to verify stay public as an MIT library ("open core"): trust, portfolio,
the Solana Foundation "public good" requirement, and B2B adoption. Nobody can run the product from the library alone.

- [x] **agent** — DONE 2026-12-10 on branch `feat/open-core` (from `feature/waterline` b1ee818; nothing merged or
      deployed): `packages/core` = `@kroklabs/core` 0.1.0, MIT, own `LICENSE` (same copyright line) and `README.md`
      (install, API overview, what is NOT included, provenance). Moved in: `risk-core/*` (liquidation math, liqCost,
      what-if), `map/schema` + `map/queries` (the public map format; what-if needs them), Jupiter Perps layouts/PDAs and
      the pure wallet builder, the Phoenix trader-state parser, GMTrade (clean room) decoders/math/price parser/wallet
      reader, Kamino / marginfi / Jupiter Lend decoders and the per-wallet reader, Hyperliquid Info parsers + account
      reader + actions (msgpack, EIP-712 signing, guard, one-time key, answer parser), the Jupiter add-collateral and
      reduce / Kamino / marginfi builders, structural allow-lists, guards and signed-bytes checks, and the `/api/rpc`
      allow-list rules (`rpc/proxy`, `lendingScans`, `historyCalls`), with their tests and recorded fixtures
      (`packages/core/test`). Stays in the app: every network call (RPC client, perps-api / Phoenix / GMTrade keeper /
      Hyperliquid HTTP clients), the `/api/rpc` edge gate, flows / pending records / post-sign status, rows and labels,
      alerts, metrics, collectors and lending aggregation, liquidation history, UI, brand. The core makes no network
      call, reads no env and never imports the app (`test/openCore.test.ts`). Nothing BUSL-derived: no file of
      `local/gmtrade-busl` is in the core. Toolchain: npm workspaces; the app reads the core's TypeScript source through
      tsconfig `paths` + a vitest alias (no build step for dev / tests / Next); the npm tarball ships `dist/` (`tsc`,
      `.js` + `.d.ts`, relative imports rewritten from `.ts` to `.js`). Checks: see the branch's commit messages
      (vitest, `next build` First Load unchanged, `npm pack` contents, a throwaway consumer, a local `git subtree split`,
      since replaced by the snapshot sync below).
- [x] **agent** — DONE 2026-12-10, the same day changed from `git subtree split` to a SNAPSHOT SYNC (owner decision
      2026-12-10, «Так, з чистого»: the public history starts clean, with none of the app's commit messages):
      `.github/workflows/core-mirror.yml`. Runs on a push to `main` that changes `packages/core/**`, on a `core-v*` tag,
      and by hand (Run workflow). It checks out the public repo's `main` with the deploy key (no `main` = the first run),
      replaces its tree with the tracked files of `packages/core` (`git archive` of the tree → `rsync --checksum
      --delete`, `.git` kept), stops unless the result is exactly the app commit's `packages/core` tree, and commits only
      when something changed: ONE commit by `Krok Labs <hello@kroklabs.com>`, message `Open core X.Y.Z` on the first run,
      `Sync YYYY-MM-DD (@kroklabs/core X.Y.Z)` afterwards (version from `packages/core/package.json`, UTC date). No app
      SHA, commit message or author goes public; pushes never force. A `core-vX.Y.Z` tag (must equal the
      `packages/core/package.json` version) syncs the same way, then tags `vX.Y.Z` on the public commit that holds
      exactly that tree (an existing one if the public `main` already has it, so a late tag never rolls `main` back) and
      pushes the tag, atomically with the commit when there is one. The public repo's own workflows come with the
      snapshot: `.github/workflows/test.yml` (typecheck, tests, build on push / PR) and `.github/workflows/publish.yml`
      (npm publish with provenance on `v*` tags). Publishing runs THERE, not in the app repo: npm makes provenance only
      for a public source repository and checks that `package.json` `repository` matches it
      (docs.npmjs.com/trusted-publishers and /generating-provenance-statements, read 2026-12-10). Both workflows skip with
      a notice while their secret or variable is missing. Tested 2026-12-10 by running the workflow's steps as a script
      against two local bare repos (the app with this branch's 188 commits; an empty mirror that refuses non-fast-forward
      pushes and deletions): first run → one root commit `Open core 0.1.0` by Krok Labs with the exact core tree; a core
      change (edit, add, delete, executable bit) → one fast-forward `Sync 2026-12-10 (@kroklabs/core 0.1.0)`; an app-only
      change → no commit; version bump, then `core-v0.2.0` → tag `v0.2.0` on the synced commit, no extra commit. Also: a
      wrong tag fails with nothing pushed; a tag run before the main run commits and tags atomically; a late tag after
      `main` moved on tags the older public commit; a re-run changes nothing; no secret → clean skip. The mirror holds no
      app commit object, SHA, subject or author. The test caught one bug before commit: rsync's default size + mtime
      check skipped the same-size `0.1.0` → `0.2.0` edit; fixed with `--checksum`, and the tree check turns any such miss
      into a failed job instead of a wrong public tree.
- [x] **owner** — create the public repo, EMPTY (no README, licence or .gitignore, so the first sync is its root commit
      `Open core 0.1.0`): DONE 2026-12-10, `tubloko/kroklabs-core` (GitHub API, read 2026-12-10: public, empty, created
      17:21 UTC).
- [ ] **agent** — make the mirror's deploy key: `ssh-keygen -t ed25519 -N "" -C kroklabs-core-mirror -f <tmp>/core_mirror`.
- [ ] **owner** — public core repo → Settings → Deploy keys → Add: title `core mirror (app repo)`, the `.pub` content,
      **Allow write access ON** (it can write only to that one repo).
- [ ] **owner** — app repo → Settings → Secrets and variables → Actions: secret `CORE_MIRROR_DEPLOY_KEY` (the private
      key file's content), variable `CORE_MIRROR_REPO` = `tubloko/kroklabs-core`. Then the agent deletes `<tmp>/core_mirror*`.
- [ ] **agent** — once `feat/open-core` is in `main` (the release merge): Actions → "Open core mirror" ran green (if
      the secret and variable were set after the merge, that run skipped: Run workflow on `main`); the public repo's
      `main` has ONE commit, `Open core 0.1.0` by Krok Labs, holding `src/`, `test/`, `docs/`, `.github/`, `README.md`,
      `LICENSE`, `package.json`, configs only, and its "Test" workflow is green. (Unverified until then: that a write
      deploy key may push `.github/workflows/*` to the public repo.)
- [x] **owner** — npm: DONE 2026-12-10. User account `kroklabs` (GitHub-linked) owns the user scope `@kroklabs`, so
      `@kroklabs/core` publishes under that account as is (no rename). An organisation `krok-labs` (scope `@krok-labs`)
      was also created; it is not needed for the core and stays unused unless teams/members are wanted. Check 2FA is on
      for the account before the first publish.
- [ ] **owner** — first publish (trusted publishing is configured on an existing package): EITHER public core repo →
      Settings → Secrets and variables → Actions → secret `NPM_TOKEN` = an npm granular access token (packages and
      scopes: read and write, `@kroklabs`; "Bypass 2FA" on, CI cannot answer it; expiry ≤ 90 days), then the release step
      below; OR publish 0.1.0 once by hand from a clone of the public repo (`npm install && npm publish --access public`;
      that version has no provenance). Then npmjs.com → `@kroklabs/core` → Settings → Trusted Publisher → GitHub Actions:
      owner, repo, workflow `publish.yml`; public core repo → Variables → `NPM_TRUSTED_PUBLISHING` = `on`; delete the
      `NPM_TOKEN` secret and revoke the token. Why: "The ability to publish new package versions directly with a granular
      access token will be removed in January 2027" (docs.npmjs.com/about-access-tokens, read 2026-12-10).
- [ ] **agent** — a release of the core (with the owner's go): bump `packages/core/package.json` version on a branch →
      `main` (the mirror commits `Sync <date> (@kroklabs/core X.Y.Z)`); after that run, tag the same app commit
      `core-vX.Y.Z` and push the tag → the mirror tags that public commit `vX.Y.Z` (no new commit) → `publish.yml` in
      the public repo tests, builds and publishes with provenance. A tag run that shows "Cancelled" (a newer run replaced
      it while it was pending) must be re-run. Check `npm view @kroklabs/core version` and the provenance badge.
- [x] **agent** — DONE 2026-12-10 on branch `feat/open-core-copy` (from `feature/waterline` 6d2cf02; nothing merged or
      deployed). It REPLACES the droppable commit "release: remove open-source mentions" (branch `feat/release-ready`,
      17960bc): never merge 17960bc. One name everywhere, "Open core (MIT)": footer button, landing hero chip and proof
      card (title links the repo), cockpit trust line, Method intro ("The liquidation math, venue decoders and transaction
      checks are public as the open core (MIT); the rest of the app is not."). The URL is one constant, `CORE_REPO_URL`
      in `lib/brand/name.ts` (= https://github.com/tubloko/kroklabs-core; a move to an org is a one-line change), docs via
      `coreDocUrl(file)`. Feedback fallback without a bot → "Email us" (mailto `CONTACT_EMAIL` = hello@kroklabs.com).
      Method links → 8 reviewed public docs in `packages/core/docs/` (gmtrade, hyperliquid, hyperliquid-actions,
      lending-levels, lending-positions, jupiter-partial-close, kamino-actions, marginfi-actions), mirrored with the core;
      the README-section link is dropped (the intro links the core repo); `docs/liq-cost.md` stays private (keeper-derived
      provenance) and the core's pointers to it were removed. `test/openCore.test.ts` now fails if the core names the app
      repository or our private notes, if a `docs/*.md` pointer in the core or a `coreDocUrl()` on the site has no
      public doc, or if the site links the app repository. Before → after list, review notes and screenshots:
      `liq-radar/research/2026-12-10-open-core-copy/` (outside the repo).
- [ ] **owner** — app repo → Settings → General → Danger zone → Change visibility → Private (only after the core
      mirror is live and the site links point to it).
- [ ] **agent** — checks: the next QStash snapshot run lands in `kroklabs-data` (checkout via the deploy key works on
      the now-private repo); `https://raw.githubusercontent.com/tubloko/liquidation-guard/data/index.json` → 404
      (expected; the app no longer reads it); app repo Actions show no new snapshot runs (skipped, 0 minutes).
      `ci.yml` keeps running on pushes to `main` (~4 min each; fine within the private allowance); `core-mirror.yml` adds
      ~1 min per push to `main` that changes `packages/core`, and per `core-v*` tag. The public core repo's Actions are
      free.
- [ ] **owner** — X / directories / hackathon pages: entries that require an open-source repo are flagged before
      submitting (decision 2026-12-09).

## Rollback

- **Bad deploy:** Vercel → Deployments → the previous production deployment → Instant Rollback (seconds; env vars of
  that build).
- **Domain trouble:** the legacy host keeps serving the whole app as long as `REDIRECT_OLD_HOST_TO` is unset: unset it
  and redeploy, then fix DNS. To undo DNS, put back the four Squarespace A records and the `www` CNAME
  `ext-sq.squarespace.com`; never touch MX/SPF/DKIM.
- **Redirect loop or wrong target:** unset `REDIRECT_OLD_HOST_TO`, redeploy.
- **Origin errors on the new domain** ("origin not allowed" in the cockpit): `NEXT_PUBLIC_SITE_URL` must be exactly
  `https://kroklabs.com`; `RPC_ALLOWED_ORIGINS` can add an origin without a code change.
- **Snapshots stop in `kroklabs-data`:** the app shows the snapshot age and drops snapshots older than 6 h; the bundled
  copy is the fallback. While the app repo is still public: set `SNAPSHOT_IN_APP_REPO` back to empty, point QStash at
  the app repo's `snapshot.yml` again and `NEXT_PUBLIC_DATA_BASE_URL` back to empty (default). After it is private, fix
  the data repo instead (deploy key, `APP_REPO`, QStash token).
- **Repo visibility:** can be switched back to public at any time (Settings → General).

## Map data: options compared (2026-12-09)

Acceptance case: a snapshot every 10 min (4,320 runs/month), history kept (`history/` since 2026-12-01), free or near
free, no secret in the browser.

Measured on the current job (run 48387213305, 2026-12-09 19:33 UTC; last 100 runs: 99 success, wall time median 203 s,
p90 208 s, max 270 s): checkout + `npm ci` ~16 s; collector 173 s for 144 `getProgramAccounts` calls (SOL 586,079
accounts scanned, ETH 126,800, BTC 183,042), and the time is mostly the 1.2 s pacing between calls on the public RPC;
lending step (every ~3 h) 18–22 s, 12 calls, ~131 MB of compressed responses (docs/lending-levels.md). Output per run:
`index.json` 0.8 KB, three maps 3–6 KB each, `lending-SOL.json` ~16 KB, plus one row appended to each of three daily
history files (≈31 KB per file per full day). Repo size today 58.5 MB (GitHub API), `data` branch 1,191 commits.

| | a) public data repo (recommended) | b) Vercel Blob + Vercel function | c) Upstash Redis + Vercel function |
|---|---|---|---|
| Compute | GitHub-hosted runner, free in public repos (docs.github.com billing page, read 2026-12-09) | Hobby function: 300 s max (default and maximum), 2 GB / 1 vCPU (vercel.com/docs/functions/limitations) — a 173–270 s job leaves 30–127 s headroom | same as b |
| Monthly cost of compute | $0 | 4,320 × ~200 s × 2 GB ≈ 480 GB-hrs provisioned memory vs **360 GB-hrs included on Hobby** (vercel.com/docs/plans/hobby); over the limit Hobby pauses the feature for 30 days — the whole site's functions (RPC proxy, alerts) share it | same as b |
| Storage writes | git commits (free) | 7 uploads per run (index, 3 maps, 3 history) ≈ 30,000 advanced operations/month vs **2,000 included on Hobby**; Hobby blocks Blob for 30 days when exceeded (vercel.com/docs/vercel-blob/usage-and-pricing). Even 4 files/run = 17,280 | ~35,000 writes/month fits 500K commands, but reads through an API route add ~200–600K/month at s-maxage 60 s: near the free limit, and the free account's only database is the alerts one |
| History | the `data` branch moves with its full history (bootstrap tested) | needs a new append/merge scheme (each history file re-uploaded every run) | lists in Redis; 256 MB cap |
| Browser | public raw URL, no secret (same as today) | public Blob URL, no secret | needs a new `/api/data/*` route |
| App code change | none: `NEXT_PUBLIC_DATA_BASE_URL` already exists; CSP already allows raw.githubusercontent.com | new writer route, Blob SDK, CSP origin (prepared: CSP follows `NEXT_PUBLIC_DATA_BASE_URL`) | new writer + reader routes |
| Risks | the data repo is public (aggregates only, already public through the app); GitHub's Actions terms frown on repos that exist only to run cron jobs (many "git scraping" repos do this; unverified how GitHub treats it); QStash's GitHub token expires (~1 year, as today); raw.githubusercontent.com caching (~5 min, as today) | public RPC from Vercel's AWS IPs not tested; one bad week pauses the whole site | same as b |

For reference, staying on the app repo after it goes private: GitHub Free's private allowance is $12/month of compute
(≈2,000 Linux 2-core minutes at $0.006/min, docs.github.com read 2026-12-09) against 4,320 runs × ~3.4–4 min ≈
14,700–17,300 min (≈$88–104/month). Not viable without paying.

**Recommendation: a).** It is the only option that is free at the measured load, keeps the proven job unchanged
(99/99 green runs in 24 h), keeps the history with its commits, and needs no app code. The collector code stays private
(the data repo checks it out with a read-only deploy key; nothing from the app repo is committed there). Fallback if
GitHub objects to the data repo: the same workflow on the always-on laptop or krok-vps (cron + `git push`), still
writing the public data repo, so the app's URL does not change.

## Open core: options compared (2026-12-10)

Acceptance case: `npx vitest run` and `npx next build` of the app keep working with no extra build step and no bigger
First Load JS; `npm pack` in `packages/core` gives a tarball that a plain Node 22+ / TypeScript project can install and
run; the public repo gets the core and nothing else, without a third party holding a write credential. Since the owner's
decision of 2026-12-10 («Так, з чистого») "nothing else" includes the app's history: no app commit message, SHA,
author or date goes public.

How the app consumes the core:

| | a) source-only TS package (`exports` → `src/*.ts`) + Next `transpilePackages` | b) prebuilt `dist/` consumed by the app (tsc, or tsup / tsdown) | c) chosen: `dist/` in the tarball, the app reads `src/` via tsconfig `paths` + vitest alias |
|---|---|---|---|
| App dev / test / build | works (Next 15.5 compiles it; vitest resolves `.ts`) | needs `build -w @kroklabs/core` before `dev`, `test`, `typecheck` and on Vercel; app tests run against compiled output | works with no build step (proven: tests, `next build`, `tsx` scripts) |
| npm tarball | TypeScript only: Node refuses it (`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`, checked on Node 24.16.0); needs a second, rewritten package.json to publish | fine | fine: `tsc` + `rewriteRelativeImportExtensions` (TypeScript 5.9.3, already a dependency) emits `.js` + `.d.ts`; type-checked by a consumer with NodeNext and Bundler resolution, `skipLibCheck` off |
| New dependency | none | tsup 9.0.0 (MIT, 2026-10-14; README: "not actively maintained anymore", points to tsdown) or tsdown 0.23.9 (MIT, 2026-12-08, pre-1.0) | none |
| Risk | two package.json shapes | stale `dist/` in dev; Vercel build order | `paths` and `exports` could drift: covered by `test/openCore.test.ts` (every `@kroklabs/core/<path>` has a `src` file) and the consumer check |

How the public repo gets it:

| | chosen: snapshot sync in our own steps (`git archive` → `rsync --checksum --delete` → one commit) | `git subtree split` (git 2.50 here; in the runner's git), splitsh/lite v2.0.0 (MIT, last release 2023-10-26): DROPPED 2026-12-10 | s0/git-publish-subdir-action v2.6.0 (MIT, 2022-11-17) | danharrin/monorepo-split-github-action v2.4.5 (MIT, 2026-05-12; symplify/… redirects there), cpina/github-action-push-to-another-repository v1.7.3 (MIT, 2025-09-25) |
|---|---|---|---|---|
| Public history | starts clean: one commit per run that changed the core, fixed message, author Krok Labs; fast-forward pushes | every app commit that touched `packages/core`, with its message, author name and e-mail and date (on this branch: 7 commits, 3 messages naming our notes or decisions, 7 `Co-Authored-By` trailers) | one commit per run; message template `MESSAGE` (placeholders `{sha}`, `{msg}` optional), `COMMIT_NAME` / `COMMIT_EMAIL` (README, read 2026-12-10) | one commit per run; danharrin: `user_name` / `user_email`, commit message not documented in its README; cpina: README points to external docs, not checked |
| Credential | our deploy key, used only in our steps | ours | the deploy key handed to third-party code (`SSH_PRIVATE_KEY`) | danharrin: a token passed to a third-party Docker image (ghcr.io), put in the clone URL; cpina: a token or key given to third-party code |
| Tags | `vX.Y.Z` on the public commit that holds the tagged tree; never moved or forced | the split commit, forwarded | `TAG`: a lightweight tag on the new commit | danharrin: `tag` input |
| Result check | stops unless the public tree equals the app commit's `packages/core` tree; no commit when unchanged | split is exact by construction | not checked | not checked |
| Cost | seconds; ~130 lines of shell in the workflow, tested locally (stage 6) | seconds at 150 commits (splitsh: a Go binary to download or build) | a Node action per run; last release 2022 | Docker pull per run (danharrin) |

Chosen: c) + the snapshot sync. `git subtree split` was the first choice and was dropped the same day by the owner's
decision of 2026-12-10 («Так, з чистого»): it republishes every app commit that touched `packages/core` with its
message, author and date, and those messages name owner decisions, research folders and the keeper bot. Rewriting the
split's messages and authors would still publish the app's commit dates and granularity. s0/git-publish-subdir-action
is the closest ready-made snapshot tool (fixed message, author, deploy key, tags), but it hands the write key to
third-party code last released in 2022 and was not shown to check its result against the source tree; our own steps
check that tree and never force. Stop rule used: if `next build` or vitest resolution had failed
structurally with two different approaches, stop and report; neither failed. No app history is published: the public
history starts with `Open core 0.1.0`, and the earlier `lib/` and `packages/core` history (with pre-scrub fixtures)
stays private.
