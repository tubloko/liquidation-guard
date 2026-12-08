"use client";
// Combined cockpit: Jupiter Perps + Phoenix positions of EVERY watched wallet in one view, tagged by wallet, with a
// wallet filter, totals, one what-if slider across all wallets and alerts that cover all of them.
// Layout (Waterline, SPEC §8.2): this component keeps the data loading and provides it as BoardData; the page is a
// <Board> of cards dealt by the role preset (components/board, components/cards). Positions are one card per venue
// (sorted by risk, each row carrying its wallet chip in the combined view); per-wallet controls are in the Wallet
// groups card; the full wallet manager is on /wallets.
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
import { usableMaps } from "@/lib/data/freshness";
import { measuredRates } from "@/lib/risk-core/carryWindow";
import type { CumSample } from "@/lib/risk-core/jupiterCarry";
import { mergeWallets, ownerOf, totals, venueIdOf, type CockpitRow } from "@/lib/multi/merge";
import { venueStale, walletSummary } from "@/lib/multi/loader";
import { accessFor, nextStep, viaFor } from "@/lib/watchlist/access";
import type { WalletSummary, WalletTag } from "@/lib/watchlist/types";
import { SUPPORTED_COLLATERAL } from "@/lib/tx/flow";
import { shortAddr } from "@/lib/format";
import AddCollateralSheet from "../collateral/AddCollateralSheet";
import Board from "@/components/board/Board";
import PresetSwitch from "@/components/board/PresetSwitch";
import TrustBar from "@/components/board/TrustBar";
import { BoardProvider, type BoardData } from "@/components/board/context";
import { useBoardLayout } from "@/components/board/useBoardLayout";
import { venueCard } from "@/lib/multi/venueState";
import WatchlistPanel from "@/components/watchlist/WatchlistPanel";
import { AccessBadge, WalletDot, walletName } from "@/components/watchlist/WalletChip";
import ConnectButton from "@/components/wallet/ConnectButton";
import AddressInput from "@/components/wallet/AddressInput";
import { Connections, SwitchPrompt } from "@/components/wallet/WalletPrompts";
import { useExtensionSwitch } from "@/components/wallet/useExtensionSwitch";
import { RpcSettingsButton, useCustomRpc } from "@/components/settings/RpcSettings";
import { useCopy } from "@/components/ui/hooks";
import { riskLevel } from "@/components/ui/risk";
import { Alert, Check, Copy, External, Swap } from "@/components/ui/icons";
import Odometer from "@/components/ui/Odometer";

const EMPTY = {};

