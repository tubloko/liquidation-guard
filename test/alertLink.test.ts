// Step 4b, alert -> action: the Telegram "below" message links back to the wallet's cockpit with the position
// highlighted; the page offers the add-collateral preview behind a button and never acts on the link by itself.
import fs from "node:fs";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { alertLink, DEFAULT_SITE, isPositionId, parseAlertParams, resolveAlertFocus, siteOrigin } from "@/lib/alerts/deeplink";
import { belowMessage, handleUpdate, runAlerts, startPayload, type Store } from "@/lib/alerts/telegram";
import { redactAnalyticsUrl } from "@/components/SiteAnalytics";
import PositionsTable, { type Row } from "@/components/cockpit/PositionsTable";
import { syntheticKey } from "./synthetic";

const W = syntheticKey("jupiter/wallet-04");
const POS = `jup:${syntheticKey("jupiter/position-a")}`;
const PHX = "phx:0:SOL-PERP";
const read = (f: string) => fs.readFileSync(new URL(`../${f}`, import.meta.url), "utf8");

describe("alert link", () => {
  it("opens the wallet's cockpit with the position, and suggests add collateral only for Jupiter", () => {
    expect(alertLink("https://example.org", W, POS)).toBe(`https://example.org/w/${W}?pos=${encodeURIComponent(POS)}&act=add`);
    expect(alertLink("https://example.org", W, PHX)).toBe(`https://example.org/w/${W}?pos=${encodeURIComponent(PHX)}`);
    expect(alertLink(undefined, W, POS)!.startsWith(`${DEFAULT_SITE}/w/${W}?pos=`)).toBe(true);
  });
  it("is not built from a malformed wallet or position id", () => {
    expect(alertLink("https://example.org", "not-a-wallet", POS)).toBeNull();
    for (const bad of ["jup:x", "x", "", "jup:" + "0".repeat(40), `${POS}&act=add`, "phx:0:SOL PERP", "javascript:alert(1)", `${POS}/../../x`]) {
      expect(isPositionId(bad)).toBe(false);
      expect(alertLink("https://example.org", W, bad)).toBeNull();
    }
  });
  it("the site origin is https (or local http) and nothing more than an origin", () => {
    expect(siteOrigin("https://example.org/some/path?x=1")).toBe("https://example.org");
    expect(siteOrigin("http://localhost:3201/")).toBe("http://localhost:3201");
    for (const bad of [undefined, "", "http://example.org", "javascript:alert(1)", "ftp://x", "nonsense"]) expect(siteOrigin(bad)).toBe(DEFAULT_SITE);
  });
});

describe("Telegram below message", () => {
  const sub = { wallet: W, threshold: 0.1 };
  it("keeps the alert line and adds the link on its own line", () => {
    const t = belowMessage({ id: POS, label: "Jupiter SOL long", distance: 0.042 }, sub, "https://example.org");
    const [head, link] = t.split("\n");
    expect(head).toBe(`⚠️ Jupiter SOL long (${W.slice(0, 4)}…${W.slice(-4)}): 4.2% to liquidation — below your 10.0% alert.`);
    expect(link).toBe(`Open the position (you can preview adding collateral there): https://example.org/w/${W}?pos=${encodeURIComponent(POS)}&act=add`);
    expect(t.split("\n")).toHaveLength(2);
  });
  it("a Phoenix position links without the add hint; a liquidated one says so; a bad id sends no link", () => {
    const phx = belowMessage({ id: PHX, label: "Phoenix SOL long", distance: null }, sub, "https://example.org");
    expect(phx).toContain("at or past its liquidation price");
    expect(phx).toContain(`Open the position: https://example.org/w/${W}?pos=${encodeURIComponent(PHX)}`);
    expect(phx).not.toContain("act=add");
    expect(belowMessage({ id: "jup:x", label: "Jupiter SOL long", distance: 0.05 }, sub)).not.toContain("http");
  });
  it("the worker sends it for a crossing, the recovered message has no link, and link previews stay off", async () => {
    const m = new Map<string, string>(), sets = new Map<string, Set<string>>();
    const store: Store = {
      get: async (k) => m.get(k) ?? null,
      set: async (k, v, o) => (o?.nx && m.has(k) ? false : (m.set(k, v), true)),
      del: async (k) => void m.delete(k),
      sadd: async (k, v) => void (sets.get(k) ?? sets.set(k, new Set()).get(k)!).add(v),
      srem: async (k, v) => void sets.get(k)?.delete(v),
      smembers: async (k) => [...(sets.get(k) ?? [])],
    };
    const sent: string[] = [];
    const send = async (_c: string, t: string) => void sent.push(t);
    await handleUpdate({ update_id: 1, message: { chat: { id: 7 }, text: `/start ${startPayload(W, 10)}` } } as never, { store, send });
    sent.length = 0;
    let d = 0.05;
    const readPositions = async () => [{ id: POS, label: "Jupiter SOL long", distance: d }];
    expect((await runAlerts({ store, send, read: readPositions, site: "https://example.org" })).sent).toBe(1);
    expect(sent[0]).toContain(`https://example.org/w/${W}?pos=${encodeURIComponent(POS)}&act=add`);
    d = 0.3;
    await runAlerts({ store, send, read: readPositions, site: "https://example.org" });
    expect(sent.at(-1)).toMatch(/back above/);
    expect(sent.at(-1)).not.toContain("http");
    expect(read("lib/alerts/telegram.ts")).toContain("disable_web_page_preview: true");
    expect(read("app/api/alerts/run/route.ts")).toContain("site: process.env.NEXT_PUBLIC_SITE_URL");
  });
});

