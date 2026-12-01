"use client";
// SAMPLE DATA ONLY. Shows how the multi-wallet pieces compose, so the implementer can wire real data into the same
// props: WatchlistPanel (filter mode) -> totals -> WhatIfPanel with `tags` -> one WalletGroup per wallet with its
// PositionsTable -> switch prompts -> RPC settings. The real wiring is components/cockpit/Cockpit.tsx. Served only with DESIGN_PREVIEW=1.
import { useMemo, useState } from "react";
import type { UnifiedPosition } from "@/lib/risk-core/types";
import { riskState } from "@/lib/risk-core/types";
import type { WhatIfPosition } from "@/lib/risk-core/whatIf";
import type { WalletAccess, WalletSummary, WalletTag, WatchedWallet } from "@/lib/watchlist/types";
import { addWallets, updateWallet, removeWallet } from "@/lib/watchlist/store";
import { fmtPct, fmtUsd } from "@/lib/format";
import { Stat } from "@/components/cockpit/Cockpit";
import PositionsTable, { type Row } from "@/components/cockpit/PositionsTable";
import WalletGroup from "@/components/cockpit/WalletGroup";
import WatchlistPanel from "@/components/watchlist/WatchlistPanel";
import WhatIfPanel from "@/components/whatif/WhatIfPanel";
import InTabAlerts from "@/components/alerts/InTabAlerts";
import { Connections, SwitchPrompt } from "@/components/wallet/WalletPrompts";
import { RpcSettingsButton } from "@/components/settings/RpcSettings";
import { RiskBadge, riskLevel } from "@/components/ui/risk";
import { Alert, Flame } from "@/components/ui/icons";

const ALPHA = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const fakeAddress = (i: number) => Array.from({ length: 44 }, (_, k) => ALPHA[(i * 7 + k * 13 + ((i + 3) * (k + 5)) % 11) % ALPHA.length]).join("");
const MARK = 73.2;

const NAMED: { label?: string; group?: string; access: WalletAccess; via?: string }[] = [
  { label: "Main", group: "Mine", access: "active", via: "Phantom" },
  { label: "Hedge", group: "Mine", access: "mine", via: "Phantom" },
  { label: "Solflare vault", group: "Mine", access: "active", via: "Solflare" },
  { label: "Whale #1", group: "Watching", access: "watch" },
  { group: "Watching", access: "watch" },
];

interface Sample { side: "long" | "short"; market: string; venue: "jupiter" | "phoenix"; size: number; collateral: number; entry: number; mark: number }
const SAMPLES: Record<number, Sample[]> = {
  0: [{ side: "long", market: "SOL", venue: "jupiter", size: 48_000, collateral: 6_100, entry: 78.4, mark: MARK }, { side: "long", market: "BTC", venue: "jupiter", size: 120_000, collateral: 31_000, entry: 61_200, mark: 58_900 }],
  1: [{ side: "short", market: "SOL", venue: "jupiter", size: 30_000, collateral: 4_200, entry: 70.1, mark: MARK }],
  2: [{ side: "long", market: "SOL", venue: "phoenix", size: 22_000, collateral: 5_000, entry: 74.9, mark: MARK + 0.04 }],
  3: [{ side: "long", market: "SOL", venue: "jupiter", size: 3_560_000, collateral: 2_120_000, entry: 127.1, mark: MARK }],
};

