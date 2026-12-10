"use client";
// Combined cockpit: Jupiter Perps + Phoenix positions of EVERY watched wallet in one view, tagged by wallet, with a
// wallet filter, totals, one what-if slider across all wallets and alerts that cover all of them.
// Layout (Waterline, SPEC §8.2): this component keeps the data loading and provides it as BoardData; the page is a
// <Board> of cards dealt by the role preset (components/board, components/cards). Positions are one card per venue
// (sorted by risk, each row carrying its wallet chip in the combined view); per-wallet controls are in the Wallet
// card; the full wallet manager is on /wallets. Method text lives on /method (the cards link there).
// Data: lib/multi/loader.ts (batched Jupiter reads, queued Phoenix reads, per-wallet load/error), refreshed every
// 20 s while the tab is visible; Jupiter marks every 5 s (shared live source), maps every 5 min.
// Acting: signing is offered only for positions owned by the adapter's current account (AddCollateralSheet keeps
// its own owner check, guard and simulation gate). "Mine" wallets get "Switch to <label> in <extension>" and the
// flow continues when the adapter reports that account. Watch-only wallets connect from the header.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import dynamic from "next/dynamic";
import { useWallet } from "@solana/wallet-adapter-react";
import { useMultiWallet, POSITIONS_MS } from "@/lib/hooks/useMultiWallet";
import { useLending } from "@/lib/hooks/useLending";
import { useGmtrade } from "@/lib/hooks/useGmtrade";
import { gmtradeRows, gmtradeWatched, gmtradeWhatIf } from "@/lib/gmtrade/rows";
import { useHyperliquid } from "@/lib/hooks/useHyperliquid";
import { useEvmWallet } from "@/lib/hooks/useEvmWallet";
import type { HyperliquidAction } from "../collateral/HyperliquidActionSheet";
import { explorerUrl, hyperliquidRows, hyperliquidSummary, hyperliquidWatched } from "@/lib/hyperliquid/rows";
import { chainOf, evmOnly, solanaOnly } from "@/lib/address";
import type { CardId } from "@/lib/layout/presets";
import { byLendingRisk, closestLending, lendingCardState, lendingRisk, lendingRows, lendingWatched, type LendingRow } from "@/lib/lending/rows";
import { PROTOCOL_NAME, positionPair } from "@/lib/lending/labels";
import type { LendingProtocol } from "@/lib/data/lendingSchema";
import { usePolling } from "@/lib/hooks/usePolling";
import { useWatchlist } from "@/lib/hooks/useWatchlist";
import { useMine } from "@/lib/hooks/useMine";
import { LIVE_MARKS_MS, SLOW_MARKS_MS, useLiveMarks } from "@/lib/hooks/useLiveMarks";
import { MARKETS, type MarketSymbol } from "@kroklabs/core/jupiter/constants";
import type { CustodySymbol } from "@kroklabs/core/jupiter/constants";
import { fetchMapIndex, fetchMarketMap } from "@/lib/data/fetchMap";
import { usableMaps } from "@/lib/data/freshness";
import { measuredRates } from "@kroklabs/core/risk-core/carryWindow";
import type { CumSample } from "@kroklabs/core/risk-core/jupiterCarry";
import { byRisk, mergeWallets, ownerOf, totals, venueIdOf, type CockpitRow } from "@/lib/multi/merge";
import { venueStale, walletSummary } from "@/lib/multi/loader";
import { accessFor, nextStep, viaFor } from "@/lib/watchlist/access";
import type { WalletSummary, WalletTag } from "@/lib/watchlist/types";
import { SUPPORTED_COLLATERAL } from "@/lib/tx/flow";
import { fmtPct, fmtPrice, shortAddr } from "@/lib/format";
import AddCollateralSheet from "../collateral/AddCollateralSheet";
import type { JupiterAction } from "../collateral/JupiterActionTabs";
// The Kamino / marginfi sheets (builder, guard, math) are fetched only when a user opens one.
const KaminoActionSheet = dynamic(() => import("../collateral/KaminoActionSheet"), { ssr: false });
const MarginfiActionSheet = dynamic(() => import("../collateral/MarginfiActionSheet"), { ssr: false });
// Reduce (close part of a Jupiter position): builder, guard and sheet fetched only when opened.
const ReduceSheet = dynamic(() => import("../collateral/ReduceSheet"), { ssr: false });
// Hyperliquid add margin / reduce: signer, guard and sheet fetched only when opened (docs/hyperliquid-actions.md).
const HyperliquidActionSheet = dynamic(() => import("../collateral/HyperliquidActionSheet"), { ssr: false });
// Phones get a focused view of /w/<wallet> instead of the board (lib/layout/phone.ts); fetched only there.
const PhoneView = dynamic(() => import("../phone/PhoneView"), { ssr: false, loading: () => <PhoneLoading /> });
import Board from "@/components/board/Board";
import PresetSwitch from "@/components/board/PresetSwitch";
import TrustBar from "@/components/board/TrustBar";
import { BoardProvider, type BoardData } from "@/components/board/context";
import { useBoardLayout } from "@/components/board/useBoardLayout";
import { incompleteNote, venueCard } from "@/lib/multi/venueState";
import AlertRunner, { type AlertRow } from "@/components/alerts/AlertRunner";
import WatchlistPanel from "@/components/watchlist/WatchlistPanel";
import { AccessBadge, WalletDot, walletName } from "@/components/watchlist/WalletChip";
import ConnectButton from "@/components/wallet/ConnectButton";
import AddressInput from "@/components/wallet/AddressInput";
import { Connections, SwitchPrompt } from "@/components/wallet/WalletPrompts";
import { useExtensionSwitch } from "@/components/wallet/useExtensionSwitch";
import { RpcSettingsButton, useCustomRpc } from "@/components/settings/RpcSettings";
import { useCopy } from "@/components/ui/hooks";
import { riskLevel } from "@/components/ui/risk";
import { Alert, Bell, Check, Copy, External, Plus, Spinner, Swap } from "@/components/ui/icons";
import { addLabel, lendLabel } from "@/components/cards/ClosestCard";
import { highlightCard, isPositionId, parseAlertParams, resolveAlertFocus, venueOfPosition, venueRead, type AlertParams } from "@/lib/alerts/deeplink";
import { CARD_LINKS, PRESETS } from "@/lib/layout/presets";
import { isReducedMotion } from "@/lib/ui/motion";
import { Button, ButtonLink } from "@/components/ui/Button";
import { Tile } from "@/components/ui/primitives";
import { usePhoneView } from "@/lib/hooks/usePhoneView";
import type { PhoneAlert } from "@/components/phone/PhoneView";
import { trackWallets } from "@/lib/metrics/client";
import { ASK_ACT_EVENT, publishAskContext, type AskActOpen } from "@/lib/ask/bus";
import { useDeRisk } from "@/lib/derisk/useDeRisk";
import type { Prefill } from "@/lib/derisk/target";
import type { WalletVenue } from "@/lib/metrics/shared";

