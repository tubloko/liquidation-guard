"use client";
// Combined cockpit: Jupiter Perps + Phoenix positions of EVERY watched wallet in one view, tagged by wallet, with a
// wallet filter (the watchlist), totals, one what-if slider across all wallets and alerts that cover all of them.
// Data: lib/multi/loader.ts (batched Jupiter reads, queued Phoenix reads, per-wallet load/error), refreshed every
// 20 s while the tab is visible; Jupiter marks every 5 s (shared live source), maps every 5 min.
// Acting: signing is offered only for positions owned by the adapter's current account (AddCollateralSheet keeps
// its own owner check, guard and simulation gate). "Mine" wallets get "Switch to <label> in <extension>" and the
// flow continues when the adapter reports that account. Watch-only wallets get "Connect to act".
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { useMultiWallet, POSITIONS_MS } from "@/lib/hooks/useMultiWallet";
import { usePolling } from "@/lib/hooks/usePolling";
import { useWatchlist } from "@/lib/hooks/useWatchlist";
import { useMine } from "@/lib/hooks/useMine";
import { useLiveMarks } from "@/lib/hooks/useLiveMarks";
import type { CustodySymbol } from "@/lib/jupiter/constants";
import { fetchMapIndex, fetchMarketMap } from "@/lib/data/fetchMap";
import { mapFreshness, usableMaps } from "@/lib/data/freshness";
import { measuredRates } from "@/lib/risk-core/carryWindow";
import type { CumSample } from "@/lib/risk-core/jupiterCarry";
import { mergeWallets, ownerOf, totals, venueIdOf, type CockpitRow } from "@/lib/multi/merge";
import { venueStale, walletSummary } from "@/lib/multi/loader";
import { accessFor, nextStep, viaFor } from "@/lib/watchlist/access";
import type { WalletSummary, WalletTag } from "@/lib/watchlist/types";
import { SUPPORTED_COLLATERAL } from "@/lib/tx/flow";
import { fmtAge, fmtPct, fmtUsd, shortAddr } from "@/lib/format";
import PositionsTable from "./PositionsTable";
import WalletGroup from "./WalletGroup";
import WhatIfPanel from "../whatif/WhatIfPanel";
import AddCollateralSheet from "../collateral/AddCollateralSheet";
import InTabAlerts from "../alerts/InTabAlerts";
import TelegramSubscribe from "../alerts/TelegramSubscribe";
import WatchlistPanel from "@/components/watchlist/WatchlistPanel";
import { AccessBadge, WalletChip, WalletDot, walletName } from "@/components/watchlist/WalletChip";
import ConnectButton from "@/components/wallet/ConnectButton";
import AddressInput from "@/components/wallet/AddressInput";
import { Connections, SwitchPrompt } from "@/components/wallet/WalletPrompts";
import { useExtensionSwitch } from "@/components/wallet/useExtensionSwitch";
import { RpcSettingsButton, useCustomRpc } from "@/components/settings/RpcSettings";
import { useCopy } from "@/components/ui/hooks";
import { riskLevel, RiskBadge } from "@/components/ui/risk";
import { Alert, Check, Copy, External, Flame, Wallet as WalletIcon } from "@/components/ui/icons";
import Odometer from "@/components/ui/Odometer";
import Card from "@/components/card/Card";

const EMPTY = {};

