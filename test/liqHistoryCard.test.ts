// The opt-in Liquidation history card on the board (docs/liq-history.md): presets, "More cards", the shared link, CSP.
import { describe, expect, it } from "vitest";
import { CARD_IDS, CARD_LINKS, OPTIONAL_CARDS, PHONE_CARDS, PRESETS, presetLayout } from "../lib/layout/presets";
import { withOptional } from "../components/board/useBoardLayout";
import { cspHeader } from "../lib/security/csp.mjs";
import { GMTRADE_INDEXER } from "../lib/liqHistory/gmtrade";

describe("opt-in card", () => {
  it("is a known card, in Everything only, off the phone defaults, and linkable", () => {
    expect(CARD_IDS).toContain("liqhist");
    expect(OPTIONAL_CARDS).toEqual(["liqhist"]);
    expect(PRESETS.all.order).toContain("liqhist");
    expect(PRESETS.perps.order).not.toContain("liqhist");
    expect(PRESETS.borrower.order).not.toContain("liqhist");
    for (const p of Object.values(PHONE_CARDS)) expect(p).not.toContain("liqhist");
    expect(CARD_LINKS.liquidations).toBe("liqhist");
  });
  it("waits in More cards on boards that do not list it, and is dealt at the end once revealed", () => {
    const perps = presetLayout("perps");
    const split = { visible: perps, more: [] };
    expect(withOptional(perps, split, undefined).more).toEqual(["liqhist"]);
    const r = withOptional(perps, split, new Set(["liqhist"]));
    expect(r.more).toEqual([]);
    expect(r.visible.order.at(-1)).toBe("liqhist");
    const all = presetLayout("all");
    expect(withOptional(all, { visible: all, more: [] }, undefined)).toEqual({ visible: all, more: [] });
  });
  it("the GMTrade indexer origin is in the CSP (the card asks it for the wallet's own liquidations)", () => {
    expect(cspHeader()).toContain(new URL(GMTRADE_INDEXER).origin);
  });
});
