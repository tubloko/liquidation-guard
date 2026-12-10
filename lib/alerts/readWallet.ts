// Server-side read for the Telegram worker / status: one wallet's positions with distances (Jupiter + Phoenix, and
// GMTrade: packages/core/src/gmtrade/wallet.ts on the server's RPC + GMTrade's keeper prices, labelled unverified) and
// its borrow positions (Kamino, marginfi, Jupiter Lend: the same reader as the cockpit, packages/core/src/lending/wallet.ts, on the
// server's RPC; the SOL distance to each protocol's threshold, "liquidated" when already past it).
// Hyperliquid (an EVM account, lib/address.ts): only Hyperliquid is read for it (lib/hyperliquid/*, its public Info API),
// and the Solana venues are not read for it; a Solana wallet is never sent to Hyperliquid.
// Fail closed: a venue or protocol that cannot be read is reported as an error ("could not read"), never as "no
// positions", and a position whose distance cannot be computed is "unknown", never "safe".
import { readJupiterWalletChain } from "../jupiter/read";
import { fetchMarks } from "../jupiter/prices";
import { fetchPhoenixAccount, PhoenixHttpError } from "../phoenix/client";
import type { PhoenixAccount } from "@kroklabs/core/phoenix/trader";
import { unifyJupiter, unifyPhoenix } from "@kroklabs/core/risk-core/unify";
import { distanceText, type PriceContext, type ReadResult, type Watched } from "./crossing";
import { linesFor, TIER_NAME, tierOf, watchLine } from "./tiers";
import { LENDING_PROTOCOLS } from "../data/lendingSchema";
import { rpcLendingIo } from "../lending/io";
import { lendingRows, lendingWatched } from "../lending/rows";
import { discover, readWallets, type LendingPosition, type LendingWallet } from "@kroklabs/core/lending/wallet";
import { PROTOCOL_NAME } from "../lending/labels";
import { fmtPct, fmtPrice } from "../format";
import { rpcGmtradeIo } from "../gmtrade/io";
import { discover as discoverGmtrade, readWallets as readGmtradeWallets, type GmtradeWallet } from "@kroklabs/core/gmtrade/wallet";
import { gmtradeRows, gmtradeWatched } from "../gmtrade/rows";
import { isEvmAddress } from "../address";
import { httpHlIo, parsePerpDexs } from "../hyperliquid/api";
import { readAccount, type HlWallet } from "@kroklabs/core/hyperliquid/wallet";
import { hyperliquidRows, hyperliquidWatched } from "../hyperliquid/rows";

export interface ReadDeps {
  jupiter: typeof readJupiterWalletChain;
  marks: typeof fetchMarks;
  phoenix: (wallet: string) => Promise<PhoenixAccount | null>;
  /** Borrow positions; left out (tests of the perps path) = not read. */
  lending?: (wallet: string) => Promise<LendingWallet>;
  /** GMTrade positions; left out = not read. */
  gmtrade?: (wallet: string) => Promise<GmtradeWallet>;
  /** Hyperliquid positions of an EVM account; left out = not read (an EVM wallet then reads as an error). */
  hyperliquid?: (wallet: string) => Promise<HlWallet>;
}

/** One account's Hyperliquid positions on the server (the /status command): the HIP-3 dex list, then every dex
 *  (about 12 requests, weight ~42 of Hyperliquid's 1,200 per minute). The scheduled run keeps listings in the store
 *  instead (./hyperliquidBatch.ts). */
export async function readHyperliquidWallet(wallet: string): Promise<HlWallet> {
  const io = httpHlIo({ timeoutMs: LENDING_CALL_TIMEOUT_MS });
  const all = parsePerpDexs(await io.info({ type: "perpDexs" }));
  const r = await readAccount(wallet, io, { allDexes: all, discovery: undefined, discover: true, spot: false }, Date.now());
  return { ...r.wallet, positions: r.wallet.positions.map((p) => ({ ...p, asset: null })) };
}

/** One wallet's GMTrade positions on the server (the /status command): one listing, one account read, one price
 *  request. The scheduled run reads all its wallets in one batch instead (./gmtradeBatch.ts). */
export async function readGmtradeWallet(wallet: string): Promise<GmtradeWallet> {
  const io = rpcGmtradeIo({ timeoutMs: LENDING_CALL_TIMEOUT_MS });
  const d = await discoverGmtrade(wallet, io);
  const w = (await readGmtradeWallets([{ owner: wallet, discovery: d }], io)).wallets[wallet];
  if (w.failed || w.pending) throw new Error(w.failed ? `listing failed (${w.failed})` : "listing rate-limited (next run)");
  return w;
}

