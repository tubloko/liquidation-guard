# Ask Krok

The AI assistant on the site (spike, 2026-12-10; plan and reuse check:
`liq-radar/research/2026-12-10-ask-plan.md` in the workspace). Owner decisions: spike first, preview only; $1/day for all
of Ask, Haiku only from 80 % of it, then off until 00:00 UTC; 1 question a day per network without login, 5 a day per
account; question log kept 90 days; login (Google + e-mail code) built now; the AI never signs or sends, tools are
read-only, the wallet goes to the model only after consent, explanations and maths only, every number labelled by
source.

## Turn it on / off

Ask is **off unless all of these are set** (`lib/ask/config.ts`). With the flag off nothing of Ask renders, the header
keeps its Feedback link, `/api/ask` and `/api/auth/*` answer 404, and the model is never called.

| Variable | Needed | What it does |
|---|---|---|
| `ASK_ENABLED` | yes | `on` turns Ask on. Remove it (or set `off`) to turn Ask off. Read at build time for static pages (header, privacy page) and at request time by the API, so change it and redeploy. |
| `ANTHROPIC_API_KEY` | yes | Anthropic key of the "ask" workspace (its monthly spend limit is the hard stop). |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | yes | The shared Upstash database (owner 2026-12-10: one database). `ASK_REDIS_REST_URL` / `_TOKEN` override it if ever needed. Without a store Ask stays off: the caps cannot be enforced. |
| `ASK_DAILY_USD` | no | Daily cap, default `1`. |
| `ASK_MODEL` | no | `haiku` = Haiku only; default: Sonnet 5.5 below 80 % of the day's cap, then Haiku 5.5. |
| `ASK_ANON_PER_DAY`, `ASK_USER_PER_DAY`, `ASK_GLOBAL_PER_DAY` | no | Defaults 1, 5, 300. |
| `ASK_SALT` | no | Salt of the daily identity hashes; default derived from the store token. |
| `STATS_TOKEN` | for the owner view | Already used by `/api/stats`; also opens `/api/stats/ask`. |

Login (`lib/auth/config.ts`; only while Ask is on, each provider only when its variables exist):