export default function Cockpit({ initial = null }: { initial?: string | null }) {
  const watchlist = useWatchlist();
  const mine = useMine();
  const { publicKey, connected } = useWallet();
  const ext = useExtensionSwitch();
  const active = connected ? publicKey?.toBase58() ?? null : null;

  // Deep link /w/<address>: add it to the watchlist and select it.
  const [filter, setFilter] = useState<string | "all">(initial ?? "all");
  useEffect(() => {
    if (!initial) return;
    setFilter(initial);
    if (watchlist.loaded && !watchlist.has(initial)) watchlist.add([initial]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initial, watchlist.loaded]);
  // A removed wallet stops being the filter.
  useEffect(() => {
    if (filter !== "all" && watchlist.loaded && !watchlist.has(filter) && filter !== initial) setFilter("all");
  }, [filter, watchlist, initial]);

  const wallets = watchlist.wallets;
  const addresses = useMemo(() => {
    const a = wallets.map((w) => w.address);
    return initial && !a.includes(initial) ? [initial, ...a] : a;
  }, [wallets, initial]);
  const multi = useMultiWallet(addresses, watchlist.loaded);

  // Live marks: one shared 5 s source for the tab (header ticker, cockpit, maps); held during view transitions.
  const live = useLiveMarks();
  const marks = useMemo(() => ({ data: live.updatedAt ? live.data : undefined, error: live.error }), [live]);
  const index = usePolling(`index`, (signal) => fetchMapIndex(signal), 300_000);

  const tags = useMemo(() => {
    const out: Record<string, WalletTag> = {};
    for (const a of addresses) {
      const w = wallets.find((x) => x.address === a);
      out[a] = { address: a, label: w?.label, color: w?.color ?? "#9aa5b8", access: accessFor(a, active, mine), via: viaFor(a, active, ext.activeVia, mine) };
    }
    return out;
  }, [addresses, wallets, active, mine, ext.activeVia]);

  const jupMarkets = useMemo(() => {
    const s = new Set<string>();
    for (const a of addresses) for (const p of multi.state[a]?.jup.data?.positions ?? []) s.add(p.market);
    return [...s].sort();
  }, [addresses, multi.state]);
  const maps = usePolling(
    jupMarkets.length ? `maps:${jupMarkets.join(",")}` : null,
    async (signal) => Object.fromEntries(await Promise.all(jupMarkets.map(async (m) => [m, await fetchMarketMap(m, signal)] as const))),
    300_000,
  );
  // Snapshots older than MAP_EXPIRED_MS are not compared with the live mark at all; stale ones carry an age label.
  const liveMaps = useMemo(() => usableMaps(maps.data ?? {}, Date.now()), [maps.data]);

  // Measured carry: custody samples are global (any chain read of any wallet); first sample this session = baseline.
  const session = useRef<Partial<Record<CustodySymbol, CumSample>>>({});
  const rates = useMemo(() => {
    let cur: Partial<Record<CustodySymbol, CumSample>> = {};
    for (const a of addresses) {
      const s = multi.state[a]?.jup.data;
      if (s?.source === "chain" && Object.keys(s.samples).length) {
        cur = s.samples;
        break;
      }
    }
    for (const [k, v] of Object.entries(cur) as [CustodySymbol, CumSample][]) if (!session.current[k]) session.current[k] = v;
    const snap: Partial<Record<CustodySymbol, CumSample>> = {};
    for (const [k, v] of Object.entries(index.data?.custodySamples ?? {})) snap[k as CustodySymbol] = { cum: BigInt(v.cum), t: BigInt(v.t) };
    return measuredRates(cur, snap, session.current);
  }, [addresses, multi.state, index.data]);

  // Everything merged once; the filter is applied on top (so per-wallet numbers and the totals share one source).
  const all = useMemo(
    () =>
      mergeWallets(
        addresses.map((a) => {
          const st = multi.state[a];
          const now = Date.now();
          return { address: a, data: st && { jup: st.jup.data, phx: st.phx.data, funding: st.funding, stale: { jup: venueStale(st.jup, now), phx: venueStale(st.phx, now) } }, tag: tags[a] };
        }),
        { marks: marks.data ?? {}, rates, maps: liveMaps },
      ),
    [addresses, multi.state, tags, marks.data, rates, liveMaps],
  );
  const rowsBy = useMemo(() => {
    const m = new Map<string, CockpitRow[]>();
    for (const r of all.rows) (m.get(r.owner) ?? m.set(r.owner, []).get(r.owner)!).push(r);
    return m;
  }, [all.rows]);
  const summaries = useMemo(() => {
    const out: Record<string, WalletSummary> = {};
    for (const a of addresses) out[a] = walletSummary(multi.state[a] ?? { jup: {}, phx: {} }, rowsBy.get(a) ?? []);
    return out;
  }, [addresses, multi.state, rowsBy]);

  const only = filter === "all" ? null : filter;
  const rows = useMemo(() => (only ? all.rows.filter((r) => r.owner === only) : all.rows), [all.rows, only]);
  const whatIf = useMemo(() => (only ? all.whatIf.filter((p) => ownerOf(p.id) === only) : all.whatIf), [all.whatIf, only]);
  const t = useMemo(() => totals(rows), [rows]);
  const shown = only ? [only] : addresses;
  const anyData = shown.some((a) => summaries[a]?.positions !== undefined);
  const loadingFirst = rows.length === 0 && !anyData && shown.some((a) => summaries[a]?.load !== "error");
  // Fail closed: unknown rows are never "safe"; with any unknown row a Safe headline becomes Unknown.
  const knownLevel = t.closest ? riskLevel(t.closest.state, t.closest.distance) : undefined;
  const closestLevel = t.unknown > 0 && (!knownLevel || knownLevel === "safe") ? "unknown" : knownLevel;

  // Alerts: one setting for every watched wallet + one per wallet (inline in its block).
  const alertItems = useCallback(
    (rs: CockpitRow[], withWallet: boolean) =>
      rs.map((r) => ({
        id: r.id,
        label: `${r.venue === "jupiter" ? "Jupiter" : "Phoenix"} ${r.market} ${r.side}${withWallet && r.wallet ? ` · ${walletName(r.wallet)}` : ""}`,
        distance: r.state === "unknown" ? null : r.distance, // unknown keeps the alert state, never "recovered"
        liquidated: r.state === "liquidated",
      })),
    [],
  );
  const allAlertItems = useMemo(() => alertItems(all.rows, true), [all.rows, alertItems]);
  const [alertsOpen, setAlertsOpen] = useState<Set<string>>(new Set());
  const toggleAlerts = (a: string) => setAlertsOpen((s) => {
    const n = new Set(s);
    n.has(a) ? n.delete(a) : n.add(a);
    return n;
  });

  // Switching the extension to a "mine" wallet. The prompt continues on its own when the adapter reports the account.
  const [switching, setSwitching] = useState<string | null>(null);
  const [switched, setSwitched] = useState<string | null>(null);
  useEffect(() => {
    if (switching && active === switching) {
      setSwitched(switching);
      setSwitching(null);
      const id = setTimeout(() => setSwitched(null), 2500);
      return () => clearTimeout(id);
    }
  }, [active, switching]);
  const installedNames = ext.installed.map((i) => i.name);
  const stepFor = (a: string) => nextStep(tags[a].access, connected, tags[a].via, ext.activeVia, installedNames);
  const startSwitch = (a: string) => {
    setSwitching(a);
    if (stepFor(a) === "switch-wallet" && tags[a].via) void ext.use(tags[a].via!);
  };

  // Add collateral (Jupiter, chain data only), for any wallet; the sheet decides who can sign.
  const [addId, setAddId] = useState<string | null>(null);
  const findJup = useCallback(
    (id: string) => {
      const owner = ownerOf(id);
      const w = multi.state[owner]?.jup.data;
      const p = w?.positions.find((x) => `jup:${x.pubkey}` === venueIdOf(id));
      return p && w ? { owner, p, w } : null;
    },
    [multi.state],
  );
  const canAdd = useCallback(
    (r: { id: string }) => {
      const f = findJup(r.id);
      const cc = f && f.w.custodies[f.p.collateral];
      return !!(f?.p.core && cc && SUPPORTED_COLLATERAL[cc.mint] && marks.data?.[f.p.market]);
    },
    [findJup, marks.data],
  );
  const add = addId ? findJup(addId) : null;
  // The open sheet keeps the last complete inputs it had: one failed mark poll, a Jupiter read falling back to the
  // API or the position disappearing after a fill must not unmount it while the wallet is open or a request is tracked.
  type SheetInputs = { owner: string; p: NonNullable<typeof add>["p"]; custody: NonNullable<NonNullable<typeof add>["w"]["custodies"][CustodySymbol]>; collateralCustody: NonNullable<NonNullable<typeof add>["w"]["custodies"][CustodySymbol]>; mark: number; collateralPrice: number };
  const lastSheet = useRef<{ id: string; v: SheetInputs } | null>(null);
  let sheet: SheetInputs | null = null;
  if (add && addId) {
    const custody = add.w.custodies[add.p.market], cc = add.w.custodies[add.p.collateral], mark = marks.data?.[add.p.market];
    const prev = lastSheet.current?.id === addId ? lastSheet.current.v : null;
    const m = mark ?? prev?.mark;
    const solPx = add.p.collateral === "SOL" ? marks.data?.SOL ?? prev?.collateralPrice : 1;
    if (custody && cc && m && solPx) sheet = { owner: add.owner, p: add.p.core || !prev ? add.p : { ...add.p, core: prev.p.core }, custody, collateralCustody: cc, mark: m, collateralPrice: solPx };
  }
  if (sheet && addId) lastSheet.current = { id: addId, v: sheet };
  else if (addId && lastSheet.current?.id === addId) sheet = lastSheet.current.v;
  else if (!addId) lastSheet.current = null;
  const addSheet = sheet ? (
    <AddCollateralSheet
      key={sheet.p.pubkey}
      owner={sheet.owner}
      position={sheet.p}
      custody={sheet.custody}
      collateralCustody={sheet.collateralCustody}
      mark={sheet.mark}
      collateralPrice={sheet.collateralPrice}
      ownerTag={tags[sheet.owner]}
      onSwitchWallet={stepFor(sheet.owner) === "switch-wallet" && tags[sheet.owner]?.via ? () => void ext.use(tags[sheet!.owner].via!) : undefined}
      onClose={() => setAddId(null)}
      onDone={() => multi.refreshOne(sheet!.owner)}
    />
  ) : null;

  const [mode, setMode] = useState<"wallet" | "risk">("wallet");
  const onRowAlert = (id: string) => {
    const o = ownerOf(id);
    setMode("wallet");
    setAlertsOpen((s) => new Set(s).add(o));
    requestAnimationFrame(() => document.getElementById(`alerts-${o}`)?.scrollIntoView({ behavior: "smooth", block: "center" }));
  };

  // Wallet blocks: riskiest first; wallets with nothing open are listed compactly at the end.
  const groups = useMemo(() => {
    const withPos: string[] = [], busy: string[] = [], empty: string[] = [];
    for (const a of shown) {
      const s = summaries[a];
      if (s?.positions) withPos.push(a);
      else if (s?.positions === 0 && s.load === "ready" && !s.pending && !only) empty.push(a);
      else busy.push(a);
    }
    withPos.sort((x, y) => (summaries[x].closest ?? Infinity) - (summaries[y].closest ?? Infinity));
    return { list: [...withPos, ...busy], empty };
  }, [shown, summaries, only]);

  const [copied, copy] = useCopy();
  const customRpc = useCustomRpc() !== null;
  const sel = only ? tags[only] : null;

  if (watchlist.loaded && addresses.length === 0) return <EmptyWatchlist />;

  return (
    <div className="flex flex-col gap-5 sm:gap-6">
      <section className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <p className="eyebrow">{sel ? "Wallet cockpit" : "Combined cockpit"}</p>
          {sel ? (
            <>
              <h1 className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-2xl font-semibold tracking-tight sm:text-3xl">
                <WalletDot color={sel.color} size={12} />
                <span className={sel.label ? "" : "num"}>{sel.label || shortAddr(sel.address)}</span>
                <AccessBadge access={sel.access} via={sel.via} />
              </h1>
              <div className="mt-1.5 flex items-center gap-1 text-xs text-muted">
                <span className="num min-w-0 truncate">{sel.address}</span>
                <button className="btn btn-ghost btn-sm btn-icon !min-h-7 !w-7 shrink-0" onClick={() => copy(sel.address)} aria-label="Copy address" title="Copy address">
                  {copied ? <Check size={13} className="text-safe" /> : <Copy size={13} />}
                </button>
                <a className="btn btn-ghost btn-sm btn-icon !min-h-7 !w-7 shrink-0" href={`https://solscan.io/account/${sel.address}`} target="_blank" rel="noreferrer" aria-label="Open in Solscan" title="Open in Solscan">
                  <External size={13} />
                </a>
              </div>
            </>
          ) : (
            <h1 className="mt-1 text-2xl font-semibold tracking-tight sm:text-3xl">
              All wallets <span className="num ml-1 text-base font-normal text-muted">{addresses.length}</span>
            </h1>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {sel && (
            <button className="btn" onClick={() => setFilter("all")}>
              Show all {addresses.length} wallets
            </button>
          )}
        </div>
      </section>

      {ext.installed.length > 0 && (
        <Connections
          connections={active ? [{ name: ext.activeVia ?? "Wallet", icon: ext.installed.find((i) => i.name === ext.activeVia)?.icon, address: active, label: tags[active]?.label, color: tags[active]?.color, mine: true }] : []}
          others={ext.installed.filter((i) => i.name !== ext.activeVia)}
          onUse={(n) => void ext.use(n)}
        />
      )}
      {ext.error && (
        <p role="alert" className="text-xs text-danger">
          {ext.error}
        </p>
      )}

      <WatchlistPanel
        wallets={wallets}
        selected={filter}
        onSelect={setFilter}
        summaries={summaries}
        access={(a) => tags[a]?.access ?? "watch"}
        via={(a) => tags[a]?.via}
        onAdd={watchlist.add}
        onRemove={watchlist.remove}
        onUpdate={watchlist.update}
        connectedAddress={active ?? undefined}
        onRetry={multi.retry}
        rpcControl={<RpcSettingsButton wallets={addresses.length} compact />}
        customRpc={customRpc}
        defaultOpen={addresses.length <= 12}
      />

      <Card
        title={only ? "Wallet summary" : "Summary of all wallets"}
        icon={<WalletIcon size={14} />}
        venue="Jupiter + Phoenix"
        level={loadingFirst ? undefined : closestLevel}
        state={loadingFirst ? "loading" : "live"}
        provenance={`Computed from chain accounts and venue APIs. Positions refresh every ${POSITIONS_MS / 1000} s, marks every 5 s, while this tab is visible.`}
      >
        <section className="grid grid-cols-2 gap-2 sm:gap-3 lg:grid-cols-4" aria-label={only ? "Totals" : "Totals across wallets"} data-testid="totals">
          <Stat
            label="Open positions"
            value={String(t.positions)}
            sub={only ? "Jupiter Perps + Phoenix" : `across ${t.wallets} of ${addresses.length} wallets`}
            testId="total-positions"
            raw={t.positions}
          />
          <Stat label="Total size" value={fmtUsd(t.size, { compact: true })} testId="total-size" raw={t.size} />
          <Stat
            label="Closest to liquidation"
            value={t.closest ? fmtPct(t.closest.distance) : "—"}
            sub={[t.closest ? `${t.closest.market} ${t.closest.side}${!only && t.closest.wallet ? ` · ${walletName(t.closest.wallet)}` : ""}` : "", t.unknown ? `${t.unknown} unknown` : ""].filter(Boolean).join(" · ") || undefined}
            state={t.closest?.state}
            level={closestLevel}
            badge={closestLevel ? <RiskBadge level={closestLevel} /> : undefined}
            tint={t.closest?.distance ?? undefined}
          />
          <Stat
            label="Burn per hour"
            icon={<Flame size={13} />}
            value={t.burn === null ? "—" : fmtUsd(t.burn, { sign: true })}
            sub={t.burn === null ? undefined : t.burn >= 0 ? "fees + funding you pay" : "net funding you receive"}
            testId="total-burn"
            raw={t.burn ?? undefined}
          />
        </section>
      </Card>

      {marks.error && (
        <p className="tile flex items-center gap-2 px-3 py-2 text-[13px] text-watch">
          <Alert size={14} /> Jupiter mark prices unavailable: distances are not shown.
        </p>
      )}

      {whatIf.length > 0 && <WhatIfPanel positions={whatIf} maps={liveMaps} marks={marks.data ?? EMPTY} tags={all.tags} />}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold tracking-tight">
          Positions <span className="num ml-1 text-sm font-normal text-muted">{rows.length}</span>
        </h2>
        <div className="flex items-center gap-3">
          <span className="hidden text-xs text-faint md:inline">refreshes every {POSITIONS_MS / 1000} s</span>
          <div className="seg" role="group" aria-label="Arrange positions">
            <button aria-pressed={mode === "wallet"} onClick={() => setMode("wallet")}>
              By wallet
            </button>
            <button aria-pressed={mode === "risk"} onClick={() => setMode("risk")}>
              By risk
            </button>
          </div>
        </div>
      </div>

      {loadingFirst ? (
        <div className="flex flex-col gap-3" data-state="loading" role="status">
          <span className="sr-only">Loading positions…</span>
          <div className="skeleton h-[72px]" />
          <div className="skeleton h-[72px]" />
        </div>
      ) : mode === "risk" ? (
        rows.length ? (
          <PositionsTable rows={rows} onAddCollateral={setAddId} canAdd={canAdd} onAlert={onRowAlert} showWallet={!only} />
        ) : (
          <p className="card px-4 py-8 text-center text-sm text-muted">No open Jupiter Perps or Phoenix positions{only ? " for this wallet" : " in the watched wallets"}.</p>
        )
      ) : (
        <div className="flex flex-col gap-3">
          {groups.list.map((a) => {
            const tag = tags[a];
            return (
              <div key={a} id={`wallet-${a}`}>
                <WalletGroup
                  wallet={tag}
                  summary={summaries[a]}
                  connectSlot={tag.access === "watch" ? <ConnectButton navigate={false} variant="default" small label="Connect to act" shortLabel="Connect" /> : undefined}
                  onSwitch={tag.access === "mine" ? () => startSwitch(a) : undefined}
                  onAlert={() => toggleAlerts(a)}
                  onRetry={() => multi.retry(a)}
                  notice={
                    switching === a ? (
                      <div className="flex flex-col gap-2">
                        <SwitchPrompt wallet={tag} state={connected ? "wrong-account" : "waiting"} currentAddress={active ?? undefined} onCancel={() => setSwitching(null)} />
                        {!connected && <ConnectButton navigate={false} variant="default" small align="left" label={`Connect ${tag.via ?? "your wallet"}`} shortLabel="Connect" />}
                      </div>
                    ) : switched === a ? (
                      <SwitchPrompt wallet={tag} state="switched" />
                    ) : undefined
                  }
                  footer={
                    alertsOpen.has(a) ? (
                      <div id={`alerts-${a}`} className="flex flex-col gap-3 lg:flex-row [&>*]:flex-1">
                        <InTabAlerts address={a} items={alertItems(rowsBy.get(a) ?? [], false)} scope={`any position of ${walletName(tag)}`} />
                        <TelegramSubscribe address={a} />
                      </div>
                    ) : undefined
                  }
                >
                  <PositionsTable rows={rowsBy.get(a) ?? []} onAddCollateral={setAddId} canAdd={canAdd} onAlert={onRowAlert} />
                </WalletGroup>
              </div>
            );
          })}
          {groups.empty.length > 0 && (
            <section className="card flex flex-wrap items-center gap-2 px-4 py-3 text-sm text-muted" aria-label="Wallets with no open positions">
              <span>
                <span className="num">{groups.empty.length}</span> wallet{groups.empty.length === 1 ? "" : "s"} with no open positions:
              </span>
              {groups.empty.map((a) => (
                <button key={a} onClick={() => setFilter(a)} className="rounded-md" title={`Show ${walletName(tags[a])}`}>
                  <WalletChip wallet={tags[a]} />
                </button>
              ))}
            </section>
          )}
        </div>
      )}

      {all.rows.length > 0 && (
        <div id="alerts" className="flex flex-col gap-3">
          <InTabAlerts address="all" items={allAlertItems} scope={`any position in any of the ${addresses.length} watched wallets`} />
        </div>
      )}

      {addSheet}

      <section className="max-w-3xl text-xs leading-relaxed text-faint">
        <p>
          Jupiter liquidation prices are computed from the position and custody accounts (borrow fee projected to now), read for up to 7 wallets per
          request. Phoenix liquidation prices come from Phoenix&apos;s trader state, read one wallet per second. Distance = how far the mark must move
          against the position. Rows refresh every {POSITIONS_MS / 1000} s while this tab is visible.
          {index.data && <MapAge generatedAt={index.data.generatedAt} />}
        </p>
      </section>
    </div>
  );
}

/** Snapshot age, with a warning once it is older than the collector's cadence allows for. */
function MapAge({ generatedAt }: { generatedAt: string }) {
  const f = mapFreshness(generatedAt, Date.now());
  if (f.ageMs === null) return null;
  if (f.level === "fresh") return <> Market map snapshot {fmtAge(f.ageMs)} old.</>;
  return (
    <span data-level="watch" className="lvl-text">
      {" "}Market map snapshot {fmtAge(f.ageMs)} old{f.level === "expired" ? ": too old to compare with the live price, so the open-interest numbers are hidden" : ": the open-interest numbers may be out of date"} (the collector is a GitHub schedule, which can run late).
    </span>
  );
}

function EmptyWatchlist() {
  return (
    <section className="mx-auto flex max-w-xl flex-col gap-4 py-10" data-state="empty">
      <p className="eyebrow">Combined cockpit</p>
      <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">No wallets watched yet</h1>
      <p className="text-sm text-muted">
        Paste a wallet to start, or connect your wallet: every account you connect is added here. Add as many wallets as you like; the list is stored
        only in this browser (the addresses are still sent to the RPC and the Jupiter / Phoenix APIs to read positions).
      </p>
      <AddressInput />
    </section>
  );
}

export function Stat({ label, value, sub, state, level, badge, icon, testId, raw, tint }: { label: string; value: string | null; sub?: string; state?: string; level?: string; badge?: React.ReactNode; icon?: React.ReactNode; testId?: string; raw?: number; /** Number behind `value` when it is not `raw`: direction of the odometer tint. */ tint?: number }) {
  return (
    <div className="tile min-w-0 p-3 sm:p-4" data-state={state} data-level={level} data-testid={testId} data-value={raw}>
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 truncate text-xs text-muted">
          {icon}
          {label}
        </span>
        <span className="hidden sm:inline-flex">{badge}</span>
      </div>
      <div className="num lvl-text mt-1.5 truncate text-xl font-semibold tracking-tight sm:text-[1.7rem] sm:leading-8">
        {value === null ? <span className="skeleton">00000</span> : value === "—" ? value : <Odometer text={value} value={tint ?? raw} />}
      </div>
      {sub && <div className="mt-0.5 truncate text-[11px] text-faint">{sub}</div>}
    </div>
  );
}