export default function Cockpit({ initial = null, manager = false, waitlistEnabled = false }: { initial?: string | null; /** /wallets: show the full wallet manager above the board. */ manager?: boolean; /** Pro-alerts waitlist storage is configured (read on the server). */ waitlistEnabled?: boolean }) {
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
  // SOL is always read: the map and 5% / 10% cards show it for every wallet. One failed market does not drop the others.
  const mapMarkets = useMemo(() => [...new Set(["SOL", ...jupMarkets])], [jupMarkets]);
  const maps = usePolling(
    `maps:${mapMarkets.join(",")}`,
    async (signal) => {
      const res = await Promise.allSettled(mapMarkets.map((m) => fetchMarketMap(m, signal)));
      const out: Record<string, Awaited<ReturnType<typeof fetchMarketMap>>> = {};
      res.forEach((r, i) => {
        if (r.status === "fulfilled") out[mapMarkets[i]] = r.value;
      });
      if (!Object.keys(out).length) throw new Error("map snapshot unavailable");
      return out;
    },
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

  // ---- board ------------------------------------------------------------------------------------------------------
  const { preset, layout, ref: boardRef, change: changePreset, focusCard, said } = useBoardLayout();
  const customRpc = useCustomRpc() !== null;
  const sel = only ? tags[only] : null;
  const [copied, copy] = useCopy();
  const now = Date.now();
  const shownKey = shown.join(",");
  const venues = useMemo(
    () => ({ jupiter: venueCard(shown.map((a) => multi.state[a]?.jup ?? {}), now), phoenix: venueCard(shown.map((a) => multi.state[a]?.phx ?? {}), now) }),
    // `now` moves with every render; the venue state only changes with the loader state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [shownKey, multi.state],
  );
  const scopedAlertItems = useMemo(() => (only ? alertItems(rows, false) : allAlertItems), [only, rows, allAlertItems, alertItems]);
  const retryAll = useCallback(() => shown.forEach((a) => multi.retry(a)), [shownKey, multi.retry]); // eslint-disable-line react-hooks/exhaustive-deps
  const select = useCallback((a: string | "all") => setFilter(a), []);
  const onRowAlert = useCallback(() => focusCard("alerts"), [focusCard]);
  const walletControls = (a: string) => {
    const tag = tags[a];
    if (!tag) return {};
    return {
      action:
        tag.access === "watch" ? (
          <ConnectButton navigate={false} variant="default" small label="Connect to act" shortLabel="Connect" />
        ) : tag.access === "mine" ? (
          <button className="btn btn-sm" onClick={() => startSwitch(a)} title={`Ask ${tag.via ?? "the wallet"} to switch to this account`}>
            <Swap size={13} /> Switch to sign
          </button>
        ) : undefined,
      notice:
        switching === a ? (
          <div className="flex flex-col gap-2">
            <SwitchPrompt wallet={tag} state={connected ? "wrong-account" : "waiting"} currentAddress={active ?? undefined} onCancel={() => setSwitching(null)} />
            {!connected && <ConnectButton navigate={false} variant="default" small align="left" label={`Connect ${tag.via ?? "your wallet"}`} shortLabel="Connect" />}
          </div>
        ) : switched === a ? (
          <SwitchPrompt wallet={tag} state="switched" />
        ) : undefined,
    };
  };
  const board: BoardData = {
    only,
    addresses,
    tags,
    summaries,
    rows,
    totals: t,
    closestLevel,
    loadingFirst,
    venues,
    whatIf,
    whatIfTags: all.tags,
    maps: liveMaps,
    mapsError: maps.error,
    marks: marks.data ?? EMPTY,
    marksError: marks.error,
    alertItems: scopedAlertItems,
    alertScope: only ? `any position of ${walletName(tags[only])}` : `any position in any of the ${addresses.length} watched wallets`,
    waitlistEnabled,
    select,
    addCollateral: setAddId,
    canAdd,
    onRowAlert,
    retry: multi.retry,
    retryAll,
    focusCard,
    walletControls,
  };

  if (watchlist.loaded && addresses.length === 0) return <EmptyWatchlist />;

  return (
    <div className="flex flex-col gap-4">
      <section className="pagehead">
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
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {sel && addresses.length > 1 && (
            <button className="btn" onClick={() => setFilter("all")}>
              Show all {addresses.length} wallets
            </button>
          )}
          <PresetSwitch preset={preset} onChange={changePreset} />
        </div>
      </section>

      <TrustBar mapGeneratedAt={index.data?.generatedAt} />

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

      {/* The full wallet manager (add, rename, group, remove) lives on /wallets; the board has the compact card. */}
      {manager && (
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
      )}

      {marks.error && (
        <p className="tile flex items-center gap-2 px-3 py-2 text-[13px] text-watch">
          <Alert size={14} /> Jupiter mark prices unavailable: distances are not shown.
        </p>
      )}

      <BoardProvider value={board}>
        <Board ref={boardRef} layout={layout} />
      </BoardProvider>
      <p className="sr-only" aria-live="polite">
        {said}
      </p>

      {addSheet}

      <section className="max-w-3xl text-xs leading-relaxed text-muted">
        <p>
          Jupiter liquidation prices are computed from the position and custody accounts (borrow fee projected to now), read for up to 7 wallets per
          request. Phoenix liquidation prices come from Phoenix&apos;s trader state, read one wallet per second. Distance = how far the mark must move
          against the position. Rows refresh every {POSITIONS_MS / 1000} s while this tab is visible; marks every 5 s.
        </p>
        {!manager && <div className="mt-2"><RpcSettingsButton wallets={addresses.length} compact /></div>}
      </section>
    </div>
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