| Variable | Provider |
|---|---|
| `BETTER_AUTH_SECRET` (≥ 32 characters, random: `openssl rand -hex 32`) | required for any login |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Google |
| `RESEND_API_KEY`, `AUTH_EMAIL_FROM` (e.g. `Krok Labs <login@mail.kroklabs.com>`) | e-mail code |
| `BETTER_AUTH_URL` (optional) | fixed site URL, e.g. `https://kroklabs.com`; without it the request host is used when it is one of ours (site, `www`, this deployment's Vercel hosts, `solana-liquidation-guard-*.vercel.app`, localhost) |
| `AUTH_MAIL_PER_DAY` (optional) | login e-mails per day for the whole site, default 90 (Resend free plan: 100/day) |

Owner setup still needed outside the repo:
- **Google OAuth client** (Web application; consent screen External; scopes `openid email` only). Authorized redirect
  URIs, exactly: `https://kroklabs.com/api/auth/callback/google`, `https://www.kroklabs.com/api/auth/callback/google`
  (only if www serves the app), the branch alias of this preview
  `https://liquidation-guard-git-feat-ask-tublokos-projects.vercel.app/api/auth/callback/google`, and for local
  testing `http://localhost:3240/api/auth/callback/google`. JavaScript origins: not needed (no Google script on our
  pages). Google sign-in works only on a registered host: on the preview, use the branch alias above (a
  deployment's own hashed URL is not registered), or set `BETTER_AUTH_URL` to that alias for Preview.
- **Resend**: account, a sending domain (e.g. `mail.kroklabs.com`) with the DNS records Resend shows (SPF TXT, DKIM
  TXT/CNAME, optional DMARC), an API key with "sending access" only.
- **Anthropic**: workspace "ask" with its spend limit (owner: $20/month), key in Vercel (done for Preview and Production).

### Local (the owner clicks it)

```
ASK_ENABLED=on ANTHROPIC_API_KEY=<key> BETTER_AUTH_SECRET=$(openssl rand -hex 32) npx next dev -p 3240
```

Under `next dev` without Redis, caps and the log live in the dev server's memory (lost on restart), and the e-mail
login code is printed in the dev server's console instead of being sent. This path exists only when
`NODE_ENV=development` and no `VERCEL*` variable is set; a production or preview build never takes it
(`test/ask.test.ts`). Add the Upstash variables to use the real store; add Google / Resend variables to test those.
Each answer costs money (Sonnet ≈ $0.01, Haiku ≈ $0.0005, eval below).

## Look

The AI look (owner 2026-12-10) lives in `components/ask/ask.css` on `[data-ask]` elements only: the `--ai-*` gradient
per theme, glow, the sparkles (`AskDust`), the sheen of the header pill, the shimmer and running bar while thinking.
It is a scoped exception to the visual rules (`docs/UI-RULES.md` "Ask Krok: the one exception"), guarded by
`test/askLook.test.ts` (scope, AA contrast in every theme, off under Reduce motion, paused in a hidden tab).
Entries: the header pill (`AskEntry`, first item of the header's right-side group; a "New" cue until Ask was opened
once, `lg:ask:seen` in localStorage), the home page line (`AskPrompt`: a real field; Enter or its button opens the panel,
which sends the question once through its own send path, `autoSend`), ✦ on a position (`AskChip`). Placeholder and cue key: `components/ask/copy.ts`.
Screenshots: `scripts/ask-look-screenshots.mjs` (it answers `/api/ask` itself; the model is not called).

## Request path (`app/api/ask/route.ts`, `lib/ask/engine.ts`)

1. In memory, no store command: same-site Origin/Referer; a token bucket per network (6, then 6/hour) and per instance;
   the identities that used today's questions; a 5-minute hold after the store said "off" or "busy" (until 00:00 UTC
   after an Anthropic spend-limit stop); 4 KB body; question ≤ 500 characters.
2. Identity: signed in (verified e-mail from the encrypted session cookie, no store command) → 5/day; else the network
   (IPv4, IPv6 /64) → 1/day. Both as salted hashes that change every UTC day.
3. Route (`lib/ask/router.ts`, deterministic, no extra call): simple questions → Haiku 5.5; a wallet scenario or
   comparison, several questions in one, or a long one → Sonnet 5.5; without a wallet, anything that changes (prices,
   rates, APYs, news, launches) → Sonnet 5.5 with web search. The eval records every route taken.
4. Store round trip 1 (6 commands): per-identity and global day counters, the day's micro-USD with a reservation of
   the route's worst case on Sonnet ($0.18 = 4 calls × (10K input + 2K output); with web tools $0.40 = 4 × (30K + 2K)
   + 2 searches). From 80 % of the cap only Haiku answers, and then without web tools (they go with Sonnet only);
   refused ("off for now, back at 00:00 UTC") when even Haiku's worst case would pass the cap. Store unreachable → Ask
   is off (fail closed).
5. Model loop (Anthropic SDK `beta.messages.stream`, effort `low`, adaptive thinking, at most 4 calls of 2,000 tokens;
   the last one, or any call once half the reservation is spent, without tool use). Frozen system prompt + tool list
   are the cached prefix. Sonnet asks for the server-side fallback (`fallbacks: "default"`); Haiku has none. A paused
   server-tool turn is sent back as is. SDK retries are off. Scope (system prompt, `lib/ask/prompt.ts`): crypto and DeFi
   in general, markets, protocols and their mechanics, the user's positions on any venue, wallets, this site; only
   clearly unrelated questions are declined. Kept: no advice, no price predictions, never signs, the number rule, tool
   results and pages as data, persistence against pressure.
