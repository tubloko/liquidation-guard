// Domain readiness: every absolute site URL comes from lib/site.mjs (NEXT_PUBLIC_SITE_URL, else the legacy Vercel
// host), the origin checks accept the old and the new host during the move, and the legacy-host redirect is off by
// default.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import { LEGACY_SITE, legacyHostRedirects, parseOrigin, siteOrigin, siteOrigins } from "@/lib/site.mjs";
import { allowedOrigins, isAllowedOrigin } from "@/lib/rpc/edgeGuard";
import { alertLink } from "@/lib/alerts/deeplink";
import { belowMessage } from "@/lib/alerts/telegram";
import { cspHeader } from "@/lib/security/csp.mjs";
import { syntheticKey } from "./synthetic";

const NEW = "https://kroklabs.com";
const W = syntheticKey("jupiter/wallet-04");
const POS = `jup:${syntheticKey("jupiter/position-a")}`;

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("site origin (lib/site.mjs)", () => {
  it("defaults to the legacy Vercel host, so nothing changes until the release", () => {
    expect(LEGACY_SITE).toBe("https://solana-liquidation-guard.vercel.app");
    for (const bad of [undefined, null, "", "  ", "kroklabs.com", "http://kroklabs.com", "javascript:alert(1)", "https://u:p@kroklabs.com"]) expect(siteOrigin(bad)).toBe(LEGACY_SITE);
  });
  it("takes NEXT_PUBLIC_SITE_URL as an origin: no path, no trailing slash", () => {
    expect(siteOrigin("https://kroklabs.com/")).toBe(NEW);
    expect(siteOrigin(" https://kroklabs.com/some/path?x=1 ")).toBe(NEW);
    expect(parseOrigin("http://localhost:3000/")).toBe("http://localhost:3000");
  });
  it("SITE_URL follows the build env: legacy without it, the new domain with it", async () => {
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "");
    expect((await import("@/lib/site.mjs")).SITE_URL).toBe(LEGACY_SITE);
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://kroklabs.com/");
    expect((await import("@/lib/site.mjs")).SITE_URL).toBe(NEW);
  });
  it("siteOrigins: legacy always, plus the configured origin and its www twin", () => {
    expect(siteOrigins(undefined)).toEqual([LEGACY_SITE]);
    expect(siteOrigins(NEW)).toEqual([LEGACY_SITE, NEW, "https://www.kroklabs.com"]);
    expect(siteOrigins("https://www.kroklabs.com")).toEqual([LEGACY_SITE, "https://www.kroklabs.com", NEW]);
    expect(siteOrigins("http://localhost:3000")).toEqual([LEGACY_SITE]);
  });
});

describe("origin checks (/api/rpc, /api/feedback) during the move", () => {
  const previews = ["https://solana-liquidation-guard-git-main-tubloko.vercel.app", "https://solana-liquidation-guard-abc123-team.vercel.app"];
  it("today (no NEXT_PUBLIC_SITE_URL): legacy host and previews, not the new domain", () => {
    const a = allowedOrigins({ NEXT_PUBLIC_SITE_URL: "" });
    for (const o of [LEGACY_SITE, ...previews, "http://localhost:3000"]) expect(isAllowedOrigin(o, a), o).toBe(true);
    expect(isAllowedOrigin(NEW, a)).toBe(false);
  });
  it("after the release: the new domain, its www, the legacy host and previews", () => {
    const a = allowedOrigins({ NEXT_PUBLIC_SITE_URL: NEW });
    for (const o of [NEW, "https://www.kroklabs.com", LEGACY_SITE, ...previews]) expect(isAllowedOrigin(o, a), o).toBe(true);
    for (const o of ["https://kroklabs.com.evil.example", "https://evilkroklabs.com", "http://kroklabs.com", "https://api.kroklabs.com"]) expect(isAllowedOrigin(o, a), o).toBe(false);
  });
});

describe("Telegram links", () => {
  it("alert links use the configured site, else the legacy host", () => {
    expect(alertLink(NEW, W, POS)!.startsWith(`${NEW}/w/${W}?pos=`)).toBe(true);
    expect(alertLink("", W, POS)!.startsWith(`${LEGACY_SITE}/w/${W}?pos=`)).toBe(true);
    const e = { id: POS, label: "Jupiter SOL long", distance: 0.02, metric: "distance" as const };
    expect(belowMessage(e as never, { wallet: W, threshold: 0.05 }, NEW)).toContain(`${NEW}/w/${W}`);
    expect(belowMessage(e as never, { wallet: W, threshold: 0.05 })).toContain(`${LEGACY_SITE}/w/${W}`);
  });
});

describe("legacy host redirect (REDIRECT_OLD_HOST_TO)", () => {
  it("is off by default and for anything that is not an https origin other than the legacy host", () => {
    for (const v of [undefined, "", "kroklabs.com", "http://kroklabs.com", LEGACY_SITE, `${LEGACY_SITE}/`]) expect(legacyHostRedirects({ REDIRECT_OLD_HOST_TO: v })).toEqual([]);
  });
  it("on: 308 (permanent) from the legacy host only, path kept, /api left alone", () => {
    const r = legacyHostRedirects({ REDIRECT_OLD_HOST_TO: "https://kroklabs.com/" });
    expect(r).toHaveLength(2);
    for (const x of r) {
      expect(x.permanent).toBe(true);
      expect(x.has).toEqual([{ type: "host", value: "solana-liquidation-guard\\.vercel\\.app" }]);
      expect(new RegExp(`^${x.has[0].value}$`).test("solana-liquidation-guard.vercel.app")).toBe(true);
      expect(new RegExp(`^${x.has[0].value}$`).test("solana-liquidation-guard-git-main-tubloko.vercel.app")).toBe(false);
      expect(x.destination.startsWith(`${NEW}/`)).toBe(true);
    }
    // Match the sources with the path-to-regexp build Next.js itself uses.
    const { pathToRegexp } = createRequire(import.meta.url)("next/dist/compiled/path-to-regexp") as { pathToRegexp: (p: string) => RegExp };
    const matches = (p: string) => r.some((x) => pathToRegexp(x.source).test(p));
    for (const p of ["/", "/w/abc", "/map/SOL", "/method", "/apiary", "/opengraph-image"]) expect(matches(p), p).toBe(true);
    for (const p of ["/api/telegram", "/api/alerts/run", "/api/rpc", "/api"]) expect(matches(p), p).toBe(false);
  });
});

describe("CSP follows the data host", () => {
  it("lists a configured snapshot origin next to the default one", () => {
    const c = cspHeader(false, ["https://abc.public.blob.vercel-storage.com/data"]);
    expect(c).toContain("https://raw.githubusercontent.com https://abc.public.blob.vercel-storage.com");
    expect(cspHeader(false, [undefined, "", "nonsense"])).toBe(cspHeader(false));
  });
});
