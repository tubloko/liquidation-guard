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
3. Store round trip 1 (6 commands): per-identity and global day counters, the day's micro-USD with a reservation of a
   Sonnet answer's worst case ($0.18 = 4 calls × (10K input + 2K output)). Model: Sonnet 5.5 below 80 % of the cap,
   Haiku 5.5 above; refused ("off for now, back at 00:00 UTC") when even Haiku's worst case would pass the cap.
   Store unreachable → Ask is off (fail closed).
4. Model loop (Anthropic SDK `beta.messages.stream`, effort `low`, adaptive thinking, at most 4 calls of 2,000 tokens,
   the last one without tool use). Frozen system prompt + tool list are the cached prefix. Sonnet asks for the
   server-side fallback (`fallbacks: "default"`); Haiku has none. SDK retries are off.
5. One tool, `kamino_scenario` (`lib/ask/kamino.ts`), offered only when "Use this wallet" was ticked: reads the named
   Kamino obligation from chain (`@kroklabs/core/kamino/read`, getMultipleAccounts only through `lib/ask/rpc.ts`),
   checks the wallet owns it, computes liquidation price, distance, buffer and the same after repaying an amount
   (`@kroklabs/core/kamino/math`, the action sheet's math). The model sees K1, K2 …, never an address.
6. Number guard (`lib/ask/guard.ts`, deterministic): each number of the answer must equal a tool number within the
   rounding it is written with (chain values → "Fetched now", computed values → "Krok Labs calculator"), or come from
   the question, or carry the model's "≈" ("AI estimate"); anything else is flagged "Unchecked number". Advice check:
   sentences that tell the user what to do (not a refusal to advise).
7. Store round trip 2 (3 commands): the reservation becomes the real cost; the scrubbed log entry is appended
   (RPUSH + EXPIRE). Answered question: 9 commands; refused by the counters: 9; refused in memory: 0.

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

## Eval (`scripts/ask-eval.ts`, costs money)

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
`AskChip` (✦ entry points on the Closest card and Kamino rows, prefilled, never auto-sent). Page context flows through
`lib/ask/bus.ts`. Colours: `--ai-from`, `--ai-to`, `--ai-glow` in `components/ask/ask.css` for dark, light, ember and
graphite; every Ask element carries `data-ask="<part>"`; motion follows the site's reduce-motion rules.
Not in this round: web search / fetch, voice input, tools beyond `kamino_scenario`, perps rows (no perps tool yet),
the phone view of `/w` (the header entry works there; the card entry points live on the board).