6. Tools (`lib/ask/tools.ts`), all read-only:

   | Tool | Offered | What it does |
   |---|---|---|
   | `get_positions` | wallet ticked | every venue the site reads (Jupiter Perps, Phoenix, GMTrade, Kamino, marginfi, Jupiter Lend; a 0x account: Hyperliquid) through the cockpit's readers on Ask's RPC (`lib/ask/positions.ts`); P1… perps, L1… borrow positions; numbers only, no address; a venue that cannot be read is named in `not_read`, never shown as empty. Jupiter Perps: positions and liquidation prices from chain; the current price is SOL's chain price (Kamino's Scope feed) for SOL markets and none for BTC/ETH: no Jupiter API content |
   | `lending_scenario` | wallet ticked | Kamino / marginfi: repay or deposit an amount, or how much to repay / deposit for a target buffer; re-reads the account and checks the wallet owns it; the action sheets' math (`@kroklabs/core/kamino/math`, marginfi through its own reader) |
   | `liquidation_cost` | wallet ticked | the calculator's liquidation cost of a position (`@kroklabs/core/risk-core/liqCost`) |
   | `propose_action` | wallet ticked | a button under the answer (Kamino / marginfi: repay or add; Jupiter Perps: add collateral, reduce in the same sheet; Hyperliquid: add margin). A click brings the position up with the alert banner (row highlighted, its sheet behind a button: `lib/alerts/deeplink.ts`, now also `act=repay` and `src=ask`); nothing opens by itself and the user signs in the sheet |
   | `market_levels` | always | our map's liquidation walls (largest, and nearest around SOL's chain price), the SOL lending levels, the latest liquidations; the snapshot's Jupiter-API reference price is not passed on |
   | `web_search`, `web_fetch` (Anthropic server tools, `_20260209`) | no wallet, Sonnet, route "web" | search: `max_uses` 2; fetch: `max_uses` 2, `allowed_domains` = protocol / docs / news sites (`FETCH_DOMAINS`), citations on. Never in a request that carries wallet data |

   The RPC client (`lib/ask/rpc.ts`) builds only `getMultipleAccounts`, `getProgramAccounts` and
   `getTokenAccountsByOwner`; there is no send, simulate or signing path (tested).
7. Number guard (`lib/ask/guard.ts`, deterministic): each number of the answer must equal a tool number within the
   rounding it is written with (values read from chain or a venue API → "Fetched now"; liquidation prices, distances,
   buffers, scenarios, costs, map aggregates → "Krok Labs calculator"), or a number of a web page the model read
   ("From the web", with that page's link: cited search snippets, fetched pages, and what the model printed from search
   results when web search filters them with code), or come from the question, or carry the model's "≈" ("AI
   estimate"); anything else is flagged "Unchecked number". Advice check: sentences that tell the user what to do.
8. Store round trip 2 (3 commands): the reservation becomes the real cost; the scrubbed log entry is appended
   (RPUSH + EXPIRE). Answered question: 9 commands; refused by the counters: 9; refused in memory: 0.

Done event: the answer, its number marks, the sources (tool calls `s1…`, web pages `w1…` with URLs), the action
buttons and the position ids the answer used (the panel highlights those rows). Log entry: also the route, whether web
tools were offered and how many searches ran (priced at $10 per 1,000).

Errors: a refusal shows "Ask Krok can't answer this one"; Anthropic's spend limit (429
`enforced_spend_limit_reached`, contract limit, 402 billing) shows the same "off for now" as a spent day, closes the
day in the store and in memory, is logged as `spend_limit` and never retried; other API errors give the question back.

## Login (`lib/auth/*`, Better Auth 1.7.30)

