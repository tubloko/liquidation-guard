// Ask Krok round 2 (lib/ask/router.ts, positions.ts, tools.ts, the web path of engine.ts): the router, every venue's
// positions as the model sees them (labels and numbers, no address), the lending scenarios on real reserve bytes,
// liquidation cost, the action button, the market levels from the bundled snapshots, and web numbers labelled with
// their page. Scripted model, in-memory store, fake readers (test/askFakes.ts); no network, no real API call.
import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG, MODELS } from "../lib/ask/config";
import { routeQuestion } from "../lib/ask/router";
import { readPositions } from "../lib/ask/positions";
import { runTool, WEB_TOOLS, FETCH_DOMAINS, type ToolCtx } from "../lib/ask/tools";
import { adviceSentences, candidatesOf, guardNumbers } from "../lib/ask/guard";
import { costMicros, worstMicros } from "../lib/ask/pricing";
import { runAsk, webFromStdout, type AskInput } from "../lib/ask/engine";
import { anonIdentity } from "../lib/ask/identity";
import { countingStore, memoryStore } from "../lib/ask/store";
import { parseAlertParams } from "../lib/alerts/deeplink";
import type { AskEvent } from "../lib/ask/shared";
import type { BetaMessage } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { chain, fakeMarkets, fakePositions, JUP_POSITION, msg, NOW, OBLIGATION, OTHER, OWNER, scripted, SOL_PRICE } from "./askFakes";

const ctx = (o: { owner?: string; wallet?: string | null; focus?: string | null } = {}): ToolCtx => ({
  wallet: o.wallet === undefined ? OWNER : o.wallet,
  focus: o.focus ?? null,
  rpc: { ...chain(o.owner), gpa: async () => [], tokenAccounts: async () => [] },
  positions: fakePositions(),
  markets: fakeMarkets(),
  now: () => NOW,
});

async function ask(input: AskInput, turns: BetaMessage[]) {
  const store = countingStore(memoryStore(() => NOW));
  const model = scripted(turns);
  const events: AskEvent[] = [];
  const run = await runAsk(input, anonIdentity("203.0.113.9", "s", NOW), { store, stream: model.stream, rpc: chain(), config: DEFAULT_CONFIG, now: () => NOW, positions: fakePositions(), markets: fakeMarkets() }, (e) => events.push(e));
  return { run, events, store, calls: model.calls };
}

describe("router", () => {
  it("simple → Haiku; wallet scenarios, several questions, long ones → Sonnet; things that change, without a wallet → Sonnet + web", () => {
    expect(routeQuestion("What is a liquidation?", { wallet: false })).toEqual({ model: "haiku", web: false, why: "simple" });
    expect(routeQuestion("How far is my loan from liquidation?", { wallet: true })).toEqual({ model: "haiku", web: false, why: "simple" });
    expect(routeQuestion("What does repaying $200 change?", { wallet: true })).toMatchObject({ model: "sonnet", why: "complex" });
    expect(routeQuestion("If SOL drops 20%, which of my positions goes first?", { wallet: true })).toMatchObject({ model: "sonnet", why: "complex" });
    expect(routeQuestion("What is Kamino's USDC borrow rate today?", { wallet: false })).toEqual({ model: "sonnet", web: true, why: "web" });
    expect(routeQuestion("Any news about Hyperliquid this week?", { wallet: false })).toMatchObject({ web: true });
    // wallet data and the open web never meet
    expect(routeQuestion("What is the SOL price now, and how far is my loan?", { wallet: true }).web).toBe(false);
    expect(routeQuestion("What is an LST? How does it differ from SOL?", { wallet: false })).toMatchObject({ model: "sonnet", why: "complex" });
  });
  it("the worst case with web tools is reserved, and web searches are priced", () => {
    expect(worstMicros("sonnet", 4, 2000, true)).toBe(4 * (30_000 * 2.5 + 2000 * 10) + 20_000);
    expect(costMicros(MODELS.sonnet, { input_tokens: 0, output_tokens: 0, server_tool_use: { web_search_requests: 2 } })).toBe(20_000);
  });
});