describe("the page handles ?pos=&act=", () => {
  it("parses only well-formed params; act=add is a hint for Jupiter positions only", () => {
    expect(parseAlertParams(`?pos=${encodeURIComponent(POS)}&act=add`)).toEqual({ pos: POS, add: true });
    expect(parseAlertParams(`?pos=${encodeURIComponent(POS)}`)).toEqual({ pos: POS, add: false });
    expect(parseAlertParams(`?pos=${encodeURIComponent(PHX)}&act=add`)).toEqual({ pos: PHX, add: false });
    expect(parseAlertParams(`?pos=${encodeURIComponent(POS)}&act=sign`)).toEqual({ pos: POS, add: false });
    for (const s of ["", "?act=add", "?pos=", "?pos=jup:x&act=add", "?pos=%3Cscript%3E&act=add", "?pos=jup%3A..%2F..%2Fx"]) expect(parseAlertParams(s)).toEqual({ pos: null, add: false });
    // the alert link round-trips
    expect(parseAlertParams(new URL(alertLink("https://example.org", W, POS)!).search)).toEqual({ pos: POS, add: true });
  });
  it("offers the preview only when that position is open in this wallet and can take collateral; never an action", () => {
    const rows = [{ id: `${W}|${POS}` }, { id: `${W}|${PHX}` }];
    const yes = () => true, no = () => false;
    expect(resolveAlertFocus({ pos: null, add: false }, W, rows, true, yes)).toBeNull();
    expect(resolveAlertFocus({ pos: POS, add: true }, W, rows, true, yes)).toEqual({ row: rows[0], offerAdd: true, missing: false });
    expect(resolveAlertFocus({ pos: POS, add: true }, W, rows, true, no)).toEqual({ row: rows[0], offerAdd: false, missing: false });
    expect(resolveAlertFocus({ pos: POS, add: false }, W, rows, true, yes)!.offerAdd).toBe(false);
    // another wallet's position with the same id is not this wallet's row
    const other = syntheticKey("jupiter/wallet-01");
    expect(resolveAlertFocus({ pos: POS, add: true }, other, rows, true, yes)).toEqual({ row: null, offerAdd: false, missing: true });
    // still loading: not "missing" yet
    expect(resolveAlertFocus({ pos: POS, add: true }, W, [], false, yes)).toEqual({ row: null, offerAdd: false, missing: false });
    expect(Object.keys(resolveAlertFocus({ pos: POS, add: true }, W, rows, true, yes)!).sort()).toEqual(["missing", "offerAdd", "row"]);
  });
  it("the cockpit never opens the sheet from the link: setAddId is only called from click handlers", () => {
    const src = read("components/cockpit/Cockpit.tsx");
    // every call site of the sheet opener is an onClick, the sheet's own onClose, or the callback handed to cards
    const calls = [...src.matchAll(/setAddId\(([^)]*)\)/g)].map((m) => src.slice(Math.max(0, m.index! - 40), m.index! + m[0].length));
    expect(calls.length).toBeGreaterThan(0);
    for (const c of calls) expect(c).toMatch(/onClick=\{\(\) => setAddId\(|onClose=\{\(\) => setAddId\(null\)/);
    // no effect touches it, and the params are read once from the address bar
    for (const eff of src.split("useEffect(").slice(1)) expect(eff.slice(0, eff.indexOf("\n  }, ["))).not.toContain("setAddId");
    expect(src).toContain("setAlertParams(parseAlertParams(window.location.search))");
    expect(src).not.toMatch(/act === "add"|\.add\) setAddId|simulate\(|signTransaction/);
  });
  it("the position is marked in the table (attribute + aria-current), not by colour alone", () => {
    const row = (id: string): Row => ({ id, venue: "jupiter", market: "SOL", side: "long", sizeUsd: 1000, collateralUsd: 100, entryPrice: 60, markPrice: 59, pnlUsd: -1, liquidationPrice: 56, distance: 0.05, state: "risk", burnPerHourUsd: 0, burnMethod: "none", notes: [], account: "SOL", ahead: null });
    const html = renderToStaticMarkup(h(PositionsTable, { rows: [row(`${W}|${POS}`), row(`${W}|jup:other`)], highlightId: `${W}|${POS}` }));
    expect(html.match(/data-focus="true"/g)).toHaveLength(1);
    expect(html).toMatch(new RegExp(`data-position="${W}\\|${POS}" data-focus="true" aria-current="true"`));
  });
  it("analytics never sees the wallet or the position from such a link", () => {
    const u = alertLink("https://example.org", W, POS)!;
    expect(redactAnalyticsUrl(u)).toBe("https://example.org/w/[address]");
  });
});