const EMPTY = {};
const VENUE_LABEL = { jupiter: "Jupiter", phoenix: "Phoenix", gmtrade: "GMTrade", hyperliquid: "Hyperliquid" } as const;
const VENUE_FULL = { jupiter: "Jupiter Perps", phoenix: "Phoenix", gmtrade: "GMTrade", hyperliquid: "Hyperliquid", lending: "Lending" } as const;
/** Cards of the Solana venues (and the what-if slider, which models them only): left off the board when no Solana
 *  wallet is on screen (UI rule: hide what does not apply). */
const SOLANA_CARDS: ReadonlySet<CardId> = new Set<CardId>(["whatif", "jup", "phx", "gmt", "borrow", "collateral"]);
const SOL_ONLY: MarketSymbol[] = ["SOL"];
/** A Hyperliquid position's row id ("<wallet>|hl:<market>"). */
const isHl = (id: string) => venueIdOf(id).startsWith("hl:");
const NO_MARKETS: MarketSymbol[] = [];

export default function Cockpit({ initial = null, manager = false, waitlistEnabled = false }: { initial?: string | null; /** /wallets: show the full wallet manager above the board. */ manager?: boolean; /** Pro-alerts waitlist storage is configured (read on the server). */ waitlistEnabled?: boolean }) {
  const watchlist = useWatchlist();
  const mine = useMine();
  const { publicKey, connected } = useWallet();
  const ext = useExtensionSwitch();
  const active = connected ? publicKey?.toBase58() ?? null : null;

  // Deep link /w/<address>: the wallet is shown and selected. Looking at a wallet (an example link, a pasted
  // address, a link from an alert) does NOT put it into the watchlist: only "Add to watchlist" does.
  const [filter, setFilter] = useState<string | "all">(initial ?? "all");
  useEffect(() => {
    if (initial) setFilter(initial);
  }, [initial]);
  const viewingUnwatched = !!initial && watchlist.loaded && !watchlist.has(initial);
  // A removed wallet stops being the filter.
  useEffect(() => {
    if (filter !== "all" && watchlist.loaded && !watchlist.has(filter) && filter !== initial) setFilter("all");
  }, [filter, watchlist, initial]);

  const wallets = watchlist.wallets;
  const addresses = useMemo(() => {
    const a = wallets.map((w) => w.address);
    return initial && !a.includes(initial) ? [initial, ...a] : a;
  }, [wallets, initial]);
  // Solana venues read only Solana addresses; Hyperliquid only EVM ones (lib/address.ts).
  const solAddresses = useMemo(() => solanaOnly(addresses), [addresses]);
  const evmAddresses = useMemo(() => evmOnly(addresses), [addresses]);
  const multi = useMultiWallet(solAddresses, watchlist.loaded);
  // Per-wallet lending positions (Kamino, marginfi, Jupiter Lend): same 20 s cadence, visible tab only.
  const lend = useLending(solAddresses, watchlist.loaded);
  // Per-wallet GMTrade positions (docs/gmtrade.md): same cadence; merged into the perps rows below.
  const gmt = useGmtrade(solAddresses, watchlist.loaded);
  // Per-wallet Hyperliquid positions (docs/hyperliquid.md): same cadence, loaded only when an EVM wallet is watched.
  const hl = useHyperliquid(evmAddresses, watchlist.loaded);
  // The EVM wallet (Hyperliquid accounts): discovered only when an EVM wallet is on screen; never connected by itself.
  const evm = useEvmWallet(evmAddresses.length > 0);
  const activeEvm = evm.active?.address ?? null;
  // A clock for venue staleness ("stale · 7 h") and ages; ticks every 15 s (below).
  const [clock, setClock] = useState(() => Date.now());

  // Live marks: one shared 5 s source for the tab (header ticker, cockpit, maps); held during view transitions.
  // (subscribed further down, once the markets with open positions are known)
  const index = usePolling(`index`, (signal) => fetchMapIndex(signal), 300_000);

  const tags = useMemo(() => {
    const out: Record<string, WalletTag> = {};
    for (const a of addresses) {
      const w = wallets.find((x) => x.address === a);
      // An EVM account is active when the EVM wallet exposes it; a Solana one when the wallet adapter does.
      const evmA = chainOf(a) === "evm";
      const act = evmA ? activeEvm : active;
      out[a] = { address: a, label: w?.label, color: w?.color ?? "#9aa5b8", access: accessFor(a, act, mine), via: viaFor(a, act, evmA ? evm.active?.name : ext.activeVia, mine) };
    }
    return out;
  }, [addresses, wallets, active, mine, ext.activeVia, activeEvm, evm.active?.name]);

  const jupMarkets = useMemo(() => {
    const s = new Set<string>();
    for (const a of addresses) for (const p of multi.state[a]?.jup.data?.positions ?? []) s.add(p.market);
    return [...s].sort();
  }, [addresses, multi.state]);
  // Live marks: the shared source (lib/hooks/useLiveMarks.ts). Markets with open Jupiter positions tick every 5 s;
  // SOL is read slowly for the market cards; nothing is read while the watchlist is empty. Held during re-deals.
  const liveMarkets = useMemo(() => jupMarkets.filter((m): m is MarketSymbol => (MARKETS as string[]).includes(m)), [jupMarkets]);
  useLiveMarks(addresses.length ? SOL_ONLY : NO_MARKETS, SLOW_MARKS_MS);
  const live = useLiveMarks(liveMarkets, LIVE_MARKS_MS);
  const marks = useMemo(() => ({ data: live.updatedAt ? live.data : undefined, // "unavailable" only when every market with open positions was tried and none answered
      error: liveMarkets.length && liveMarkets.every((m) => live.triedAt[m] !== undefined && live.data[m] === undefined) ? "Jupiter mark prices unavailable" : undefined }), [live, liveMarkets]);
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
  const perps = useMemo(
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
  // GMTrade rows join the perps rows (closest, totals, summary, what-if and alerts all read this one list).
  const all = useMemo(() => {
    const rows = [...perps.rows], whatIf = [...perps.whatIf], wtags = { ...perps.tags };
    for (const a of solAddresses) {
      rows.push(...gmtradeRows(a, gmt.state[a], clock, tags[a]));
      for (const p of gmtradeWhatIf(a, gmt.state[a]?.data)) {
        whatIf.push(p);
        wtags[p.id] = tags[a];
      }
    }
    // Hyperliquid rows join the same list (no what-if: the slider models Solana venues only).
    for (const a of evmAddresses) rows.push(...hyperliquidRows(a, hl.state[a], clock, tags[a]));
    rows.sort(byRisk);
    return { rows, whatIf, tags: wtags };
  }, [perps, solAddresses, evmAddresses, gmt.state, hl.state, clock, tags]);
  const rowsBy = useMemo(() => {
    const m = new Map<string, CockpitRow[]>();
    for (const r of all.rows) (m.get(r.owner) ?? m.set(r.owner, []).get(r.owner)!).push(r);
    return m;
  }, [all.rows]);
  // Lending rows of every wallet (closest first); a wallet whose lending reads keep failing shows them as Unknown.
  const lendAll = useMemo(() => {
    const out: LendingRow[] = [];
    for (const a of solAddresses) out.push(...lendingRows(a, lend.state[a], clock, tags[a]));
    return out.sort(byLendingRisk);
  }, [solAddresses, lend.state, tags, clock]);
  // Usage counts (lib/metrics): each wallet shown and the venues it has positions on, once per page load, after the
  // first reads settle. The server keeps only a weekly-salted hash of the address in a HyperLogLog.
  const walletVenues = useMemo(
    () =>
      addresses
        .filter((a) => chainOf(a) !== null)
        .map((a) => {
          const v = new Set<WalletVenue>();
          for (const r of rowsBy.get(a) ?? []) v.add(r.venue);
          for (const r of lendAll) if (r.owner === a) v.add(r.protocol);
          return `${a}:${[...v].sort().join(",")}`;
        })
        .join(" "),
    [addresses, rowsBy, lendAll],
  );
  useEffect(() => {
    if (!walletVenues) return;
    const t = setTimeout(() => trackWallets(walletVenues.split(" ").map((s) => {
      const [a, v] = s.split(":");
      return { a, v: v ? (v.split(",") as WalletVenue[]) : [] };
    })), 5000);
    return () => clearTimeout(t);
  }, [walletVenues]);
  const summaries = useMemo(() => {
    const out: Record<string, WalletSummary> = {};
    for (const a of addresses) {
      if (chainOf(a) === "evm") {
        out[a] = hyperliquidSummary(hl.state[a], rowsBy.get(a) ?? [], clock);
        continue;
      }
      const s = walletSummary(multi.state[a] ?? { jup: {}, phx: {} }, rowsBy.get(a) ?? []);
      // The wallet's borrow positions count as positions; the closest distance covers both (SOL distance for lending).
      const lr = lendAll.filter((r) => r.owner === a);
      const lc = closestLending(lr);
      out[a] = {
        ...s,
        positions: s.positions === undefined ? (lr.length ? lr.length : undefined) : s.positions + lr.length,
        closest: lc && (s.closest === null || s.closest === undefined || lendingRisk(lc)!.value < s.closest) ? lendingRisk(lc)!.value : s.closest,
        unknown: (s.unknown ?? 0) + lr.filter((r) => r.state === "unknown").length,
      };
    }
    return out;
  }, [addresses, multi.state, hl.state, rowsBy, lendAll, clock]);

  const only = filter === "all" ? null : filter;
  const rows = useMemo(() => (only ? all.rows.filter((r) => r.owner === only) : all.rows), [all.rows, only]);
  const whatIf = useMemo(() => (only ? all.whatIf.filter((p) => ownerOf(p.id) === only) : all.whatIf), [all.whatIf, only]);
  const t = useMemo(() => totals(rows), [rows]);
  const lendRows = useMemo(() => (only ? lendAll.filter((r) => r.owner === only) : lendAll), [lendAll, only]);
  const shown = only ? [only] : addresses;
  const anyData = shown.some((a) => summaries[a]?.positions !== undefined);
  const loadingFirst = rows.length === 0 && !anyData && shown.some((a) => summaries[a]?.load !== "error");
  // Fail closed: unknown rows are never "safe"; with any unknown row a Safe headline becomes Unknown.
  // The headline is the closest of perps (mark distance) and lending (SOL distance); unknown rows of either count.
  const lc = closestLending(lendRows);
  // A borrow position binds by its SOL move, or by its health buffer when SOL does not trigger it (a hedged loop in
  // Danger must not sit under a Safe headline).
  const lendingFirst = lc && (!t.closest || lendingRisk(lc)!.value < (t.closest.distance ?? Infinity)) ? lc : null;
  const knownLevel = lendingFirst ? riskLevel(lendingFirst.state, lendingRisk(lendingFirst)!.value) : t.closest ? riskLevel(t.closest.state, t.closest.distance) : undefined;
  const unknownAll = t.unknown + lendRows.filter((r) => r.state === "unknown").length;
  const closestLevel = unknownAll > 0 && (!knownLevel || knownLevel === "safe") ? "unknown" : knownLevel;

  // In-tab alerts are checked here, headless (AlertRunner), for the all-wallets scope and every wallet's own scope
  // at once: they do not depend on the selected wallet or on any card being on the board.
  const alertRows = useMemo<AlertRow[]>(
    () => [
      ...all.rows.map((r) =>
        // GMTrade: labelled unverified; its distance counts even while the row is held at Unknown for being unverified.
        r.venue === "gmtrade"
          ? { ...gmtradeWatched(r), owner: r.owner, walletName: r.wallet ? walletName(r.wallet) : undefined }
          : r.venue === "hyperliquid"
          ? { ...hyperliquidWatched(r), owner: r.owner, walletName: r.wallet ? walletName(r.wallet) : undefined }
          : {
              id: r.id,
              owner: r.owner,
              walletName: r.wallet ? walletName(r.wallet) : undefined,
              label: `${r.venue === "jupiter" ? "Jupiter" : "Phoenix"} ${r.market} ${r.side}`,
              distance: r.state === "unknown" ? null : r.distance, // unknown keeps the alert state, never "recovered"
              liquidated: r.state === "liquidated",
            },
      ),
      // Borrow positions: the SOL distance where a SOL price triggers them, "liquidated" when past the threshold.
      ...lendAll.map((r) => ({ ...lendingWatched(r), owner: r.owner, walletName: r.wallet ? walletName(r.wallet) : undefined })),
    ],
    [all.rows, lendAll],
  );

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

  // Add collateral or reduce (Jupiter, chain data only), for any wallet; the sheet decides who can sign. One sheet is
  // open at a time; its tabs switch between the two actions.
  const [addId, setAddId] = useState<string | null>(null);
  const [jupAction, setJupAction] = useState<JupiterAction>("add");
  // Hyperliquid rows ("hl:" ids) open their own sheet: add margin or reduce, signed in the owner's EVM wallet.
  const [hlSheet, setHlSheet] = useState<{ id: string; action: HyperliquidAction } | null>(null);
  const openAdd = useCallback((id: string) => (isHl(id) ? setHlSheet({ id, action: "add" }) : (setJupAction("add"), setAddId(id))), []);
  const openReduce = useCallback((id: string) => (isHl(id) ? setHlSheet({ id, action: "reduce" }) : (setJupAction("reduce"), setAddId(id))), []);
  // A de-risk line's amount for the sheet its option opens (lib/derisk/lines.ts). The option's click stores it and then
  // calls the same opener as the row's own button; the plain buttons open the sheets empty. Dropped once no sheet is open.
  const [init, setInit] = useState<{ id: string; p: Prefill } | null>(null);
  const initFor = (id: string | null | undefined) => (init && id && init.id === id ? init.p : null);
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
      // Hyperliquid: any open position with a mark (the sheet re-reads it and decides what can be signed).
      if (isHl(r.id)) return all.rows.some((x) => x.id === r.id && x.markPrice !== null);
      const f = findJup(r.id);
      const cc = f && f.w.custodies[f.p.collateral];
      return !!(f?.p.core && cc && SUPPORTED_COLLATERAL[cc.mint] && marks.data?.[f.p.market]);
    },
    [findJup, marks.data, all.rows],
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
  const jupInit = initFor(addId);
  const sheetProps = sheet
    ? {
        owner: sheet.owner,
        position: sheet.p,
        custody: sheet.custody,
        collateralCustody: sheet.collateralCustody,
        mark: sheet.mark,
        collateralPrice: sheet.collateralPrice,
        ownerTag: tags[sheet.owner],
        onSwitchWallet: stepFor(sheet.owner) === "switch-wallet" && tags[sheet.owner]?.via ? () => void ext.use(tags[sheet!.owner].via!) : undefined,
        onClose: () => setAddId(null),
        onDone: () => multi.refreshOne(sheet!.owner),
        onAction: setJupAction,
        initialAmount: jupInit?.to === "jupiter" && jupInit.action === "add" ? jupInit.text : undefined,
        initialPct: jupInit?.to === "jupiter" && jupInit.action === "reduce" ? jupInit.pct : undefined,
      }
    : null;
  const addSheet = sheetProps ? (
    jupAction === "reduce" ? <ReduceSheet key={`r:${sheetProps.position.pubkey}`} {...sheetProps} /> : <AddCollateralSheet key={`a:${sheetProps.position.pubkey}`} {...sheetProps} />
  ) : null;

  // The open Hyperliquid sheet keeps the row it was opened with if a refresh drops it (closed in full, a failed read).
  const lastHl = useRef<CockpitRow | null>(null);
  const hlRow = hlSheet ? all.rows.find((r) => r.id === hlSheet.id) ?? (lastHl.current?.id === hlSheet.id ? lastHl.current : null) : null;
  lastHl.current = hlRow;
  const hlInit = initFor(hlRow?.id);
  const hlSheetEl =
    hlSheet && hlRow ? (
      <HyperliquidActionSheet
        key={hlRow.id}
        row={hlRow}
        action={hlSheet.action}
        initial={hlInit?.to === "hyperliquid" && hlInit.action === hlSheet.action ? hlInit.value : undefined}
        onAction={(a) => setHlSheet({ id: hlRow.id, action: a })}
        ownerTag={tags[hlRow.owner]}
        onClose={() => setHlSheet(null)}
        onDone={() => hl.retry(hlRow.owner)}
      />
    ) : null;

  // Kamino / marginfi repay / add collateral (any wallet; the sheet decides who can sign). The open sheet keeps the row
  // it was opened with if a refresh drops it (repaid in full, or a failed read) while the wallet is open or a tx is
  // tracked. marginfi rows are read for the main group only (packages/core/src/lending/wallet.ts), the only group the sheet acts on.
  const [kamId, setKamId] = useState<string | null>(null);
  const canActLending = useCallback((r: LendingRow) => r.protocol === "kamino" || r.protocol === "marginfi", []);
  const lastKam = useRef<LendingRow | null>(null);
  const kamRow = kamId ? lendAll.find((r) => r.rowId === kamId) ?? (lastKam.current?.rowId === kamId ? lastKam.current : null) : null;
  lastKam.current = kamRow;
  const LendSheet = kamRow?.protocol === "marginfi" ? MarginfiActionSheet : KaminoActionSheet;
  const kamInit = initFor(kamRow?.rowId);
  const kamSheet = kamRow ? (
    <LendSheet
      key={kamRow.rowId}
      row={kamRow}
      ownerTag={tags[kamRow.owner]}
      onSwitchWallet={stepFor(kamRow.owner) === "switch-wallet" && tags[kamRow.owner]?.via ? () => void ext.use(tags[kamRow.owner].via!) : undefined}
      initial={kamInit?.to === "lending" ? { kind: kamInit.kind, reserve: kamInit.reserve, text: kamInit.text } : undefined}
      onClose={() => setKamId(null)}
      onDone={() => lend.retry(kamRow.owner)}
    />
  ) : null;

  // De-risk lines (lib/derisk/lines.ts): per row closer than the target, what each action takes to get back to it. An
  // option opens the row's own sheet with that amount filled in; the sheet re-reads, simulates and asks to sign as always.
  const derisk = useDeRisk({ rows: all.rows, lending: lendAll, multi: multi.state, hl: hl.state, marks: marks.data, canAdd, canActLending, clock });
  useEffect(() => {
    if (!addId && !hlSheet && !kamId) setInit(null);
  }, [addId, hlSheet, kamId]);
  const deriskProps = useMemo(
    () => ({ lines: derisk.lines, choice: derisk.choice, onChoice: derisk.setChoice, prefill: (id: string, p: Prefill) => setInit({ id, p }) }),
    [derisk.lines, derisk.choice, derisk.setChoice],
  );

  // Alert -> action: /w/<wallet>?pos=<position>&act=add (the link in a Telegram alert, lib/alerts/deeplink.ts).
  // The position is scrolled to and highlighted and a banner offers the add-collateral PREVIEW behind a button.
  // Nothing opens by itself: the sheet is opened only by a click, as everywhere else on this page.
  const [alertParams, setAlertParams] = useState<AlertParams>({ pos: null, add: false });
  useEffect(() => {
    if (initial) setAlertParams(parseAlertParams(window.location.search));
  }, [initial]);
  const alertFocus = useMemo(() => {
    if (!initial || !alertParams.pos || venueOfPosition(alertParams.pos) === "lending") return null;
    // The verdict waits for the linked position's own venue (the other venue answering first says nothing about it).
    const st = multi.state[initial];
    const v = venueOfPosition(alertParams.pos);
    const own = venueRead(v === "gmtrade" ? gmt.state[initial] : v === "hyperliquid" ? hl.state[initial] : st ? (v === "jupiter" ? st.jup : st.phx) : undefined);
    return resolveAlertFocus(alertParams, initial, all.rows, own, canAdd);
  }, [initial, alertParams, all.rows, multi.state, gmt.state, hl.state, canAdd]);
  // A borrow position's alert (kamino: / marginfi: / jlend:): the same verdict, against the wallet's lending read.
  const lendFocus = useMemo(() => {
    if (!initial || !alertParams.pos || venueOfPosition(alertParams.pos) !== "lending") return null;
    const rowsById = lendAll.filter((r) => r.owner === initial).map((r) => ({ ...r, id: r.rowId }));
    // The position's own protocol failing for this wallet is "could not be read", never "closed".
    const st = lend.state[initial];
    const vr = venueRead(st);
    const protocol = alertParams.pos.slice(0, alertParams.pos.indexOf(":")) as LendingProtocol;
    return resolveAlertFocus(alertParams, initial, rowsById, { settled: vr.settled, failed: vr.failed || (vr.settled && !!st?.data?.failed[protocol]) }, canActLending);
  }, [initial, alertParams, lendAll, lend.state, canActLending]);
  const focusedId = alertFocus?.row?.id ?? lendFocus?.row?.id ?? null;
  const dismissAlert = useCallback(() => {
    setAlertParams({ pos: null, add: false });
    // Drop ?pos=&act= from the address bar too, so a reload does not bring the banner back.
    try {
      window.history.replaceState(window.history.state, "", window.location.pathname);
    } catch {}
  }, []);

  // ---- board ------------------------------------------------------------------------------------------------------
  const { preset, layout, visible, more, reveal, hydrated, ref: boardRef, change: changePreset, focusCard, said } = useBoardLayout();
  // The card that holds the alerted position's row, if this board has one. Only then is the row "highlighted below":
  // the card is dealt if it was still in the phone list, then the row is brought into view. On a board without that
  // card (Borrower, or a layout without it) the banner says so and offers the board that has it.
  const focusCardId = alertFocus?.row ? highlightCard(layout.order, alertFocus.row.venue) : lendFocus?.row ? highlightCard(layout.order, "lending") : null;
  useEffect(() => {
    if (!focusedId || !focusCardId || !hydrated) return;
    // Once the cards above have settled (deal-in, charts): show the card and scroll to the row.
    const id = setTimeout(() => {
      focusCard(focusCardId);
      requestAnimationFrame(() => document.querySelector(`[data-position="${CSS.escape(focusedId)}"]`)?.scrollIntoView({ behavior: isReducedMotion() ? "auto" : "smooth", block: "center" }));
    }, 1200);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusedId, focusCardId, hydrated]);
  // Shared card link: /w/<wallet>?card=liquidations deals the opt-in card (from "More cards") and scrolls to it. The
  // link opens the board, not the phone view, because the card lives on the board.
  const [cardLink, setCardLink] = useState<CardId | null>(null);
  useEffect(() => {
    if (!initial) return;
    const c = new URLSearchParams(window.location.search).get("card");
    if (c && CARD_LINKS[c]) setCardLink(CARD_LINKS[c]);
  }, [initial]);
  useEffect(() => {
    if (!cardLink || !hydrated) return;
    const id = setTimeout(() => focusCard(cardLink), 600);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cardLink, hydrated]);
  // Phone view (/w/<wallet> only): after hydration, on a phone, unless this device chose the full board.
  // Before that (server HTML, hydration) phone widths hide the desktop head and board skeleton in CSS and show the
  // phone's one loading line, so a phone never flashes the board first.
  const phoneView = usePhoneView();
  const onWalletPage = !!initial && !manager;
  const showPhone = onWalletPage && hydrated && phoneView.phone && phoneView.choice === "phone" && !cardLink;
  const phonePending = onWalletPage && !hydrated;
  const customRpc = useCustomRpc() !== null;
  const sel = only ? tags[only] : null;
  // Ask Krok's page context (lib/ask/bus.ts): the wallet of /w/<wallet> (Solana or Hyperliquid) and its Kamino rows. Nothing is
  // sent anywhere from here; the Ask panel sends it only when "Use this wallet" is ticked for a question.
  const askWallet = onWalletPage && sel && chainOf(sel.address) !== null ? sel.address : null;
  const askKamino = useMemo(
    () => (askWallet ? lendAll.filter((r) => r.owner === askWallet && r.protocol === "kamino").map((r) => ({ rowId: r.rowId, account: r.account, pair: positionPair(r) })) : []),
    [askWallet, lendAll],
  );
  useEffect(() => publishAskContext(askWallet ? { page: "w", wallet: askWallet, kamino: askKamino } : null), [askWallet, askKamino]);
  useEffect(() => () => publishAskContext(null), []);
  // An Ask answer's action button (components/ask/AskActions.tsx): the same as arriving from an alert link. The row is
  // highlighted and the banner offers its sheet behind a button; nothing opens by itself (lib/alerts/deeplink.ts).
  useEffect(() => {
    const on = (e: Event) => {
      const { rowId } = (e as CustomEvent<AskActOpen>).detail ?? {};
      const bar = rowId?.indexOf("|") ?? -1;
      if (!initial || bar < 0 || rowId!.slice(0, bar) !== initial) return;
      const pos = rowId!.slice(bar + 1);
      if (isPositionId(pos)) setAlertParams({ pos, add: true, via: "ask" });
    };
    window.addEventListener(ASK_ACT_EVENT, on);
    return () => window.removeEventListener(ASK_ACT_EVENT, on);
  }, [initial]);
  const [copied, copy] = useCopy();
  // A clock for ages ("stale · 7 h", "read 40 s ago") and for a failed venue turning stale after 60 s: the loader
  // state does not change while reads keep failing, so the venue state is recomputed every 15 s as well.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => {
      const t = Date.now();
      setNow(t);
      setClock(t);
    }, 15_000);
    return () => clearInterval(id);
  }, []);
  const shownKey = shown.join(",");
  const shownSol = useMemo(() => solanaOnly(shown), [shownKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const shownEvm = useMemo(() => evmOnly(shown), [shownKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const venues = useMemo(
    () => ({
      jupiter: venueCard(shownSol.map((a) => multi.state[a]?.jup ?? {}), Math.max(now, Date.now())),
      phoenix: venueCard(shownSol.map((a) => multi.state[a]?.phx ?? {}), Math.max(now, Date.now())),
      gmtrade: venueCard(shownSol.map((a) => gmt.state[a] ?? {}), Math.max(now, Date.now())),
      hyperliquid: venueCard(shownEvm.map((a) => hl.state[a] ?? {}), Math.max(now, Date.now())),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [shownSol, shownEvm, multi.state, gmt.state, hl.state, now],
  );
  const lendState = useMemo(
    () => lendingCardState(shownSol.map((a) => lend.state[a] ?? {}), Math.max(now, Date.now())),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [shownKey, lend.state, now],
  );
  // What the closest / summary views may be missing: perps venues and lending protocols that could not be read.
  const incomplete = useMemo(() => {
    // Only the venues read for the wallets on screen (a Solana venue says nothing about an EVM wallet, and vice versa).
    const perps = incompleteNote({
      jupiter: shownSol.length ? venues.jupiter : { state: "ready" },
      phoenix: shownSol.length ? venues.phoenix : { state: "ready" },
      gmtrade: shownSol.length ? venues.gmtrade : undefined,
      hyperliquid: shownEvm.length ? venues.hyperliquid : undefined,
    });
    if (!lendState.problem) return perps;
    return perps ? `${perps.replace(/\.$/, "")} · ${lendState.problem}.` : `May be missing positions. ${lendState.problem}.`;
  }, [venues, lendState.problem, shownSol.length, shownEvm.length]);
  // Fail closed: when some wallet's venue could not be read, the headline is never Safe.
  // Fail closed: wallets whose lending positions are still being listed never let the headline read Safe either.
  const headlineLevel = (incomplete || lendState.pending > 0) && (!closestLevel || closestLevel === "safe") ? (rows.length || lendRows.length ? "unknown" : undefined) : closestLevel;
  const [alertsFor, setAlertsFor] = useState<string | null>(null);
  const openAlerts = useCallback(
    (a: string | null) => {
      setAlertsFor(a);
      if (!a) return;
      // The wallet's alert settings open inside the Wallet groups card; on a board without it, in the Alerts card.
      if (layout.order.includes("wallets")) requestAnimationFrame(() => focusCard("wallets"));
      else {
        setFilter(a);
        requestAnimationFrame(() => focusCard("alerts"));
      }
    },
    [layout.order, focusCard],
  );
  const retryAll = useCallback(() => (shownSol.forEach((a) => (multi.retry(a), gmt.retry(a))), shownEvm.forEach((a) => hl.retry(a))), [shownSol, shownEvm, multi.retry, gmt.retry, hl.retry]);
  const retryLending = useCallback(() => shownSol.forEach((a) => lend.retry(a)), [shownSol, lend.retry]);
  const retryOne = useCallback((a: string) => (chainOf(a) === "evm" ? hl.retry(a) : multi.retry(a)), [hl.retry, multi.retry]);
  const retryEverything = useCallback(() => (retryAll(), retryLending()), [retryAll, retryLending]);
  // The alert link as the phone view needs it: the open row's id, or why it is missing.
  const phoneAlert = useMemo<PhoneAlert | null>(() => {
    if (alertFocus) return { id: alertFocus.row?.id ?? null, missing: alertFocus.missing, venue: VENUE_FULL[venueOfPosition(alertParams.pos!)] };
    if (lendFocus) return { id: lendFocus.row?.rowId ?? null, missing: lendFocus.missing, venue: "Lending" };
    return null;
  }, [alertFocus, lendFocus, alertParams.pos]);
  const lendLoading = lendRows.length === 0 && (lendState.pending > 0 || shownSol.some((a) => !lend.state[a]?.data && !lend.state[a]?.error));
  const depositOnly = shownSol.reduce((s, a) => s + (lend.state[a]?.data?.depositOnly ?? 0), 0);
  const select = useCallback((a: string | "all") => setFilter(a), []);
  const onRowAlert = useCallback((id: string) => openAlerts(ownerOf(id)), [openAlerts]);
  const walletControls = (a: string) => {
    const tag = tags[a];
    if (!tag) return {};
    return {
      action:
        tag.access === "mine" ? (
          <Button size="sm" onClick={() => startSwitch(a)} title={`Ask ${tag.via ?? "the wallet"} to switch to this account`}>
            <Swap size={13} /> Switch to sign
          </Button>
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
    closestLevel: headlineLevel,
    closestLending: lendingFirst,
    lending: { rows: lendRows, state: lendState, loading: lendLoading, depositOnly, calls: lend.lastCalls, retryAll: retryLending },
    loadingFirst,
    venues,
    whatIf,
    whatIfTags: all.tags,
    maps: liveMaps,
    mapsError: maps.error,
    marks: marks.data ?? EMPTY,
    marksError: marks.error,
    incomplete,
    highlight: focusCardId ? focusedId : null,
    connected,
    alertsFor,
    openAlerts,
    waitlistEnabled,
    select,
    addCollateral: openAdd,
    reduce: openReduce,
    canAdd,
    lendingAction: setKamId,
    derisk: deriskProps,
    canActLending,
    onRowAlert,
    retry: retryOne,
    retryAll,
    focusCard,
    walletControls,
  };

  // Hide what does not apply: the Hyperliquid card only with an EVM wallet on screen, the Solana venues' cards only
  // with a Solana wallet on screen, the Pro card only when its waitlist storage is configured.
  const applies = (id: CardId) => (id === "pro" ? waitlistEnabled : id === "hl" ? shownEvm.length > 0 : SOLANA_CARDS.has(id) ? shownSol.length > 0 : true);

  if (watchlist.loaded && addresses.length === 0) return <EmptyWatchlist />;

  return (
    <div className="flex flex-col gap-4" data-phone-pending={phonePending || undefined}>
      {phonePending && (
        <p className="phone-pending min-h-11 items-center gap-2 text-[13px] text-muted">
          <Spinner size={14} /> Reading positions…
        </p>
      )}
      {showPhone ? (
        <PhoneView
          wallet={sel ?? undefined}
          rows={rows}
          lending={lendRows}
          canAdd={canAdd}
          canActLending={canActLending}
          onAdd={openAdd}
          onLend={setKamId}
          onReduce={board.reduce}
          derisk={deriskProps}
          alert={phoneAlert}
          loadingFirst={loadingFirst}
          lendLoading={lendLoading}
          incomplete={incomplete}
          marksError={marks.error}
          onRetry={retryEverything}
          onFullView={() => phoneView.setChoice("full")}
        />
      ) : (
      <>
      <section className="pagehead">
        <div className="min-w-0">
          {sel ? (
            <>
              <h1 className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-2xl font-semibold tracking-tight sm:text-3xl">
                <WalletDot color={sel.color} size={12} />
                <span className={sel.label ? "" : "num"}>{sel.label || shortAddr(sel.address)}</span>
                <AccessBadge access={sel.access} via={sel.via} />
              </h1>
              <div className="mt-1.5 flex items-center gap-1 text-[13px] text-muted">
                <span className="num min-w-0 truncate">{sel.address}</span>
                <Button variant="ghost" size="xs" icon className="shrink-0" onClick={() => copy(sel.address)} aria-label="Copy address" title="Copy address">
                  {copied ? <Check size={13} className="text-safe" /> : <Copy size={13} />}
                </Button>
                {chainOf(sel.address) === "evm" ? (
                  <ButtonLink variant="ghost" size="xs" icon className="shrink-0" href={explorerUrl(sel.address)} target="_blank" rel="noreferrer" aria-label="Open in the Hyperliquid explorer" title="Open in the Hyperliquid explorer">
                    <External size={13} />
                  </ButtonLink>
                ) : (
                  <ButtonLink variant="ghost" size="xs" icon className="shrink-0" href={`https://solscan.io/account/${sel.address}`} target="_blank" rel="noreferrer" aria-label="Open in Solscan" title="Open in Solscan">
                    <External size={13} />
                  </ButtonLink>
                )}
              </div>
            </>
          ) : (
            <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">
              All wallets <span className="num ml-1 text-[15px] font-normal text-muted">{addresses.length}</span>
            </h1>
          )}
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {viewingUnwatched && (
            <Button onClick={() => watchlist.add([initial!])} data-testid="add-to-watchlist" title="Keep this wallet in Wallets (stored only in this browser)" aria-label="Watch this wallet">
              <Plus size={14} /> Watch
            </Button>
          )}
          {viewingUnwatched
            ? wallets.length > 0 && (
                <ButtonLink href="/wallets">
                  Wallets ({wallets.length})
                </ButtonLink>
              )
            : sel &&
              addresses.length > 1 && (
                <Button onClick={() => setFilter("all")}>
                  All wallets ({addresses.length})
                </Button>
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
        <p role="alert" className="text-[13px] text-danger">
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
          onRetry={retryOne}
          rpcControl={<RpcSettingsButton wallets={addresses.length} compact />}
          customRpc={customRpc}
          defaultOpen={addresses.length <= 12}
        />
      )}

      {alertFocus && (alertFocus.row || alertFocus.missing) && (
        <div className="wcard-notice" role="status" data-level={alertFocus.row ? riskLevel(alertFocus.row.state, alertFocus.row.distance) : "unknown"} data-testid="alert-focus" data-missing={alertFocus.missing ?? undefined}>
          <Bell size={15} className="lvl-text mt-0.5 shrink-0" />
          <div className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-2">
            {alertFocus.row ? (
              <span>
                <b className="font-semibold">{alertParams.via === "ask" ? "From Ask Krok:" : "From your alert:"}</b> {VENUE_LABEL[alertFocus.row.venue]} {alertFocus.row.market} {alertFocus.row.side} is{" "}
                <span className="num lvl-text font-semibold">{alertFocus.row.state === "liquidated" ? "at or past its liquidation price" : alertFocus.row.distance === null ? "at an unknown distance" : `${fmtPct(alertFocus.row.distance)} from liquidation`}</span>
                {alertFocus.row.liquidationPrice !== null ? <> (liquidates at <span className="num">{fmtPrice(alertFocus.row.liquidationPrice)}</span>)</> : null}.
                {focusCardId ? "" : ` The ${PRESETS[preset].label} board has no positions table for it.`}
              </span>
            ) : alertFocus.missing === "unread" ? (
              <span>
                <b className="font-semibold">{alertParams.via === "ask" ? "From Ask Krok:" : "From your alert:"}</b> {VENUE_FULL[venueOfPosition(alertParams.pos!)]} could not be read. The position may still be open.
              </span>
            ) : (
              <span>
                <b className="font-semibold">{alertParams.via === "ask" ? "From Ask Krok:" : "From your alert:"}</b> that position is no longer open (closed or liquidated).
              </span>
            )}
            <span className="flex items-center gap-1.5">
              {alertFocus.offerAdd && alertFocus.row && (
                <Button variant="primary" size="sm" onClick={() => openAdd(alertFocus.row!.id)}>
                  {addLabel(alertFocus.row.wallet?.access, connected, alertFocus.row.venue).text}
                </Button>
              )}
              {alertFocus.row && !focusCardId && (
                <Button size="sm" onClick={() => changePreset("perps")}>
                  Show the positions table
                </Button>
              )}
              {alertFocus.missing === "unread" && (
                <Button size="sm" onClick={() => initial && (venueOfPosition(alertParams.pos!) === "gmtrade" ? gmt.retry(initial) : venueOfPosition(alertParams.pos!) === "hyperliquid" ? hl.retry(initial) : multi.retry(initial))}>
                  Retry
                </Button>
              )}
              <Button variant="ghost" size="sm" onClick={dismissAlert}>
                Dismiss
              </Button>
            </span>
          </div>
        </div>
      )}

      {lendFocus && (lendFocus.row || lendFocus.missing) && (
        <div className="wcard-notice" role="status" data-level={lendFocus.row ? riskLevel(lendFocus.row.state, lendFocus.row.distance ?? lendFocus.row.buffer) : "unknown"} data-testid="alert-focus" data-missing={lendFocus.missing ?? undefined}>
          <Bell size={15} className="lvl-text mt-0.5 shrink-0" />
          <div className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-2">
            {lendFocus.row ? (
              <span>
                <b className="font-semibold">{alertParams.via === "ask" ? "From Ask Krok:" : "From your alert:"}</b> {PROTOCOL_NAME[lendFocus.row.protocol]} {positionPair(lendFocus.row)} is{" "}
                <span className="num lvl-text font-semibold">
                  {lendFocus.row.trigger === "past" ? "past its liquidation threshold" : lendFocus.row.distance === null ? "not triggered by a SOL move" : `${fmtPct(lendFocus.row.distance)} from liquidation`}
                </span>
                {lendFocus.row.liqPrice !== null ? <> (if SOL {lendFocus.row.trigger === "sol-up" ? "rises" : "falls"} to <span className="num">{fmtPrice(lendFocus.row.liqPrice)}</span>)</> : null}.
                {focusCardId ? "" : ` The ${PRESETS[preset].label} board has no Borrow positions card.`}
              </span>
            ) : lendFocus.missing === "unread" ? (
              <span>
                <b className="font-semibold">{alertParams.via === "ask" ? "From Ask Krok:" : "From your alert:"}</b> the lending protocols could not be read. The position may still be open.
              </span>
            ) : (
              <span>
                <b className="font-semibold">{alertParams.via === "ask" ? "From Ask Krok:" : "From your alert:"}</b> that borrow position is no longer open (repaid, closed or liquidated).
              </span>
            )}
            <span className="flex items-center gap-1.5">
              {lendFocus.offerAdd && lendFocus.row && (
                <Button variant="primary" size="sm" onClick={() => setKamId(lendFocus.row!.rowId)}>
                  {lendLabel(lendFocus.row.wallet?.access)}
                </Button>
              )}
              {lendFocus.row && !focusCardId && (
                <Button size="sm" onClick={() => changePreset("borrower")}>
                  Show Borrow positions
                </Button>
              )}
              {lendFocus.missing === "unread" && (
                <Button size="sm" onClick={() => initial && lend.retry(initial)}>
                  Retry
                </Button>
              )}
              <Button variant="ghost" size="sm" onClick={dismissAlert}>
                Dismiss
              </Button>
            </span>
          </div>
        </div>
      )}

      {marks.error && (
        <Tile as="p" className="flex items-center gap-2 px-3 py-2 text-[13px] text-watch">
          <Alert size={14} /> Jupiter mark prices unavailable: distances are not shown.
        </Tile>
      )}
      </>
      )}

      {/* Headless: alerts run for every scope whatever the board shows (even a layout without the Alerts card). */}
      <AlertRunner rows={alertRows} wallets={addresses} />
      {!showPhone && (
        <>
          <BoardProvider value={board}>
            <Board ref={boardRef} layout={{ ...visible, order: visible.order.filter(applies) }} more={more?.filter(applies)} onReveal={reveal} hydrated={hydrated} />
          </BoardProvider>
          <p className="sr-only" aria-live="polite">
            {said}
          </p>
          {/* A phone that chose the full board can go back to the phone view (the choice is kept per device). */}
          {onWalletPage && hydrated && phoneView.phone && (
            <Button variant="ghost" size="lg" className="self-center" onClick={() => phoneView.setChoice("phone")} data-testid="phone-view-toggle">
              Phone view
            </Button>
          )}
        </>
      )}

      {/* Portal to <body>: any ancestor with transform/filter/backdrop-filter would otherwise clip a fixed sheet. */}
      {addSheet && typeof document !== "undefined" ? createPortal(addSheet, document.body) : null}
      {kamSheet && typeof document !== "undefined" ? createPortal(kamSheet, document.body) : null}
      {hlSheetEl && typeof document !== "undefined" ? createPortal(hlSheetEl, document.body) : null}

    </div>
  );
}

function EmptyWatchlist() {
  return (
    <section className="mx-auto flex max-w-xl flex-col gap-4 py-10" data-state="empty">
      <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">No wallets yet</h1>
      <p className="text-[15px] text-muted">Paste an address or connect a wallet. The list stays in this browser.</p>
      <AddressInput />
    </section>
  );
}

/** While the phone view's code arrives: its one loading line. */
function PhoneLoading() {
  return (
    <p role="status" className="flex min-h-11 items-center gap-2 text-[13px] text-muted">
      <Spinner size={14} /> Reading positions…
    </p>
  );
}