describe("get_positions: every venue, labels and numbers, no address, fail closed", () => {
  it("lists perps as P1… and borrow positions as L1…, with the calculator's numbers and liquidation cost", async () => {
    const r = await readPositions(OWNER, fakePositions(), NOW);
    expect(r.refs.map((x) => [x.label, x.id])).toEqual([["P1", `jup:${JUP_POSITION}`], ["L1", `kamino:${OBLIGATION}`]]);
    const v = r.view as { perps: Record<string, unknown>[]; borrow: Record<string, unknown>[]; not_read: string[] };
    expect(v.perps[0]).toMatchObject({ label: "P1", venue: "Jupiter Perps", market: "SOL", side: "long", size_usd: 1000, leverage: 5, liquidation_price: 121.5, mark_price: SOL_PRICE });
    expect(v.perps[0].distance_pct).toBeCloseTo(((SOL_PRICE - 121.5) / SOL_PRICE) * 100, 1);
    expect(v.borrow[0]).toMatchObject({ label: "L1", venue: "Kamino", pair: "JITOSOL / USDC", liquidates_if_sol: "falls", if_liquidated: { penalty_usd: 2.5, penalty_rate_pct: 5 } });
    expect(v.not_read).toEqual([]);
    const text = JSON.stringify(r.view);
    for (const secret of [OWNER, OBLIGATION, JUP_POSITION]) expect(text).not.toContain(secret);
  });
  it("a venue that cannot be read is named, never shown as empty; the asked-about position comes first", async () => {
    const r = await readPositions(OWNER, fakePositions({ fail: ["jupiter", "lending"] }), NOW);
    expect((r.view as { not_read: string[] }).not_read).toEqual(["Jupiter Perps: timed out", "Lending (Kamino, marginfi, Jupiter Lend): HTTP 429"]);
    const pend = fakePositions();
    pend.lending = async () => ({ positions: [], depositOnly: 0, failed: {}, pending: { marginfi: true } });
    expect((await readPositions(OWNER, pend, NOW)).view).toMatchObject({ not_read: ["marginfi: not listed yet (the chain read was rate-limited)"] });
    const f = await readPositions(OWNER, fakePositions(), NOW, `kamino:${OBLIGATION}`);
    expect(f.view).toMatchObject({ asked_about: "L1" });
  });
});

