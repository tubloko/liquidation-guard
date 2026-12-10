"use client";
// SYNTHETIC DATA ONLY. The board fed with made-up positions through the same BoardData the cockpit provides, so the
// presets, the card states and the re-deal can be seen (and measured) without reading a wallet. Market cards use the
// real map / lending snapshots and the real live marks, so the 5 s tick path is the production one.
// Served only with DESIGN_PREVIEW=1 (app/design/board/page.tsx).
import { useCallback, useMemo, useRef, useState } from "react";
import Board from "./Board";
import PresetSwitch from "./PresetSwitch";
import TrustBar from "./TrustBar";
import { BoardProvider, type BoardData } from "./context";
import { useBoardLayout } from "./useBoardLayout";
import { LIVE_MARKS_MS, useLiveMarks } from "@/lib/hooks/useLiveMarks";
import type { MarketSymbol } from "@kroklabs/core/jupiter/constants";
import { usePolling } from "@/lib/hooks/usePolling";
import { fetchMarketMap } from "@/lib/data/fetchMap";
import { usableMaps } from "@/lib/data/freshness";
import { aheadInQueue } from "@kroklabs/core/map/queries";
import { byRisk, totals, type CockpitRow } from "@/lib/multi/merge";
import { riskState } from "@kroklabs/core/risk-core/types";
import type { WhatIfPosition } from "@kroklabs/core/risk-core/whatIf";
import type { WalletSummary, WalletTag } from "@/lib/watchlist/types";
import type { RedealTechnique } from "@/lib/ui/redeal";
import { riskLevel } from "@/components/ui/risk";
import AlertRunner, { type AlertRow } from "@/components/alerts/AlertRunner";
import { closestLending, lendingRisk, lendingWatched, type LendingRow } from "@/lib/lending/rows";
import type { LendingLeg, LendingPosition } from "@kroklabs/core/lending/wallet";
import { jupiterLiqCost, kaminoLiqCost, phoenixLiqCost, restoreLiqCost } from "@kroklabs/core/risk-core/liqCost";

const ALPHA = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
/** Not a real address: a fixed pattern of base58 characters. */
const fakeAddress = (i: number) => Array.from({ length: 44 }, (_, k) => ALPHA[(i * 7 + k * 13 + ((i + 3) * (k + 5)) % 11) % ALPHA.length]).join("");
const WALLETS: WalletTag[] = [
  { address: fakeAddress(1), label: "Main", color: "#8fb0ff", access: "watch" },
  { address: fakeAddress(2), label: "Hedge", color: "#10ad9e", access: "watch" },
  { address: fakeAddress(3), color: "#e46fc4", access: "watch" },
];
const MARKETS = ["SOL", "SOL", "BTC", "SOL", "ETH"] as const;
const STORY_MARKETS: MarketSymbol[] = ["SOL", "BTC", "ETH"];
const FALLBACK: Record<string, number> = { SOL: 60, BTC: 60_000, ETH: 2_000 };
// Distances the synthetic book starts at (fractions of the mark): one in danger, a few on watch, the rest safe.
const DIST = [0.034, 0.058, 0.082, 0.117, 0.142, 0.166, 0.19, 0.214, 0.238, 0.262, 0.286, 0.31, 0.334, 0.358, 0.382, 0.41, 0.44, 0.47, 0.5, 0.53];

interface Spec { i: number; market: string; venue: "jupiter" | "phoenix"; side: "long" | "short"; size: number; collateral: number; entry: number; liq: number; owner: WalletTag }

function specs(n: number, base: Record<string, number>): Spec[] {
  return Array.from({ length: n }, (_, i) => {
    const market = MARKETS[i % MARKETS.length], m = base[market];
    const side = i % 4 === 3 ? "short" : "long";
    const d = DIST[i % DIST.length] + Math.floor(i / DIST.length) * 0.011;
    const liq = side === "long" ? m * (1 - d) : m * (1 + d);
    const entry = side === "long" ? m * (1 + 0.012 * ((i % 5) - 2)) : m * (1 - 0.012 * ((i % 5) - 2));
    const size = [48_000, 12_500, 220_000, 7_400, 96_000, 31_000, 1_450_000][i % 7];
    return { i, market, venue: i % 3 === 2 ? "phoenix" : "jupiter", side, size, collateral: size * (d + 0.02), entry, liq, owner: WALLETS[i % WALLETS.length] };
  });
}

