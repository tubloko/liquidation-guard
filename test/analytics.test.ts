// Page-view analytics must never carry a wallet address or a query string.
import { describe, expect, it } from "vitest";
import { redactAnalyticsUrl } from "../components/SiteAnalytics";

const SITE = "https://solana-liquidation-guard.vercel.app";
const WALLET = "11111111111111111111111111111111";

describe("analytics URL redaction", () => {
  it("replaces the wallet in /w/<address> and drops query and hash", () => {
    expect(redactAnalyticsUrl(`${SITE}/w/${WALLET}?label=me#pos`)).toBe(`${SITE}/w/[address]`);
    expect(redactAnalyticsUrl(`${SITE}/w/${WALLET}/`)).toBe(`${SITE}/w/[address]/`);
  });
  it("keeps other paths, without query strings", () => {
    expect(redactAnalyticsUrl(`${SITE}/map/SOL?series=both`)).toBe(`${SITE}/map/SOL`);
    expect(redactAnalyticsUrl(`${SITE}/?wallet=${WALLET}`)).toBe(`${SITE}/`);
  });
  it("never contains the address", () => {
    for (const u of [`${SITE}/w/${WALLET}`, `${SITE}/wallets?w=${WALLET}`, `${SITE}/#${WALLET}`]) {
      expect(redactAnalyticsUrl(u)).not.toContain(WALLET);
    }
  });
});