describe("lending_scenario, liquidation_cost, propose_action", () => {
  it("repay, deposit and target buffer with the action sheet's math; computed values are the calculator's", async () => {
    const rep = await runTool("lending_scenario", { position: "L1", action: "repay", amount_usd: 200 }, ctx());
    expect(rep.ok).toBe(true);
    if (!rep.ok) return;
    const sc = rep.result.scenario as { token: string; usd: number; after: { liquidates_at_sol_usd: number; debt_usd: number }; liq_price_change_usd: number };
    const now = rep.result.calc as { liquidates_at_sol_usd: number; debt_usd: number };
    expect(sc).toMatchObject({ action: "repay", token: "USDC", usd: 200 });
    expect(sc.after.liquidates_at_sol_usd).toBeLessThan(now.liquidates_at_sol_usd);
    expect(sc.after.debt_usd).toBeCloseTo(now.debt_usd - 200, 0);
    // the debt after repaying is computed, not fetched, although its key is debt_usd
    const c = candidatesOf("s1", rep.result);
    expect(c.find((x) => Math.abs(x.value - sc.after.debt_usd) < 1e-9)!.kind).toBe("calc");
    expect(c.find((x) => x.value === (rep.result.fetched as { debt: { usd: number }[] }).debt[0].usd)!.kind).toBe("fetched");
    const dep = await runTool("lending_scenario", { position: "L1", action: "deposit", amount_usd: 500 }, ctx());
    expect(dep.ok && (dep.result.scenario as { token: string }).token).toBe("JITOSOL");
    const tgt = await runTool("lending_scenario", { position: "L1", action: "target_buffer", target_buffer_pct: 60 }, ctx());
    expect(tgt.ok && (tgt.result.scenario as { repay: { usd: number } }).repay.usd).toBeGreaterThan(0);
    expect((await runTool("lending_scenario", { position: "P1", action: "repay", amount_usd: 1 }, ctx())).ok).toBe(false);
    expect(await runTool("lending_scenario", { position: "L1", action: "repay", amount_usd: 1 }, ctx({ owner: OTHER }))).toEqual({ ok: false, error: "this position does not belong to the shared wallet" });
    expect(await runTool("lending_scenario", { position: "L1", action: "repay", amount_usd: 1 }, ctx({ wallet: null }))).toEqual({ ok: false, error: "no wallet is shared for this question" });
  });
  it("liquidation cost of a position; an action button only where the site has a sheet, without any address for the model", async () => {
    const lc = await runTool("liquidation_cost", { position: "L1" }, ctx());
    expect(lc.ok && lc.result.if_liquidated).toMatchObject({ penalty_usd: 2.5, partial: true });
    const act = await runTool("propose_action", { position: "L1", action: "repay" }, ctx());
    expect(act.ok && act.action).toEqual({ label: "L1", id: `kamino:${OBLIGATION}`, act: "repay", venue: "Kamino" });
    expect(act.ok && JSON.stringify(act.result)).not.toContain(OBLIGATION);
    expect(await runTool("propose_action", { position: "P1", action: "repay" }, ctx())).toEqual({ ok: false, error: "Jupiter Perps supports: add" });
    expect((await runTool("propose_action", { position: "P1", action: "add" }, ctx())).ok).toBe(true);
    // the button's link off the wallet page: the alert link the cockpit already handles
    expect(parseAlertParams(`?pos=kamino:${OBLIGATION}&act=repay`)).toEqual({ pos: `kamino:${OBLIGATION}`, add: true });
  });
  it("market levels from our snapshots: walls by size, the nearest ones around SOL's chain price, lending levels", async () => {
    const r = await runTool("market_levels", { market: "SOL" }, ctx({ wallet: null }));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const m = r.result as { fetched: { sol_price_usd: number }; perps_map: { largest_long_walls: unknown[]; nearest_long_walls_below: { to_price: number }[] }; lending_levels: unknown };
    expect(m.fetched.sol_price_usd).toBe(SOL_PRICE);
    expect(m.perps_map.largest_long_walls.length).toBeGreaterThan(0);
    for (const w of m.perps_map.nearest_long_walls_below) expect(w.to_price).toBeLessThanOrEqual(SOL_PRICE);
    expect(m.lending_levels).toBeTruthy();
    expect(JSON.stringify(r.result)).not.toMatch(/"mark"/); // the snapshot's Jupiter-API reference price is not passed on
  });
});

