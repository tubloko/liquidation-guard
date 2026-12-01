// M8: mobile "open in your wallet's browser" links.
import { describe, expect, it } from "vitest";
import { isMobileBrowser, walletBrowseLinks } from "../lib/wallet/deeplink";

describe("wallet browse links", () => {
  it("Phantom and Solflare universal links carry the encoded page URL and our origin as ref", () => {
    const l = walletBrowseLinks("https://solana-liquidation-guard.vercel.app/w/Abc?x=1");
    expect(l.map((x) => x.name)).toEqual(["Phantom", "Solflare"]);
    expect(l[0].href).toBe("https://phantom.app/ul/browse/https%3A%2F%2Fsolana-liquidation-guard.vercel.app%2Fw%2FAbc%3Fx%3D1?ref=https%3A%2F%2Fsolana-liquidation-guard.vercel.app");
    expect(l[1].href).toBe("https://solflare.com/ul/v1/browse/https%3A%2F%2Fsolana-liquidation-guard.vercel.app%2Fw%2FAbc%3Fx%3D1?ref=https%3A%2F%2Fsolana-liquidation-guard.vercel.app");
  });
  it("no links for plain-http non-local pages", () => {
    expect(walletBrowseLinks("http://example.org/")).toEqual([]);
  });
  it("detects phones and iPadOS (desktop UA + touch)", () => {
    expect(isMobileBrowser("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148")).toBe(true);
    expect(isMobileBrowser("Mozilla/5.0 (Linux; Android 15; Pixel 9) Chrome/140 Mobile Safari/537.36")).toBe(true);
    expect(isMobileBrowser("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15", 5)).toBe(true);
    expect(isMobileBrowser("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/140", 0)).toBe(false);
  });
});
