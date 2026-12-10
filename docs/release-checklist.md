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

- [ ] **agent** — on `feature/waterline` (or the release branch the owner names): merge `feat/release-ready`; drop or
      keep its LAST commit "release: remove open-source mentions" according to stage 6 (keep it only if the repo goes
      private on the same day). `npx vitest run` and `npx next build` green; push the branch; wait for the preview.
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

- [ ] **agent** (~3–6 h, on a branch before this stage) — extract `packages/core` inside the (soon private) app repo:
      `lib/risk-core` (liquidation math, liqCost), venue decoders (Jupiter Perps, Kamino, marginfi, Jupiter Lend, GMTrade,
      Hyperliquid), transaction builders + structural guards + signed-bytes checks, the `/api/rpc` allow-list rules, with
      their tests and a README/API doc. The app imports it as a workspace package. Licence check: nothing BUSL-derived
      (the old GMTrade code lives only in local branch `local/gmtrade-busl`).
- [ ] **agent** — GitHub Action: mirror `packages/core` with its history (`git subtree split`) to the public repo on
      every push to `main`; publish to npm on a `core-v*` tag.
- [ ] **owner** — create the public repo (e.g. `kroklabs/core` in a `kroklabs` org, or under the personal account),
      an npm account/scope (e.g. `@kroklabs`) and an npm automation token; add the token and a push key/token for the
      mirror as secrets in the app repo (typed by the owner).
- [ ] **agent** — replace the droppable commit "release: remove open-source mentions" (branch `feat/release-ready`,
      17960bc) with copy that links the open core instead: e.g. "Non-custodial · math and transaction checks are open
      source (MIT)" → public core repo; feedback fallback → bot or `hello@kroklabs.com`; Method links → core docs.
- [ ] **owner** — app repo → Settings → General → Danger zone → Change visibility → Private (only after the core
      mirror is live and the site links point to it).
- [ ] **agent** — checks: the next QStash snapshot run lands in `kroklabs-data` (checkout via the deploy key works on
      the now-private repo); `https://raw.githubusercontent.com/tubloko/liquidation-guard/data/index.json` → 404
      (expected; the app no longer reads it); app repo Actions show no new snapshot runs (skipped, 0 minutes).
      `ci.yml` keeps running on pushes to `main` (~4 min each; fine within the private allowance).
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
