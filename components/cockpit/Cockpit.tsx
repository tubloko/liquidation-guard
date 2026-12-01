"use client";
// Cockpit: one wallet's Jupiter Perps + Phoenix positions. Each venue loads and fails independently.
// Refresh: positions every 20 s, Jupiter marks every 10 s, maps every 5 min; paused while the tab is hidden.
import { useCallback, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useWallet } from "@solana/wallet-adapter-react";
import { usePolling } from "@/lib/hooks/usePolling";
import { readJupiterWallet, type JupiterWallet } from "@/lib/jupiter/positions";
import { fetchMarks } from "@/lib/jupiter/prices";
import type { CustodySymbol } from "@/lib/jupiter/constants";
import { fetchFundingHourly, fetchPhoenixAccount, lastHourFundingCost } from "@/lib/phoenix/client";
import { fetchMapIndex, fetchMarketMap } from "@/lib/data/fetchMap";
import { aheadInQueue } from "@/lib/data/queries";
import { measuredRates } from "@/lib/risk-core/carryWindow";
import type { CumSample } from "@/lib/risk-core/jupiterCarry";
import { unifyJupiter, unifyPhoenix } from "@/lib/risk-core/unify";
import type { UnifiedPosition } from "@/lib/risk-core/types";
import { fmtAge, fmtPct, fmtUsd, shortAddr } from "@/lib/format";
import PositionsTable, { type Row } from "./PositionsTable";
import VenueStatus from "./VenueStatus";
import WhatIfPanel from "../whatif/WhatIfPanel";
import AddCollateralSheet from "../collateral/AddCollateralSheet";
import InTabAlerts from "../alerts/InTabAlerts";
import TelegramSubscribe from "../alerts/TelegramSubscribe";
import { SUPPORTED_COLLATERAL } from "@/lib/tx/flow";
import { whatIfFromJupiter, whatIfFromPhoenix, type WhatIfPosition } from "@/lib/risk-core/whatIf";
import { useWatchlist } from "@/lib/hooks/useWatchlist";
import type { WalletAccess } from "@/lib/watchlist/types";
import { useCopy } from "@/components/ui/hooks";
import { riskLevel, RiskBadge } from "@/components/ui/risk";
import { Alert, ArrowRight, Check, Copy, External, Flame, Layers, Plus, Search } from "@/components/ui/icons";
import { AccessBadge, WalletDot } from "@/components/watchlist/WalletChip";
import WatchlistPanel from "@/components/watchlist/WatchlistPanel";
import ConnectButton from "@/components/wallet/ConnectButton";

const POSITIONS_MS = 20_000;
const MARKS_MS = 10_000;
const EMPTY = {};