export default function MultiWalletPreview() {
  const [wallets, setWallets] = useState<WatchedWallet[]>(() => {
    let l = addWallets([], Array.from({ length: 24 }, (_, i) => fakeAddress(i + 1)), 0);
    NAMED.forEach((n, i) => (l = updateWallet(l, l[i].address, { label: n.label, group: n.group })));
    for (let i = NAMED.length; i < l.length; i++) l = updateWallet(l, l[i].address, { group: i < 14 ? "Watching" : "Fund desks" });
    return l;
  });
  const [filter, setFilter] = useState<string | "all">("all");
  const [mode, setMode] = useState<"wallet" | "risk">("wallet");

  const tagOf = (w: WatchedWallet, i: number): WalletTag => ({ address: w.address, label: w.label, color: w.color, access: NAMED[i]?.access ?? "watch", via: NAMED[i]?.via });
  const index = useMemo(() => new Map(wallets.map((w, i) => [w.address, i])), [wallets]);

  const { rows, whatIf, tags } = useMemo(() => {
    const rows: Row[] = [], whatIf: WhatIfPosition[] = [], tags: Record<string, WalletTag> = {};
    wallets.slice(0, 4).forEach((w, i) => {
      for (const [k, s] of (SAMPLES[i] ?? []).entries()) {
        const maxLoss = s.size / 100 + s.size * 0.0012;
        const k0 = (maxLoss - s.collateral) / s.size;
        const liq = s.entry * (s.side === "long" ? 1 + k0 : 1 - k0);
        const distance = s.side === "long" ? (s.mark - liq) / s.mark : (liq - s.mark) / s.mark;
        const pnl = s.size * ((s.mark - s.entry) / s.entry) * (s.side === "long" ? 1 : -1);
        const id = `sample:${i}:${k}`;
        const tag = tagOf(w, i);
        tags[id] = tag;
        const u: UnifiedPosition = {
          id, venue: s.venue, market: s.market, side: s.side, sizeUsd: s.size, collateralUsd: s.venue === "jupiter" ? s.collateral : null, entryPrice: s.entry,
          markPrice: s.mark, pnlUsd: pnl, liquidationPrice: liq, distance, state: riskState(distance), burnPerHourUsd: s.size * 0.000011, burnMethod: s.venue === "jupiter" ? "measured" : "last-hour",
          notes: ["sample"], account: s.venue === "jupiter" ? "USDC collateral" : "cross",
        };
        rows.push({ ...u, ahead: s.venue === "jupiter" ? { usd: s.size * 7.3, n: 400 + i * 310 } : null, wallet: tag });
        whatIf.push({
          id, venue: s.venue, underlying: s.market, label: `${s.venue === "jupiter" ? "Jupiter" : "Phoenix"} ${s.market} ${s.side === "long" ? "Long" : "Short"}`, side: s.side, sizeUsd: s.size,
          entry: s.entry, mark: s.mark, liq, model: { kind: "jupiter", collateralUsd: s.collateral, maxLossUsd: maxLoss, feesUsd: s.size * 0.0012 },
        });
      }
    });
    return { rows: rows.sort((a, b) => (a.distance ?? 9) - (b.distance ?? 9)), whatIf, tags };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wallets]);

  const summaries = useMemo(() => {
    const out: Record<string, WalletSummary> = {};
    wallets.forEach((w, i) => {
      const mine = rows.filter((r) => r.wallet?.address === w.address);
      if (i < 4) out[w.address] = { load: "ready", positions: mine.length, sizeUsd: mine.reduce((s, r) => s + r.sizeUsd, 0), closest: Math.min(...mine.map((r) => r.distance ?? 9)), burnPerHourUsd: mine.reduce((s, r) => s + (r.burnPerHourUsd ?? 0), 0), updatedAt: Date.now() };
      else if (i === 4) out[w.address] = { load: "error", error: "HTTP 429 from the shared endpoint" };
      else if (i < 12) out[w.address] = { load: "ready", positions: 0, sizeUsd: 0, closest: null };
      else if (i < 15) out[w.address] = { load: "loading" };
      else out[w.address] = { load: "queued" };
    });
    return out;
  }, [wallets, rows]);

  const visible = filter === "all" ? rows : rows.filter((r) => r.wallet?.address === filter);
  const closest = visible[0];
  const level = closest ? riskLevel(closest.state, closest.distance) : undefined;
  const groups = wallets.slice(0, 7).filter((w) => filter === "all" || w.address === filter);

  return (
    <div className="flex flex-col gap-5">
      <p className="flex items-center gap-2 rounded-lg border border-watch/40 bg-watch/10 px-3 py-2 text-sm text-watch">
        <Alert size={15} /> Design preview with sample data. Nothing here is read from the chain.
      </p>
      <section className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="eyebrow">Combined cockpit</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight sm:text-3xl">
            All wallets <span className="num ml-1 text-base font-normal text-muted">{wallets.length}</span>
          </h1>
        </div>
        <RpcSettingsButton wallets={wallets.length} />
      </section>

      <Connections
        connections={[
          { name: "Phantom", address: wallets[0].address, label: "Main", color: wallets[0].color, mine: true },
        ]}
        others={[{ name: "Solflare" }]}
        onUse={() => {}}
        onDisconnect={() => {}}
      />

      <WatchlistPanel
        wallets={wallets}
        selected={filter}
        onSelect={setFilter}
        summaries={summaries}
        access={(a) => NAMED[index.get(a) ?? 99]?.access ?? "watch"}
        via={(a) => NAMED[index.get(a) ?? 99]?.via}
        onAdd={(a) => setWallets((l) => addWallets(l, a))}
        onRemove={(a) => setWallets((l) => removeWallet(l, a))}
        onUpdate={(a, p) => setWallets((l) => updateWallet(l, a, p))}
        onRetry={() => {}}
        rpcControl={<RpcSettingsButton wallets={wallets.length} compact />}
      />

      <section className="grid grid-cols-2 gap-2 sm:gap-3 lg:grid-cols-4" aria-label="Totals across wallets">
        <Stat label="Open positions" value={String(visible.length)} sub={filter === "all" ? `across ${new Set(rows.map((r) => r.wallet?.address)).size} wallets` : "this wallet"} />
        <Stat label="Total size" value={fmtUsd(visible.reduce((s, r) => s + r.sizeUsd, 0), { compact: true })} />
        <Stat label="Closest to liquidation" value={closest ? fmtPct(closest.distance) : "—"} sub={closest ? `${closest.market} ${closest.side} · ${closest.wallet?.label ?? "wallet"}` : undefined} level={level} badge={level ? <RiskBadge level={level} /> : undefined} />
        <Stat label="Burn per hour" icon={<Flame size={13} />} value={fmtUsd(visible.reduce((s, r) => s + (r.burnPerHourUsd ?? 0), 0), { sign: true })} />
      </section>

      <WhatIfPanel positions={whatIf.filter((p) => filter === "all" || tags[p.id].address === filter)} maps={{}} marks={{ SOL: MARK }} tags={tags} />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold tracking-tight">Positions</h2>
        <div className="seg" role="group" aria-label="Arrange positions">
          <button aria-pressed={mode === "wallet"} onClick={() => setMode("wallet")}>By wallet</button>
          <button aria-pressed={mode === "risk"} onClick={() => setMode("risk")}>By risk</button>
        </div>
      </div>

      {mode === "risk" ? (
        <PositionsTable rows={visible} onAddCollateral={() => {}} onAlert={() => {}} showWallet />
      ) : (
        <div className="flex flex-col gap-3">
          {groups.map((w) => {
            const i = index.get(w.address)!;
            const tag = tagOf(w, i);
            const mine = rows.filter((r) => r.wallet?.address === w.address);
            return (
              <WalletGroup key={w.address} wallet={tag} summary={summaries[w.address]} onConnect={() => {}} onSwitch={() => {}} onAlert={() => {}} onRetry={() => {}} defaultOpen={i < 5}>
                <PositionsTable rows={mine} onAddCollateral={() => {}} onAlert={() => {}} />
              </WalletGroup>
            );
          })}
          {filter === "all" && <p className="px-1 text-xs text-faint">+ {wallets.length - groups.length} more wallets load below as they arrive.</p>}
        </div>
      )}

      <section className="grid gap-3 lg:grid-cols-2" aria-label="Wallet prompts">
        <div className="flex flex-col gap-2">
          <p className="eyebrow">Acting on a wallet of yours that is not active</p>
          <SwitchPrompt wallet={tagOf(wallets[1], 1)} state="wrong-account" currentAddress={wallets[0].address} onCancel={() => {}} />
          <SwitchPrompt wallet={tagOf(wallets[1], 1)} state="switched" />
        </div>
        <div className="flex flex-col gap-2">
          <p className="eyebrow">Mine = connected here before</p>
          <p className="tile p-4 text-sm text-muted">
            Every account your wallet extension exposes to this site is remembered in this browser as yours. No message signing: the connection is
            the proof, and signing is only ever offered for the account the extension is on right now.
          </p>
        </div>
      </section>

      <InTabAlerts address="design-preview" items={[]} scope="any position in any watched wallet" />
    </div>
  );
}
