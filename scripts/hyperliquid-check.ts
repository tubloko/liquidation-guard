// Hyperliquid self-check (docs/hyperliquid.md "Checks"). Public data only; addresses are given on the command line and
// never printed in full (W1, W2, …), so the output can go into the docs.
//   1. Liquidation price: Hyperliquid's `liquidationPx` against the docs' formula
//      liq = price − side x margin_available / |size| / (1 − l x side), l = 1 / (2 x tier max leverage at the liq. price),
//      recomputed here from the same answers: cross, standard account: cross account value − cross maintenance margin
//      of that dex; cross, unified account: spot balance of the collateral token − isolated margin − cross maintenance
//      margin of every dex on that token (docs computeUnifiedAccountRatio); isolated: margin − maintenance margin.
//      Portfolio-margin accounts are listed but not recomputed (their liquidation follows the portfolio margin ratio).
//   2. Mark: positionValue / |size| (what the cockpit uses) against metaAndAssetCtxs markPx read right after.
//   3. With --moves: the largest adverse 30-min move on Hyperliquid's own 15-min candles (the alert line's basis).
// Usage: npx tsx scripts/hyperliquid-check.ts 0xabc… 0xdef… [--moves]
import { httpHlIo, parseClearinghouse, parseMeta, parsePerpDexs, type HlDexState, type HlMeta } from "../lib/hyperliquid/api";
import { maintenanceMargin } from "../lib/hyperliquid/rows";

const io = httpHlIo({ budget: 600 });
const args = process.argv.slice(2);
const wallets = args.filter((a) => /^0x[0-9a-fA-F]{40}$/.test(a)).map((a) => a.toLowerCase());

async function meta(dex: string): Promise<HlMeta & { collateralToken: number }> {
  const raw = (await io.info(dex ? { type: "metaAndAssetCtxs", dex } : { type: "metaAndAssetCtxs" })) as [{ collateralToken?: number }, unknown];
  return { ...parseMeta(raw, dex), collateralToken: raw[0].collateralToken ?? 0 };
}

function recompute(p: HlDexState["positions"][number], marginAvailable: number, tiers: { lowerBound: number; maxLeverage: number }[]): number | null {
  const size = Math.abs(p.szi), side = p.szi > 0 ? 1 : -1, price = p.positionValue / size;
  // l depends on the tier at the liquidation price: iterate (two passes settle it).
  let l = maintenanceMargin(p.positionValue, tiers).rate, liq = NaN;
  for (let i = 0; i < 3; i++) {
    liq = price - (side * marginAvailable) / size / (1 - l * side);
    if (!(liq > 0)) return null;
    l = maintenanceMargin(size * liq, tiers).rate;
  }
  return liq;
}

async function main() {
  const dexes = ["", ...parsePerpDexs(await io.info({ type: "perpDexs" }))];
  const metas = new Map<string, HlMeta & { collateralToken: number }>();
  const rows: string[] = [];
  let n = 0, within = 0;
  for (const [i, w] of wallets.entries()) {
    const label = `W${i + 1}`;
    const mode = String(await io.info({ type: "userAbstraction", user: w }));
    const states = (await Promise.all(dexes.map(async (dex) => parseClearinghouse(await io.info(dex ? { type: "clearinghouseState", user: w, dex } : { type: "clearinghouseState", user: w }), dex)))).filter((s) => s.positions.length);
    const spot = (await io.info({ type: "spotClearinghouseState", user: w })) as { balances: { token: number; total: string }[] };
    for (const s of states) if (!metas.has(s.dex)) metas.set(s.dex, await meta(s.dex));
    // Unified: per collateral token, cross maintenance margin of every dex and isolated margin.
    const crossMm = new Map<number, number>(), iso = new Map<number, number>();
    for (const s of states) {
      const t = metas.get(s.dex)!.collateralToken;
      crossMm.set(t, (crossMm.get(t) ?? 0) + s.crossMaintenanceMarginUsed);
      for (const p of s.positions) if (p.marginMode === "isolated") iso.set(t, (iso.get(t) ?? 0) + p.marginUsed);
    }
    for (const s of states) {
      const m = metas.get(s.dex)!;
      const t = m.collateralToken;
      for (const p of s.positions) {
        const a = m.assets[p.coin];
        const tiers = a?.tiers ?? [{ lowerBound: 0, maxLeverage: p.maxLeverage }];
        let avail: number | null;
        if (p.marginMode === "isolated") avail = p.marginUsed - maintenanceMargin(p.positionValue, tiers).mm;
        else if (mode === "unifiedAccount") avail = Number(spot.balances.find((b) => b.token === t)?.total ?? 0) - (iso.get(t) ?? 0) - (crossMm.get(t) ?? 0);
        else if (mode === "portfolioMargin") avail = null;
        else avail = s.crossAccountValue - s.crossMaintenanceMarginUsed;
        const ours = avail === null ? null : recompute(p, avail, tiers);
        const mark = p.positionValue / Math.abs(p.szi);
        const ctxMark = a?.markPx ?? null;
        const hl = p.liquidationPx;
        const diff = hl !== null && ours !== null ? ((ours - hl) / hl) * 100 : null;
        const dist = hl !== null ? ((p.szi > 0 ? mark - hl : hl - mark) / mark) * 100 : null;
        if (hl !== null && ours !== null) {
          n++;
          if (Math.abs(diff!) < 0.1) within++;
        }
        rows.push(
          [label, mode, p.coin, p.szi > 0 ? "long" : "short", p.marginMode, mark.toPrecision(6), ctxMark === null ? "—" : `${(((mark - ctxMark) / ctxMark) * 100).toFixed(3)}%`, hl === null ? "none" : hl.toPrecision(7), ours === null ? "—" : ours.toPrecision(7), diff === null ? "—" : `${diff.toFixed(3)}%`, dist === null ? "—" : `${dist.toFixed(2)}%`].join(" | "),
        );
      }
    }
  }
  console.log("| Wallet | Mode | Market | Side | Margin | Mark (ours) | vs ctx markPx | liquidationPx (Hyperliquid) | Recomputed | Δ | Distance |");
  console.log("|---|---|---|---|---|---|---|---|---|---|---|");
  for (const r of rows) console.log(`| ${r} |`);
  console.log(`\nRecomputed within 0.1%: ${within} / ${n}. Requests ${io.count.requests}, weight ${io.count.weight}.`);

  if (args.includes("--moves")) {
    const end = Date.now(), start = end - 5000 * 15 * 60_000;
    console.log("\nLargest adverse move within 30 min (15-min candles, ~52 days):");
    for (const coin of ["BTC", "ETH", "SOL", "HYPE"]) {
      const c = (await io.info({ type: "candleSnapshot", req: { coin, interval: "15m", startTime: start, endTime: end } })) as { o: string; h: string; l: string }[];
      const down: number[] = [], up: number[] = [];
      for (let i = 0; i + 1 < c.length; i++) {
        const o = Number(c[i].o);
        down.push((o - Math.min(Number(c[i].l), Number(c[i + 1].l))) / o);
        up.push((Math.max(Number(c[i].h), Number(c[i + 1].h)) - o) / o);
      }
      const q = (xs: number[], p: number) => [...xs].sort((a, b) => a - b)[Math.floor(p * (xs.length - 1))];
      const both = [...down, ...up];
      console.log(`  ${coin}: ${c.length} candles; 99th pct ${(q(both, 0.99) * 100).toFixed(2)}%, 99.9th ${(q(both, 0.999) * 100).toFixed(2)}%, max ${(Math.max(...both) * 100).toFixed(2)}%`);
    }
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