/** Time limit of each lending RPC call on the server. */
export const LENDING_CALL_TIMEOUT_MS = 8_000;

/** One wallet's borrow positions on the server: discovery + one batched read (~5 calls, docs/lending-positions.md). */
export async function readLendingWallet(wallet: string): Promise<LendingWallet> {
  const io = rpcLendingIo({ timeoutMs: LENDING_CALL_TIMEOUT_MS });
  const d = await discover(wallet, io);
  return (await readWallets([{ owner: wallet, discovery: d }], io)).wallets[wallet];
}

/** Status line detail of a borrow position: where SOL liquidates it, or why it has no SOL distance. */
export function lendingDetail(p: LendingPosition): string {
  switch (p.trigger) {
    case "sol-down":
    case "sol-up":
      return `liquidated if SOL ${p.trigger === "sol-up" ? "rises" : "falls"} to ${fmtPrice(p.liqPrice)}`;
    case "past":
      return "past its liquidation threshold";
    case "hedged":
      return "no SOL trigger: SOL legs on both sides or debt covered by non-SOL collateral";
    case "no-sol-leg":
      return "no SOL leg";
    case "jlp":
      return "JLP leg, SOL share not modelled";
    default:
      return p.notes[0] ?? "unknown";
  }
}

/** Phoenix answers 404 for a wallet that never traded there: that is "no positions", not an error. */
async function phoenixOrNull(wallet: string): Promise<PhoenixAccount | null> {
  try {
    return await fetchPhoenixAccount(wallet);
  } catch (e) {
    if (e instanceof PhoenixHttpError && e.status === 404) return null;
    throw e;
  }
}

const DEFAULT_DEPS: ReadDeps = { jupiter: readJupiterWalletChain, marks: fetchMarks, phoenix: phoenixOrNull, lending: readLendingWallet, gmtrade: readGmtradeWallet, hyperliquid: readHyperliquidWallet };
/** The production reads, with the borrow / GMTrade / Hyperliquid positions replaced (the worker passes its batched readers). */
export const readDeps = (lending?: ReadDeps["lending"], gmtrade?: ReadDeps["gmtrade"], hyperliquid?: ReadDeps["hyperliquid"]): ReadDeps => ({
  ...DEFAULT_DEPS,
  ...(lending ? { lending } : null),
  ...(gmtrade ? { gmtrade } : null),
  ...(hyperliquid ? { hyperliquid } : null),
});
const why = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 120);

/** An EVM account: Hyperliquid only. Ids "hl:<market>" (the same in the alert link and in the cockpit). */
async function readEvm(wallet: string, deps: ReadDeps): Promise<ReadResult> {
  if (!deps.hyperliquid) return { items: [], errors: ["Hyperliquid: not read"] };
  try {
    const w = await deps.hyperliquid(wallet);
    const items = hyperliquidRows(wallet, { data: w, at: Date.now() }, Date.now()).map((r) => hyperliquidWatched(r, r.venueId));
    return { items, errors: [] };
  } catch (e) {
    return { items: [], errors: [`Hyperliquid: ${why(e)}`] };
  }
}