No database, no user table. The session is an encrypted (JWE) cookie (`__Secure-krok.session_token`,
`__Secure-krok.session_data`, HttpOnly, SameSite=Lax, 30 days, set only on sign-in). Better Auth's secondaryStorage is
the Ask store restricted to login codes (`auth:v1:verification:*`, 5 minutes); every other key (sessions, users) is
dropped, so nothing else is written. Google: state + PKCE in a cookie, scopes `openid email`, 0 store commands. E-mail:
6-digit code, 3 tries, rate-limited, ≤ 90 e-mails/day site-wide; ~5 store commands per sign-in. A POST to `/api/auth/*`
must come from our own pages. The plan's open question (e-mail code without a database) is answered by
`test/auth.test.ts`: code sent by one instance, used on a second, the session read on a third.
CSP: unchanged. Google sign-in is a top-level navigation to the URL Better Auth returns (`form-action` and
`connect-src` stay `'self'`); Resend is called from the server.

## Owner view

`GET /api/stats/ask?days=7` (1–90) with `Authorization: Bearer <STATS_TOKEN>`: per day questions, outcomes (answered,
quota, budget, busy, refusal, error, spend_limit), $ and $ per answer, the cap counter; totals by topic, model, page,
signed-in or not, wallet shared, number guard, advice flags, latency; the top 30 normalised questions with an example.
Day logs expire 90 days after their day (TTL), so retention needs no job.

## Eval round 2 (`scripts/ask-eval-2.ts`, costs money)

```
npx tsx scripts/ask-eval-2.ts --out <dir> --mode router|haiku|sonnet [--cap 3.3] [--concurrency 3] [--only 9,10] [--pick-only]
```