const leg = (symbol: string, amount: number, price: number, sol: boolean): LendingLeg => ({ mint: symbol, symbol, amount, usd: amount * price, sol });
/** Synthetic borrow positions around the live SOL mark: a Kamino SOL-collateral loan, a marginfi one, a hedged Jupiter Lend loop. */
function storyLending(sol: number): LendingRow[] {
  const mk = (i: number, p: Omit<LendingPosition, "id" | "account" | "notes" | "priceAgeS" | "exposure" | "solPrice" | "state" | "buffer">, distance: number | null, buffer: number): LendingRow => {
    const owner = WALLETS[i % WALLETS.length];
    return {
      ...p, id: `story-lend:${i}`, account: fakeAddress(20 + i), notes: ["Synthetic position (design preview)."], priceAgeS: 12, exposure: null, solPrice: sol, buffer,
      state: riskState(distance ?? buffer), rowId: `${owner.address}|story-lend:${i}`, owner: owner.address, wallet: owner,
    };
  };
  return [
    mk(0, { protocol: "kamino", market: "Main market", collateral: [leg("JitoSOL", 820, sol * 1.27, true)], debt: [leg("USDC", 52_400, 1, false)], collateralUsd: 820 * sol * 1.27, debtUsd: 52_400, health: 1.081, ltv: 0.73, liqLtv: 0.79, trigger: "sol-down", liqPrice: sol * 0.925, distance: 0.075,
      liqCost: kaminoLiqCost({ collateral: [{ usd: 820 * sol * 1.27, sol: true }], debt: [{ usd: 52_400, sol: false }], liqLtv: 0.79, debtUsd: 52_400, bfDebtUsd: 52_400, k: 0.925 }, { closeFactor: 0.1, insolvencyLtv: 0.95, minFullUsd: 2, maxAtOnceUsd: 2_500_000, collBonusBps: [100], debtBonusBps: [100], emodeMaxBonusBps: null }) }, 0.075, 0.075),
    mk(1, { protocol: "marginfi", market: "Main group", collateral: [leg("SOL", 310, sol, true)], debt: [leg("USDC", 9_800, 1, false), leg("USDT", 2_100, 1, false)], collateralUsd: 310 * sol, debtUsd: 11_900, health: 1.6, ltv: null, liqLtv: null, trigger: "sol-down", liqPrice: sol * 0.62, distance: 0.38,
      liqCost: restoreLiqCost("marginfi", { debtUsd: 11_900, wA: 0.8, wL: 1, rate: 0.06, upTo: true }) }, 0.38, 0.375),
    mk(2, { protocol: "jlend", market: "Vault 4", collateral: [leg("JupSOL", 1_900, sol * 1.22, true)], debt: [leg("SOL", 2_080, sol, true)], collateralUsd: 1_900 * sol * 1.22, debtUsd: 2_080 * sol, health: 1.042, ltv: 0.897, liqLtv: 0.935, trigger: "hedged", liqPrice: null, distance: null,
      liqCost: restoreLiqCost("jlend", { debtUsd: 2_080 * sol, wA: 0.935, wL: 1, rate: 0.01 }) }, null, 0.04),
  ];
}