export async function readWatched(wallet: string, deps: ReadDeps = DEFAULT_DEPS): Promise<ReadResult> {
  if (isEvmAddress(wallet)) return readEvm(wallet, deps);
  const [jup, marks, phx, lend, gmt] = await Promise.allSettled([deps.jupiter(wallet), deps.marks(), deps.phoenix(wallet), deps.lending ? deps.lending(wallet) : Promise.resolve(null), deps.gmtrade ? deps.gmtrade(wallet) : Promise.resolve(null)]);
  const errors: string[] = [];
  const items: Watched[] = [];
  if (jup.status === "rejected") errors.push(`Jupiter Perps: ${why(jup.reason)}`);
  if (phx.status === "rejected") errors.push(`Phoenix: ${why(phx.reason)}`);
  if (gmt.status === "rejected") errors.push(`GMTrade: ${why(gmt.reason)}`);
  if (lend.status === "rejected") errors.push(`Lending (Kamino, marginfi, Jupiter Lend): ${why(lend.reason)}`);
  else if (lend.value) for (const p of LENDING_PROTOCOLS) if (lend.value.failed[p]) errors.push(`${PROTOCOL_NAME[p]}: ${why(lend.value.failed[p])}`);
  const m = marks.status === "fulfilled" ? (marks.value as Record<string, number>) : {};
  for (const p of jup.status === "fulfilled" ? jup.value.positions : []) {
    const u = unifyJupiter(p, m[p.market] ?? null);
    items.push({ id: u.id, label: `Jupiter ${u.market} ${u.side}`, distance: u.distance, liquidated: u.state === "liquidated", unknown: u.state === "unknown", ...priceCtx(u.market, u.markPrice, u.liquidationPrice) });
  }
  for (const p of phx.status === "fulfilled" ? phx.value?.positions ?? [] : []) {
    const u = unifyPhoenix(p, null);
    items.push({ id: u.id, label: `Phoenix ${u.market} ${u.side}`, distance: u.distance, liquidated: u.state === "liquidated", unknown: u.state === "unknown", ...priceCtx(u.market, u.markPrice, u.liquidationPrice) });
  }
  // GMTrade: ids "gmt:<position account>" (the same in the alert link and in the cockpit); labelled unverified.
  if (gmt.status === "fulfilled" && gmt.value)
    for (const r of gmtradeRows(wallet, { data: gmt.value, at: Date.now() }, Date.now()))
      items.push({ ...gmtradeWatched(r, r.venueId), detail: r.state === "liquidated" ? "at or past its liquidation price" : r.liquidationPrice !== null ? `liquidates at ${fmtPrice(r.liquidationPrice)}` : "no liquidation price", ...priceCtx(r.market, r.markPrice, r.liquidationPrice) });
  // Borrow positions, ids as the protocol position ("kamino:<obligation>", ...), the same in the alert link.
  if (lend.status === "fulfilled" && lend.value)
    for (const r of lendingRows(wallet, { data: lend.value, at: Date.now() }, Date.now()))
      items.push({ ...lendingWatched(r), id: r.id, detail: lendingDetail(r), ...(r.trigger === "sol-down" || r.trigger === "sol-up" ? priceCtx("SOL", r.solPrice, r.liqPrice) : null) });
  return { items, errors };
}

/** The alert's price line ("SOL $61.20 · liq. $58.40"): only when at least one of the two prices is known. */
function priceCtx(asset: string, mark: number | null | undefined, liq: number | null | undefined): { price?: PriceContext } {
  const ok = (x: number | null | undefined): number | null => (typeof x === "number" && Number.isFinite(x) && x > 0 ? x : null);
  const m = ok(mark), l = ok(liq);
  return m === null && l === null ? {} : { price: { asset, mark: m, liq: l } };
}

/** /status: each position with its alert tier against the subscription's lines (`line`: the user's own watch line,
 *  or null for each protocol's default), then what could not be read. */
export async function statusText(wallet: string, deps: ReadDeps = DEFAULT_DEPS, line: number | null = null): Promise<string> {
  const { items, errors } = await readWatched(wallet, deps);
  const head = `${wallet.slice(0, 4)}…${wallet.slice(-4)}`;
  const errLines = errors.map((e) => `• could not read ${e}`);
  if (!items.length && !errors.length && isEvmAddress(wallet)) return `${head}: no open Hyperliquid positions.`;
  if (!items.length && !errors.length) return `${head}: no open Jupiter Perps${deps.gmtrade ? ", GMTrade" : ""} or Phoenix positions${deps.lending ? " and no borrow positions on Kamino, marginfi or Jupiter Lend" : ""}.`;
  const tier = (i: Watched) => {
    if (i.unknown) return "";
    const t = tierOf(i.distance, i.liquidated, linesFor(watchLine(i.id, line)));
    return t === null || t === "liquidated" ? "" : `${TIER_NAME[t]} · `;
  };
  const lines = items.map((i) =>
    i.detail !== undefined
      ? `• ${tier(i)}${i.label}: ${i.unknown ? `unknown (${i.detail})` : i.distance !== null ? `${distanceText(i)} (${i.detail})` : i.detail}`
      : `• ${tier(i)}${i.label}: ${i.liquidated ? "liquidated" : i.unknown || (i.distance === null && i.id.startsWith("jup:")) ? "unknown (could not compute the distance)" : i.distance === null ? "no liquidation price" : `${(i.distance * 100).toFixed(1)}% to liquidation`}`,
  );
  return [head, ...lines, ...errLines, ...(errors.length ? ["Positions on a venue that could not be read are not listed; this is not \"no positions\"."] : [])].join("\n");
}