export default function Cockpit({ address }: { address: string }) {
  const jup = usePolling<JupiterWallet>(`jup:${address}`, (signal) => readJupiterWallet(address, { signal }), POSITIONS_MS);
  const marks = usePolling(`marks`, (signal) => fetchMarks(signal), MARKS_MS);
  const phx = usePolling(`phx:${address}`, (signal) => fetchPhoenixAccount(address, { signal }), POSITIONS_MS);
  const funding = usePolling(`fund:${address}`, (signal) => fetchFundingHourly(address, signal), 300_000);
  const index = usePolling(`index`, (signal) => fetchMapIndex(signal), 300_000);

  const jupMarkets = useMemo(() => [...new Set(jup.data?.positions.map((p) => p.market) ?? [])].sort(), [jup.data]);
  const maps = usePolling(
    jupMarkets.length ? `maps:${jupMarkets.join(",")}` : null,
    async (signal) => Object.fromEntries(await Promise.all(jupMarkets.map(async (m) => [m, await fetchMarketMap(m, signal)] as const))),
    300_000,
  );

  // First custody sample this session (baseline for the measured carry when the snapshot is too old/new).
  const session = useRef<Partial<Record<CustodySymbol, CumSample>>>({});
  const rates = useMemo(() => {
    const cur = jup.data?.samples ?? {};
    for (const [k, v] of Object.entries(cur) as [CustodySymbol, CumSample][]) if (!session.current[k]) session.current[k] = v;
    const snap: Partial<Record<CustodySymbol, CumSample>> = {};
    for (const [k, v] of Object.entries(index.data?.custodySamples ?? {})) snap[k as CustodySymbol] = { cum: BigInt(v.cum), t: BigInt(v.t) };
    return measuredRates(cur, snap, session.current);
  }, [jup.data, index.data]);

  const rows: Row[] = useMemo(() => {
    const out: Row[] = [];
    for (const p of jup.data?.positions ?? []) {
      const u = unifyJupiter(p, marks.data?.[p.market] ?? null, rates, jup.data!.source);
      const map = maps.data?.[p.market];
      const ahead = map && u.markPrice !== null && u.liquidationPrice !== null ? aheadInQueue(map, p.side, u.markPrice, u.liquidationPrice) : null;
      out.push({ ...u, ahead });
    }
    for (const p of phx.data?.positions ?? []) {
      const f = funding.data ? lastHourFundingCost(funding.data, p.symbol, p.side, p.size) : null;
      out.push({ ...unifyPhoenix(p, f), ahead: null });
    }
    return out.sort((a, b) => (a.distance ?? Infinity) - (b.distance ?? Infinity));
  }, [jup.data, phx.data, marks.data, rates, maps.data, funding.data]);

  const whatIf = useMemo(() => {
    const out: WhatIfPosition[] = [];
    for (const p of jup.data?.positions ?? []) {
      const m = marks.data?.[p.market];
      if (m) out.push(whatIfFromJupiter(p, m));
    }
    for (const p of phx.data?.positions ?? []) {
      const w = whatIfFromPhoenix(p);
      if (w) out.push(w);
    }
    return out;
  }, [jup.data, phx.data, marks.data]);

  const totals = useMemo(() => summarize(rows), [rows]);
  const watched = useMemo(
    () => rows.map((r) => ({ id: r.id, label: `${r.venue === "jupiter" ? "Jupiter" : "Phoenix"} ${r.market} ${r.side}`, distance: r.distance, liquidated: r.state === "liquidated" })),
    [rows],
  );

  // Add collateral (Jupiter, chain data only).
  const [addId, setAddId] = useState<string | null>(null);
  const jupById = useMemo(() => new Map((jup.data?.positions ?? []).map((p) => [`jup:${p.pubkey}`, p])), [jup.data]);
  const canAdd = useCallback(
    (r: Row) => {
      const p = jupById.get(r.id);
      const cc = p && jup.data?.custodies[p.collateral];
      return !!(p?.core && cc && SUPPORTED_COLLATERAL[cc.mint] && marks.data?.[p.market]);
    },
    [jupById, jup.data, marks.data],
  );
  const addPos = addId ? jupById.get(addId) : undefined;
  const addSheet =
    addPos && jup.data?.custodies[addPos.market] && jup.data.custodies[addPos.collateral] && marks.data?.[addPos.market] ? (
      <AddCollateralSheet
        owner={address}
        position={addPos}
        custody={jup.data.custodies[addPos.market]!}
        collateralCustody={jup.data.custodies[addPos.collateral]!}
        mark={marks.data[addPos.market]!}
        collateralPrice={addPos.collateral === "SOL" ? marks.data.SOL ?? 0 : 1}
        onClose={() => setAddId(null)}
        onDone={() => jup.refresh()}
      />
    ) : null;
  const phxSubs = phx.data?.subaccounts ?? [];

  // Presentation only: who can act on this wallet, watchlist entry, copy feedback.
  const { connected, publicKey } = useWallet();
  const access: WalletAccess = connected && publicKey?.toBase58() === address ? "active" : "watch";
  const watchlist = useWatchlist();
  const saved = watchlist.wallets.find((w) => w.address === address);
  const [copied, copy] = useCopy();
  const loadingFirst = rows.length === 0 && (jup.loading || phx.loading);
  const closestLevel = totals.closest ? riskLevel(totals.closest.state, totals.closest.distance) : undefined;
  const toAlerts = useCallback(() => document.getElementById("alerts")?.scrollIntoView({ behavior: "smooth", block: "center" }), []);

  return (
    <div className="flex flex-col gap-5 sm:gap-6">
      <section className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <p className="eyebrow">Wallet cockpit</p>
          <h1 className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-2xl font-semibold tracking-tight sm:text-3xl">
            {saved && <WalletDot color={saved.color} size={12} />}
            <span className={saved?.label ? "" : "num"}>{saved?.label || shortAddr(address)}</span>
            <AccessBadge access={access} />
          </h1>
          <div className="mt-1.5 flex items-center gap-1 text-xs text-muted">
            <span className="num min-w-0 truncate">{address}</span>
            <button className="btn btn-ghost btn-sm btn-icon !min-h-7 !w-7 shrink-0" onClick={() => copy(address)} aria-label="Copy address" title="Copy address">
              {copied ? <Check size={13} className="text-safe" /> : <Copy size={13} />}
            </button>
            <a className="btn btn-ghost btn-sm btn-icon !min-h-7 !w-7 shrink-0" href={`https://solscan.io/account/${address}`} target="_blank" rel="noreferrer" aria-label="Open in Solscan" title="Open in Solscan">
              <External size={13} />
            </a>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {watchlist.loaded && !saved && (
            <button className="btn" onClick={() => watchlist.add([address])} title="Stored only in this browser">
              <Plus size={14} /> Add to watchlist
            </button>
          )}
          {access === "watch" &&
            (connected ? (
              <span className="max-w-xs text-xs leading-snug text-muted">
                The connected wallet does not own these positions. Switch the account in your wallet to act on them.
              </span>
            ) : (
              <ConnectButton navigate={false} label="Connect this wallet to act" shortLabel="Connect to act" />
            ))}
        </div>
      </section>

      {watchlist.wallets.length > 0 && (
        <WatchlistPanel
          wallets={watchlist.wallets}
          selected={address}
          hrefFor={(a) => `/w/${a}`}
          access={(a) => (connected && publicKey?.toBase58() === a ? "active" : "watch")}
          onAdd={watchlist.add}
          onRemove={watchlist.remove}
          onUpdate={watchlist.update}
          defaultOpen={false}
        />
      )}

      <section className="grid grid-cols-2 gap-2 sm:gap-3 lg:grid-cols-4" aria-label="Totals" aria-busy={loadingFirst}>
        <Stat label="Open positions" value={loadingFirst ? null : String(rows.length)} sub={loadingFirst ? undefined : "Jupiter Perps + Phoenix"} />
        <Stat label="Total size" value={loadingFirst ? null : fmtUsd(totals.size, { compact: true })} />
        <Stat
          label="Closest to liquidation"
          value={loadingFirst ? null : totals.closest ? fmtPct(totals.closest.distance) : "—"}
          sub={totals.closest ? `${totals.closest.market} ${totals.closest.side}` : undefined}
          state={totals.closest?.state}
          level={closestLevel}
          badge={closestLevel ? <RiskBadge level={closestLevel} /> : undefined}
        />
        <Stat
          label="Burn per hour"
          icon={<Flame size={13} />}
          value={loadingFirst ? null : totals.burn === null ? "—" : fmtUsd(totals.burn, { sign: true })}
          sub={totals.burn === null ? undefined : totals.burn >= 0 ? "fees + funding you pay" : "net funding you receive"}
        />
      </section>

      <section className="flex flex-col gap-2 sm:flex-row sm:flex-wrap" aria-label="Data sources">
        <VenueStatus
          name="Jupiter Perps"
          state={jup}
          count={jup.data?.positions.length}
          extra={jup.data?.source === "api" ? "RPC unavailable — using perps-api.jup.ag" : undefined}
        />
        <VenueStatus
          name="Phoenix"
          state={phx}
          count={phx.data?.positions.length}
          extra={phxSubs.length ? phxSubs.map((s) => `${s.subaccountIndex === 0 ? "cross" : `isolated #${s.subaccountIndex}`}: ${s.riskTier ?? s.marginError ?? "?"}`).join(" · ") : undefined}
        />
        {marks.error && !marks.data && (
          <p className="tile flex items-center gap-2 px-3 py-2 text-[13px] text-watch">
            <Alert size={14} /> Jupiter mark prices unavailable: distances are not shown.
          </p>
        )}
      </section>

      {whatIf.length > 0 && <WhatIfPanel positions={whatIf} maps={maps.data ?? EMPTY} marks={marks.data ?? EMPTY} />}

      {rows.length > 0 ? (
        <div className="flex flex-col gap-3">
          <div className="flex items-baseline justify-between gap-3">
            <h2 className="text-lg font-semibold tracking-tight">
              Positions <span className="num ml-1 text-sm font-normal text-muted">{rows.length}</span>
            </h2>
            <span className="hidden text-xs text-faint sm:inline">closest to liquidation first · refreshes every {POSITIONS_MS / 1000} s</span>
          </div>
          <PositionsTable rows={rows} onAddCollateral={setAddId} canAdd={canAdd} access={access} onAlert={toAlerts} />
        </div>
      ) : loadingFirst ? (
        <div className="flex flex-col gap-3" data-state="loading" role="status">
          <span className="sr-only">Loading positions…</span>
          <div className="skeleton h-[248px]" />
          <div className="skeleton h-[72px]" />
          <div className="skeleton h-[72px]" />
        </div>
      ) : (
        <section className="card flex flex-col items-center gap-3 px-6 py-12 text-center" data-state="empty">
          <span className="grid h-12 w-12 place-items-center rounded-xl bg-surface-2 text-muted ring-1 ring-line">
            <Search size={22} />
          </span>
          <h2 className="text-lg font-semibold tracking-tight">No open Jupiter Perps or Phoenix positions for this wallet.</h2>
          <p className="max-w-md text-sm text-muted">
            {jup.error || phx.error
              ? "At least one venue could not be read (see above), so this may be incomplete. It retries on its own."
              : "Both venues answered and this wallet has nothing open right now. This page keeps checking every 20 s."}
          </p>
          <div className="mt-1 flex flex-wrap justify-center gap-2">
            <Link href="/" className="btn">
              Try another wallet
            </Link>
            <Link href="/map/SOL" className="btn btn-ghost">
              <Layers size={14} /> See the market liquidation map <ArrowRight size={13} />
            </Link>
          </div>
        </section>
      )}

      {rows.length > 0 && (
        <div id="alerts" className="flex flex-col gap-3 lg:flex-row [&>*]:flex-1">
          <InTabAlerts address={address} items={watched} />
          <TelegramSubscribe address={address} />
        </div>
      )}

      {addSheet}

      <section className="max-w-3xl text-xs leading-relaxed text-faint">
        <p>
          Jupiter liquidation prices are computed from the position and custody accounts (borrow fee projected to now).
          Phoenix liquidation prices come from Phoenix&apos;s trader state. Distance = how far the mark must move against the
          position. Rows refresh every {POSITIONS_MS / 1000} s while this tab is visible.
          {index.data && ` Market map snapshot ${fmtAge(Date.now() - Date.parse(index.data.generatedAt))} old.`}
        </p>
      </section>
    </div>
  );
}

function summarize(rows: UnifiedPosition[]) {
  const size = rows.reduce((s, r) => s + r.sizeUsd, 0);
  const burns = rows.filter((r) => r.burnPerHourUsd !== null);
  const burn = burns.length ? burns.reduce((s, r) => s + (r.burnPerHourUsd ?? 0), 0) : null;
  const closest = rows.filter((r) => r.distance !== null).sort((a, b) => a.distance! - b.distance!)[0] ?? null;
  return { size, burn, closest };
}

export function Stat({ label, value, sub, state, level, badge, icon }: { label: string; value: string | null; sub?: string; state?: string; level?: string; badge?: React.ReactNode; icon?: React.ReactNode }) {
  return (
    <div className="tile min-w-0 p-3 sm:p-4" data-state={state} data-level={level}>
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 truncate text-xs text-muted">
          {icon}
          {label}
        </span>
        <span className="hidden sm:inline-flex">{badge}</span>
      </div>
      <div className="num lvl-text mt-1.5 truncate text-xl font-semibold tracking-tight sm:text-[1.7rem] sm:leading-8">
        {value === null ? <span className="skeleton">00000</span> : value}
      </div>
      {sub && <div className="mt-0.5 truncate text-[11px] text-faint">{sub}</div>}
    </div>
  );
}