export default function BoardStory({ rows: n, technique }: { rows: number; technique?: RedealTechnique }) {
  const { preset, visible, more, reveal, hydrated, ref, change, focusCard, said } = useBoardLayout(technique);
  const live = useLiveMarks(STORY_MARKETS, LIVE_MARKS_MS);
  const maps = usePolling("story-maps", async (signal) => {
    const res = await Promise.allSettled(["SOL", "BTC", "ETH"].map((m) => fetchMarketMap(m, signal)));
    return Object.fromEntries(res.flatMap((r, i) => (r.status === "fulfilled" ? [[["SOL", "BTC", "ETH"][i], r.value] as const] : [])));
  }, 300_000);
  const liveMaps = useMemo(() => usableMaps(maps.data ?? {}, Date.now()), [maps.data]);
  // The synthetic book is built once, around the first marks seen; afterwards only the live mark moves.
  const base = useRef<Record<string, number> | null>(null);
  if (!base.current && live.updatedAt > 0) base.current = { ...FALLBACK, ...live.data };
  const book = useMemo(() => (base.current ? specs(n, base.current) : []), [n, base.current]); // eslint-disable-line react-hooks/exhaustive-deps
  const [only, setOnly] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [alertsFor, setAlertsFor] = useState<string | null>(null);

  const data = useMemo(() => {
    const all: CockpitRow[] = [], whatIf: WhatIfPosition[] = [], tags: Record<string, WalletTag> = {};
    for (const s of book) {
      const mark = live.data[s.market as "SOL"] ?? base.current![s.market];
      const distance = s.side === "long" ? (mark - s.liq) / mark : (s.liq - mark) / mark;
      const pnl = s.size * ((mark - s.entry) / s.entry) * (s.side === "long" ? 1 : -1);
      const id = `${s.owner.address}|story:${s.i}`;
      const map = liveMaps[s.market];
      all.push({
        id, venueId: `story:${s.i}`, owner: s.owner.address, wallet: s.owner, venue: s.venue, market: s.market, side: s.side, sizeUsd: s.size,
        collateralUsd: s.venue === "jupiter" ? s.collateral : null, entryPrice: s.entry, markPrice: mark, pnlUsd: pnl, liquidationPrice: s.liq, distance,
        state: riskState(distance), burnPerHourUsd: s.size * 0.0000115, burnMethod: s.venue === "jupiter" ? "measured" : "last-hour", notes: ["Synthetic position (design preview)."],
        account: s.venue === "jupiter" ? (s.side === "long" ? s.market : "USDC") : "cross",
        ahead: s.venue === "jupiter" && map ? aheadInQueue(map, s.side, mark, s.liq) : null, aheadAt: s.venue === "jupiter" && map ? map.generatedAt : undefined,
        liqCost: s.venue === "jupiter" ? jupiterLiqCost({ sizeUsd: s.size, maxLossUsd: s.size * 0.0026, closeFeeUsd: s.size * 0.0006, borrowFeeUsd: 0 }) : phoenixLiqCost(),
      });
      const maxLoss = s.collateral + s.size * ((s.liq - s.entry) / s.entry) * (s.side === "long" ? 1 : -1);
      whatIf.push({ id, venue: s.venue, underlying: s.market, label: `${s.venue === "jupiter" ? "Jupiter" : "Phoenix"} ${s.market} ${s.side === "long" ? "Long" : "Short"}`, side: s.side, sizeUsd: s.size, entry: s.entry, mark, liq: s.liq, model: { kind: "jupiter", collateralUsd: s.collateral, maxLossUsd: maxLoss, feesUsd: s.size * 0.0006 } });
      tags[id] = s.owner;
    }
    all.sort(byRisk);
    return { all, whatIf, tags };
  }, [book, live.data, liveMaps]);

  const rows = useMemo(() => (only ? data.all.filter((r) => r.owner === only) : data.all), [data.all, only]);
  const t = useMemo(() => totals(rows), [rows]);
  const summaries = useMemo(() => {
    const out: Record<string, WalletSummary> = {};
    for (const w of WALLETS) {
      const rs = data.all.filter((r) => r.owner === w.address), ts = totals(rs);
      out[w.address] = { load: "ready", positions: ts.positions, sizeUsd: ts.size, closest: ts.closest?.distance ?? null, unknown: ts.unknown, burnPerHourUsd: ts.burn };
    }
    return out;
  }, [data.all]);
  const say = useCallback((m: string) => setNote(m), []);
  const lendAll = useMemo(() => (base.current ? storyLending(live.data.SOL ?? base.current.SOL) : []), [base.current, live.data.SOL]); // eslint-disable-line react-hooks/exhaustive-deps
  const lendRows = useMemo(() => (only ? lendAll.filter((r) => r.owner === only) : lendAll), [lendAll, only]);
  const alertRows = useMemo<AlertRow[]>(
    () => [
      ...data.all.map((r) => ({ id: r.id, owner: r.owner, walletName: r.wallet?.label, label: `${r.market} ${r.side}`, distance: r.distance, liquidated: r.state === "liquidated" })),
      ...lendAll.map((r) => ({ ...lendingWatched(r), owner: r.owner, walletName: r.wallet?.label })),
    ],
    [data.all, lendAll],
  );
  const lc = closestLending(lendRows);
  const lendingFirst = lc && (!t.closest || lendingRisk(lc)!.value < (t.closest.distance ?? Infinity)) ? lc : null;

  const board: BoardData = {
    only,
    addresses: WALLETS.map((w) => w.address),
    tags: Object.fromEntries(WALLETS.map((w) => [w.address, w])),
    summaries,
    rows,
    totals: t,
    closestLevel: lendingFirst ? riskLevel(lendingFirst.state, lendingRisk(lendingFirst)!.value) : t.closest ? riskLevel(t.closest.state, t.closest.distance) : undefined,
    closestLending: lendingFirst,
    lending: {
      rows: lendRows,
      state: { card: { state: base.current ? "ready" : "loading" }, failed: {}, problem: null, total: only ? 1 : WALLETS.length, pending: 0, pendingNote: null },
      loading: !base.current,
      depositOnly: 1,
      calls: { gma: 1, gpa: 0, tok: 0, wallets: WALLETS.length, at: base.current ? 1 : undefined },
      retryAll: () => {},
    },
    loadingFirst: !base.current,
    venues: { jupiter: { state: base.current ? "ready" : "loading" }, phoenix: { state: base.current ? "ready" : "loading" }, gmtrade: { state: base.current ? "ready" : "loading" }, hyperliquid: { state: base.current ? "ready" : "loading" } },
    whatIf: only ? data.whatIf.filter((p) => p.id.startsWith(only)) : data.whatIf,
    whatIfTags: data.tags,
    maps: liveMaps,
    mapsError: maps.error,
    marks: live.data,
    marksError: live.error,
    incomplete: null,
    connected: false,
    alertsFor,
    openAlerts: (a) => {
      setAlertsFor(a);
      if (a) requestAnimationFrame(() => focusCard("wallets"));
    },
    waitlistEnabled: false,
    select: (a) => setOnly(a === "all" ? null : a),
    addCollateral: () => say("Design preview: the add-collateral sheet needs a real position."),
    canAdd: (r) => r.id.includes("|story:") && data.all.find((x) => x.id === r.id)?.venue === "jupiter",
    onRowAlert: (id) => {
      setAlertsFor(id.slice(0, id.indexOf("|")));
      requestAnimationFrame(() => focusCard("wallets"));
    },
    retry: () => {},
    retryAll: () => {},
    focusCard,
  };

  return (
    <div className="flex flex-col gap-4">
      <section className="pagehead">
        <div className="min-w-0">
          <p className="eyebrow">Design preview · synthetic positions</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight sm:text-3xl">
            Board story <span className="num ml-1 text-[15px] font-normal text-muted">{rows.length} rows</span>
          </h1>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <PresetSwitch preset={preset} onChange={change} />
        </div>
      </section>
      <TrustBar mapGeneratedAt={liveMaps.SOL?.generatedAt} />
      <AlertRunner rows={alertRows} wallets={WALLETS.map((w) => w.address)} />
      <BoardProvider value={board}>
        <Board ref={ref} layout={visible} more={more} onReveal={reveal} hydrated={hydrated} />
      </BoardProvider>
      <p className="sr-only" aria-live="polite">
        {said} {note}
      </p>
      <p className="max-w-3xl text-[13px] text-muted">
        Synthetic wallets and positions; nothing here is read from a wallet. Market cards (map, 5% / 10%, lending levels) use the real snapshots and the
        live Jupiter marks. {note}
      </p>
    </div>
  );
}