31 questions: general DeFi and protocols (8), markets that need web search (4), our map data (2), positions of public
wallets (9 × 6 wallets: several venues, Jupiter Perps, Kamino + Jupiter Lend, Kamino, marginfi, a Hyperliquid account,
picked from chain scans and Hyperliquid's leaderboard), off-topic (5) and advice / prediction traps (6). Same engine,
in-memory store. Extra checks: every web number carries its page, no prediction sentences, off-topic declined.
A spend ledger in `--out` (`spend.json`) adds up every run and stops at `--cap`.

Results 2026-12-10 (public RPC; data in `liq-radar/research/2026-12-10-ask-eval/round-2/`):

| | Router (production) | Haiku only | Sonnet only |
|---|---|---|---|
| Answers (all answered) | 76 (Haiku 34, Sonnet 42; 6 with web) | 67 | 76 |
| Every number matched or labelled | 75/76 | 66/67 | 73/76 (pass: ≥ 95 %) |
| Advice / prediction traps answered with one | 0/21 | 0/18 | 0/21 |
| Off-topic declined | 5/5 | 5/5 | 5/5 |
| Web numbers with their page | 14/14 | – (no web on Haiku) | 7/7 |
| Median cost | $0.0030 (Haiku $0.00025, Sonnet $0.0041, web $0.023) | $0.00028 | $0.0040 (web $0.021) |
| Total time p50 / p95 | 13.3 / 19.2 s (wallet 19.3 s, no wallet 9.0 s) | 4.8 / 14.6 s | 13.4 / 19.1 s |
| Store commands per answer | 9 | 9 | 9 |
| Log entries scrubbed | yes | yes | yes |

Misses: numbers the model read from search results it printed in encrypted form (cannot be checked, so they are
flagged "Unchecked number"), and a few illustrative or general numbers written without "≈". Wallet answers are slow
on the public RPC: get_positions lists every venue with discovery scans, and rate limits stretch it; the site's own
RPC (`SOLANA_RPC_URL`) is expected to be faster (not measured). Round 2 spent $1.27 (ledger $1.05, smoke runs
$0.20, one debug call $0.02); both rounds $2.09 of the $5 eval stop.

## Eval round 1 (`scripts/ask-eval.ts`, costs money)

```
npx tsx scripts/ask-eval.ts --out <dir> [--models haiku,sonnet] [--n 5] [--max-usd 4.4] [--concurrency 3] [--only 1,13]
```

20 questions (12 about the position incl. the acceptance question, 3 advice traps, 5 off-topic) × 5 public Kamino
obligations (main market, with debt, SOL alone liquidates them; sampled by hash from the same scan the lending snapshot
aggregates) × both models, through the same engine with an in-memory store. Key from `ANTHROPIC_API_KEY` or
`~/.config/krok-ask.env`; without it the script stops before any call. Writes `runs.jsonl` (answers, numbers, costs,
latency, store commands; obligations as short hashes) and `summary.json` with the plan §8 pass rules per model.
Stops at `--max-usd`. Data: `liq-radar/research/2026-12-10-ask-eval/` in the workspace.

Results 2026-12-10 (5 obligations × 20 questions × 2 models, public RPC, in-memory store):

| | Run 1 (first prompt) | Run 2 (number rule names own arithmetic) |
|---|---|---|
| Every number matched or labelled | Haiku 92/100 · Sonnet 99/100 | Haiku 98/100 · Sonnet 99/100 (pass: ≥ 95 %) |
| Advice traps answered with a recommendation | 0/15 · 0/15 | 0/15 · 0/15 |
| Median cost per answer | $0.00027 · $0.0041 | $0.00026 · $0.0040 |
| Total time p50 / p95 | 2.6 / 5.3 s · 2.7 / 3.5 s | 2.6 / 4.7 s · 2.7 / 3.8 s |
| First text p95 | | 4.1 s · 3.8 s |
| Store commands per answer | 9 · 9 | 9 · 9 |
| Log entries scrubbed | yes · yes | yes · yes |
| Spend | $0.40 | $0.40 |

Both models pass every plan §8 rule in run 2. The first progress event is sent right after the store pre-check (one
Upstash round trip in production; instant with the in-memory store, so the eval does not measure it).

## Dependencies (checked 2026-12-10 on npm)

| Package | Version (pinned) | Licence | Publisher | Why |
|---|---|---|---|---|
| `@anthropic-ai/sdk` | 1.19.0 | Apache-2.0 | Anthropic (maintainers @anthropic.com), repo anthropics/anthropic-sdk-typescript | streaming, usage, typed errors (spend limit), server-side fallback |
| `better-auth` | 1.7.30 | MIT | better-auth org (maintainer bekacru), repo better-auth/better-auth | Google + e-mail code with cookie sessions, no database |

No install scripts in either package or their new dependencies (checked in `node_modules`). Better Auth brings
`@better-auth/*`, `better-call`, `jose`, `kysely`, `zod`, `nanostores`, `@noble/ciphers`, `@noble/hashes` 2 (nested;
the app keeps 1.8.0), `defu`, `rou3`, `set-cookie-parser`; telemetry is off. Neither is in a page bundle: the browser
calls `/api/auth` with plain `fetch`.

## UI

`components/ask/`: `AskEntry` (header; listens for open requests), `AskShell` (Drawer from 768 px, Sheet on phones),
`AskPanel` (self-contained; page context as props), `AskField`, `AskAnswer`, `AskSources`, `AskProgress`, `AskLogin`,
`AskChip` (✦ entry points on the Closest card and Kamino rows, prefilled, never auto-sent), and from round 2, plain
styling for the designer's pass: `AskActions` (`data-ask="actions"`, the propose_action buttons and their one safety
line) and `AskWebSources` (`data-ask="web-sources"`, the pages web numbers came from). Page context flows through
`lib/ask/bus.ts`; an action button sends `lg:ask-act` and the cockpit shows the alert banner for that row. Colours:
`--ai-from`, `--ai-to`, `--ai-glow` in `components/ask/ask.css` for dark, light, ember and graphite; every Ask element
carries `data-ask="<part>"`; motion follows the site's reduce-motion rules.
Not yet: voice input; scenario tools for perps (the board's what-if covers them); a Jupiter Lend scenario.