describe("the request path with tools and the web", () => {
  it("a wallet question: positions, an action button (event + done), the rows to highlight; never web tools", async () => {
    const { run, events, calls } = await ask(
      { question: "What is SOL doing right now? And open the repay sheet for my Kamino loan.", wallet: OWNER, kamino: null, page: "w" },
      [
        msg([{ type: "tool_use", id: "t1", name: "get_positions", input: {} }], "tool_use"),
        msg([{ type: "tool_use", id: "t2", name: "propose_action", input: { position: "L1", action: "repay" } }], "tool_use"),
        msg([{ type: "text", text: "I can't check live prices with your wallet shared. The button below opens the Kamino sheet for L1." }], "end_turn"),
      ],
    );
    expect(run.outcome).toBe("answered");
    expect(calls[0].tools!.some((t) => "type" in t && String(t.type).startsWith("web_"))).toBe(false);
    expect(events.find((e) => e.t === "action")).toEqual({ t: "action", action: { label: "L1", id: `kamino:${OBLIGATION}`, act: "repay", venue: "Kamino" } });
    const done = events.at(-1) as Extract<AskEvent, { t: "done" }>;
    expect(done.actions).toHaveLength(1);
    expect(done.positions).toEqual([`kamino:${OBLIGATION}`]);
    expect(JSON.stringify(calls)).not.toContain(OBLIGATION);
  });

  it("a market question without a wallet: Sonnet with web search and fetch (fetch limited to protocol and docs sites); web numbers carry their page", async () => {
    const url = "https://docs.kamino.finance/rates";
    const turns = [
      msg([{ type: "server_tool_use", id: "srv1", name: "web_fetch", input: { url } }, { type: "web_fetch_tool_result", tool_use_id: "srv1", content: { type: "web_fetch_result", url, content: { type: "document", title: "Kamino rates", source: { type: "text", media_type: "text/plain", data: "USDC borrow APY is 7.84% and supply APY is 5.12%." } } } }], "pause_turn", { input_tokens: 2000, output_tokens: 100, server_tool_use: { web_search_requests: 0 } }, MODELS.sonnet),
      msg([
        { type: "text", text: "Kamino's USDC borrow rate is 7.84% today, per Kamino's docs. " },
        { type: "text", text: "Supply earns 5.12%.", citations: [{ type: "web_search_result_location", url: "https://kamino.finance/news", title: "Kamino", cited_text: "Supply earns 5.12% on USDC", encrypted_index: "x" }] },
      ], "end_turn", { input_tokens: 3000, output_tokens: 80, server_tool_use: { web_search_requests: 1 } }, MODELS.sonnet),
    ];
    const { run, events, calls } = await ask({ question: "What is Kamino's USDC borrow rate today?", wallet: null, kamino: null, page: "map" }, turns);
    expect(run.outcome).toBe("answered");
    expect(run.model).toBe(MODELS.sonnet);
    expect(calls[0].tools).toEqual(expect.arrayContaining(WEB_TOOLS));
    const fetchTool = calls[0].tools!.find((t) => (t as { name?: string }).name === "web_fetch") as { allowed_domains: string[]; max_uses: number };
    expect(fetchTool.allowed_domains).toEqual(FETCH_DOMAINS);
    expect(fetchTool.max_uses).toBe(2);
    expect(calls).toHaveLength(2); // the paused turn was sent back once
    expect(calls[1].messages.at(-1)!.role).toBe("assistant");
    const done = events.at(-1) as Extract<AskEvent, { t: "done" }>;
    // one text block per citation segment, same paragraph (no blank line inserted inside one turn)
    expect(done.text).toBe("Kamino's USDC borrow rate is 7.84% today, per Kamino's docs. Supply earns 5.12%.");
    const web = done.marks.filter((m) => m.kind === "web");
    expect(web.map((m) => m.url)).toEqual([url, url]);
    expect(run.guard!.ok).toBe(true);
    expect(done.sources.filter((x) => x.kind === "web").map((x) => x.url)).toEqual([url, "https://kamino.finance/news"]);
    expect(run.searches).toBe(1);
    expect(run.entry).toMatchObject({ route: "web", web: true, searches: 1 });
    expect(run.costMicros).toBeGreaterThanOrEqual(10_000);
  });

  it("numbers the model printed from search results (dynamic filtering) count for the URL printed before them", () => {
    const out: Parameters<typeof webFromStdout>[1] = [];
    const ids: string[] = [];
    webFromStdout('[{"title": "USDC on Kamino", "url": "https://defillama.com/yields/pool/x", "content": "supply APY 30d avg 4.92%"}, {"title": "Other", "url": "https://example.org/a", "content": "rate 6.1%"}]', out, (u) => (ids.push(u), `w${ids.length}`));
    expect(out.map((c) => [c.value, c.url])).toEqual([[4.92, "https://defillama.com/yields/pool/x"], [6.1, "https://example.org/a"]]);
    expect(guardNumbers("DefiLlama shows a 30-day average of 4.92%.", out, "").marks[0]).toMatchObject({ status: "tool", kind: "web", url: "https://defillama.com/yields/pool/x" });
  });
  it("advice check: an imperative with an object is advice; describing a sheet is not", () => {
    expect(adviceSentences("Repay $200 now.")).toHaveLength(1);
    expect(adviceSentences("Repay and add collateral are both there.")).toHaveLength(0);
  });
  it("numbers in a tool's own rule text count as the calculator's", () => {
    const c = candidatesOf("s1", { if_liquidated: { rule: "Kamino repays up to 10% of the debt per liquidation." } });
    expect(guardNumbers("Kamino repays up to 10% of the debt at a time.", c, "").ok).toBe(true);
  });
  it("web numbers match only their own page's numbers", () => {
    const g = guardNumbers("The rate is 7.84%, the cap is 9.1%.", [{ value: 7.84, kind: "web", source: "w1", url: "https://a.example" }], "");
    expect(g.marks.map((m) => m.status)).toEqual(["tool", "unmatched"]);
  });
});
