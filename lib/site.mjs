// The site's own absolute URL, from one place. Plain .mjs so next.config.mjs can import it (redirects); typed in
// site.d.mts; unit-tested in test/site.test.ts.
//
// NEXT_PUBLIC_SITE_URL (build env, e.g. https://kroklabs.com) is the canonical origin: metadataBase (OG / Twitter
// image URLs), the links in Telegram alerts, and one of the origins /api/rpc and /api/feedback accept. Unset or
// malformed -> LEGACY_SITE, the Vercel production host, so nothing changes until the release sets it.
//
// The transition (docs/release-checklist.md): the origin checks accept BOTH the legacy host and the configured one
// (plus its www twin), so pages already open on the old host keep working while DNS and redirects settle.
//
// REDIRECT_OLD_HOST_TO (build env, OFF when unset): an https origin to which requests for the legacy host are
// redirected permanently (308), path and query kept. Page routes only: /api/* on the legacy host keeps answering
// (the Telegram webhook and the alert schedule may still point there; webhooks do not follow redirects).
// Preview hosts are never redirected. It is a next.config redirect, so changing it needs a redeploy.

export const LEGACY_HOST = "solana-liquidation-guard.vercel.app";
export const LEGACY_SITE = `https://${LEGACY_HOST}`;

const isLocal = (h) => h === "localhost" || h === "127.0.0.1" || h === "[::1]";

/**
 * An https origin (http only for localhost) with no path and no trailing slash, or null.
 * @param {string | undefined | null} raw
 * @returns {string | null}
 */
export function parseOrigin(raw) {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const u = new URL(raw.trim());
    if (u.username || u.password) return null;
    if (u.protocol === "https:" || (u.protocol === "http:" && isLocal(u.hostname))) return u.origin;
  } catch {}
  return null;
}

/**
 * The canonical site origin: `raw` when it is a valid origin, else LEGACY_SITE.
 * @param {string | undefined | null} raw
 * @returns {string}
 */
export function siteOrigin(raw) {
  return parseOrigin(raw) ?? LEGACY_SITE;
}

/** This build's site origin (NEXT_PUBLIC_SITE_URL is inlined at build time on the client). */
export const SITE_URL = siteOrigin(process.env.NEXT_PUBLIC_SITE_URL);

/**
 * Origins that are "this site" for same-site checks: the legacy host, the configured origin and its www / apex twin.
 * @param {string | undefined | null} raw NEXT_PUBLIC_SITE_URL
 * @returns {string[]}
 */
export function siteOrigins(raw) {
  const out = new Set([LEGACY_SITE]);
  const o = parseOrigin(raw);
  if (o && o.startsWith("https://")) {
    out.add(o);
    const host = new URL(o).host;
    if (!isLocal(host) && host.split(".").length >= 2) out.add(host.startsWith("www.") ? `https://${host.slice(4)}` : `https://www.${host}`);
  }
  return [...out];
}

/**
 * next.config redirects for the legacy host: [] (off) unless REDIRECT_OLD_HOST_TO is a valid https origin that is not
 * the legacy host itself.
 * @param {Record<string, string | undefined>} env
 * @returns {{ source: string; has: { type: "host"; value: string }[]; destination: string; permanent: true }[]}
 */
export function legacyHostRedirects(env) {
  const to = parseOrigin(env.REDIRECT_OLD_HOST_TO);
  if (!to || !to.startsWith("https://") || to === LEGACY_SITE) return [];
  const has = [{ type: /** @type {const} */ ("host"), value: LEGACY_HOST.replace(/\./g, "\\.") }];
  return [
    // "/" itself, then every path that does not start with api/ (the query string is kept by Next.js).
    { source: "/", has, destination: `${to}/`, permanent: true },
    { source: "/:path((?!api/|api$).*)", has, destination: `${to}/:path`, permanent: true },
  ];
}
