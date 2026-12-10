// M5: the Content-Security-Policy allows exactly what the app talks to, and no third-party scripts.
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import { cspHeader } from "../lib/security/csp.mjs";
import { JUPITER_API } from "@kroklabs/core/jupiter/constants";
import { PHOENIX_API, PHOENIX_WS } from "../lib/phoenix/client";
import { DATA_BASE_URL } from "../lib/data/fetchMap";
import { KEEPER_API } from "@kroklabs/core/gmtrade/constants";
import { HL_INFO_URL } from "../lib/hyperliquid/api";

const dir = (csp: string, name: string) => csp.split("; ").find((d) => d.startsWith(name + " "))!.split(" ").slice(1);

describe("CSP", () => {
  const csp = cspHeader(false);
  it("connect-src covers our API, Jupiter, Phoenix (REST + WS), the snapshot host and the public RPC", () => {
    const c = dir(csp, "connect-src");
    for (const u of [JUPITER_API, PHOENIX_API, PHOENIX_WS, new URL(DATA_BASE_URL).origin, "https://api.mainnet-beta.solana.com"]) expect(c).toContain(new URL(u).origin);
    expect(c).toContain("'self'");
  });
  it("GMTrade's keeper price API is allowed by its exact origin (it receives token mints only)", () => {
    expect(dir(csp, "connect-src")).toContain(new URL(KEEPER_API).origin);
    expect(new URL(KEEPER_API).origin).toBe("https://keeper-prod-api.gmtrade.xyz");
  });
  it("Hyperliquid's Info API is allowed by its exact origin (browser reads of the EVM accounts on screen)", () => {
    expect(dir(csp, "connect-src")).toContain(new URL(HL_INFO_URL).origin);
    expect(new URL(HL_INFO_URL).origin).toBe("https://api.hyperliquid.xyz");
  });
  it("no third-party script origins; no eval in production; no framing, plugins or base hijack", () => {
    expect(dir(csp, "script-src")).toEqual(["'self'", "'unsafe-inline'"]);
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'self'");
    expect(cspHeader(true)).toContain("'unsafe-eval'");
  });
  it("wallet icons (data: URIs) can render", () => {
    expect(dir(csp, "img-src")).toContain("data:");
  });
  it("next.config.mjs sends it on every route", () => {
    const cfg = fs.readFileSync(new URL("../next.config.mjs", import.meta.url), "utf8");
    expect(cfg).toMatch(/Content-Security-Policy", value: cspHeader\(/);
    expect(cfg).toMatch(/source: "\/\(\.\*\)"/);
  });
});
