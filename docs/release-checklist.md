# Release checklist: Krok Labs on kroklabs.com

After the Solana Perps hackathon result (production `main` is frozen until then). The app already says Krok Labs on
`feature/waterline`; these steps move the domain and close the open-source phase. Decisions: liq-radar/decisions.md,
2026-12-09 entries.

## Domain
- [ ] DNS at Squarespace: `kroklabs.com` A → Vercel (76.76.21.21 or the value Vercel shows), `www` CNAME →
      `cname.vercel-dns.com`. Keep the Google Workspace MX and SPF (TXT) records as they are.
- [ ] Vercel: add `kroklabs.com` and `www.kroklabs.com` to the project; `www` redirects to the apex.
- [ ] Redirect `solana-liquidation-guard.vercel.app` → `https://kroklabs.com` (permanent, path kept).
- [ ] Site URL: `NEXT_PUBLIC_SITE_URL=https://kroklabs.com` in Vercel; update the fallbacks in `app/layout.tsx`
      (metadataBase), `lib/alerts/deeplink.ts` (DEFAULT_SITE), `lib/rpc/edgeGuard.ts` (PRODUCTION_ORIGIN, preview
      regex) and their tests.
- [ ] Telegram: alert links follow the site URL; check the bot's name, description and profile picture in BotFather
      (Krok Labs mark), and the webhook URL (`/api/telegram`) on the new domain.
- [ ] Mail: `hello@kroklabs.com` alias in Google Admin (instead of publishing the personal address).

## Repo private (after the domain works)
- [ ] Move map snapshots off `raw.githubusercontent.com/tubloko/liquidation-guard/data` (public data repo or Vercel
      Blob); update `NEXT_PUBLIC_DATA_BASE_URL` and the CSP `connect-src`.
- [ ] Move the snapshot and alerts schedules off this repo's GitHub Actions (private free plan: 2,000 min/month).
- [ ] Replace the "Open source (MIT)" / GitHub links in the UI (footer, proof card, Method, feedback "Open an issue"
      fallback) and the README's open-source wording.
- [ ] Flip the repo to private. Already published MIT code stays MIT.
