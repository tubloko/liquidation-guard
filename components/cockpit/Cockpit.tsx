"use client";
// Cockpit: one wallet's Jupiter Perps + Phoenix positions. Each venue loads and fails independently.
// Refresh: positions every 20 s, Jupiter marks every 10 s, maps every 5 min; paused while the tab is hidden.
import { useCallback, useMemo, useRef, useState } from "react";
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

  return (
    <div className="flex flex-col gap-6">
      <section className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold">
          Wallet <span className="num">{shortAddr(address)}</span>
        </h1>
        <p className="num break-all text-xs text-[var(--muted)]">{address}</p>
      </section>

      <section className="grid grid-cols-2 gap-3 sm:grid-cols-4" aria-label="Totals">
        <Stat label="Open positions" value={String(rows.length)} />
        <Stat label="Total size" value={fmtUsd(totals.size, { compact: true })} />
        <Stat
          label="Closest to liquidation"
          value={totals.closest ? `${fmtPct(totals.closest.distance)} · ${totals.closest.market}` : "—"}
          state={totals.closest?.state}
        />
        <Stat label="Carry per hour" value={totals.burn === null ? "—" : fmtUsd(totals.burn, { sign: true })} />
      </section>

      <section className="flex flex-col gap-2 text-sm">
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
        {marks.error && !marks.data && <p className="text-[var(--risk)]">Jupiter mark prices unavailable: distances are not shown.</p>}
      </section>

      {whatIf.length > 0 && <WhatIfPanel positions={whatIf} maps={maps.data ?? EMPTY} marks={marks.data ?? EMPTY} />}

      {rows.length > 0 ? (
        <PositionsTable rows={rows} onAddCollateral={setAddId} canAdd={canAdd} />
      ) : jup.loading || phx.loading ? (
        <p className="text-sm text-[var(--muted)]" data-state="loading">
          Loading positions…
        </p>
      ) : (
        <p className="text-sm text-[var(--muted)]" data-state="empty">
          No open Jupiter Perps or Phoenix positions for this wallet.
        </p>
      )}

      {rows.length > 0 && (
        <div className="flex flex-col gap-2">
          <InTabAlerts address={address} items={watched} />
          <TelegramSubscribe address={address} />
        </div>
      )}

      {addSheet}

      <section className="text-xs text-[var(--muted)]">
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

function Stat({ label, value, state }: { label: string; value: string; state?: string }) {
  return (
    <div className="rounded border border-[var(--border)] bg-[var(--surface)] p-3" data-state={state}>
      <div className="text-xs text-[var(--muted)]">{label}</div>
      <div className="num state-text text-lg font-semibold">{value}</div>
    </div>
  );
}
