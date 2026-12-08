// Server-side read for the Telegram worker / status: one wallet's positions with distances (Jupiter + Phoenix) and
// its borrow positions (Kamino, marginfi, Jupiter Lend: the same reader as the cockpit, lib/lending/wallet.ts, on the
// server's RPC; the SOL distance to each protocol's threshold, "liquidated" when already past it).
// Fail closed: a venue or protocol that cannot be read is reported as an error ("could not read"), never as "no
// positions", and a position whose distance cannot be computed is "unknown", never "safe".
import { readJupiterWalletChain } from "../jupiter/positions";
import { fetchMarks } from "../jupiter/prices";
import { fetchPhoenixAccount, PhoenixHttpError, type PhoenixAccount } from "../phoenix/client";
import { unifyJupiter, unifyPhoenix } from "../risk-core/unify";
import type { ReadResult, Watched } from "./crossing";
import { LENDING_PROTOCOLS } from "../data/lendingSchema";
import { rpcLendingIo } from "../lending/io";
import { lendingRows, lendingWatched } from "../lending/rows";
import { discover, PROTOCOL_NAME, readWallets, type LendingPosition, type LendingWallet } from "../lending/wallet";
import { fmtPct, fmtPrice } from "../format";

export interface ReadDeps {
  jupiter: typeof readJupiterWalletChain;
  marks: typeof fetchMarks;
  phoenix: (wallet: string) => Promise<PhoenixAccount | null>;
  /** Borrow positions; left out (tests of the perps path) = not read. */
  lending?: (wallet: string) => Promise<LendingWallet>;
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
      return `no SOL trigger, health buffer ${fmtPct(p.buffer)}`;
    case "no-sol-leg":
      return `no SOL leg, health buffer ${fmtPct(p.buffer)}`;
    case "jlp":
      return `JLP leg (SOL share not modelled), health buffer ${fmtPct(p.buffer)}`;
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

const DEFAULT_DEPS: ReadDeps = { jupiter: readJupiterWalletChain, marks: fetchMarks, phoenix: phoenixOrNull, lending: readLendingWallet };
/** The production reads, with the borrow positions replaced (the worker passes its batched reader). */
export const readDeps = (lending?: ReadDeps["lending"]): ReadDeps => ({ ...DEFAULT_DEPS, ...(lending ? { lending } : null) });
const why = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 120);

export async function readWatched(wallet: string, deps: ReadDeps = DEFAULT_DEPS): Promise<ReadResult> {
  const [jup, marks, phx, lend] = await Promise.allSettled([deps.jupiter(wallet), deps.marks(), deps.phoenix(wallet), deps.lending ? deps.lending(wallet) : Promise.resolve(null)]);
  const errors: string[] = [];
  const items: Watched[] = [];
  if (jup.status === "rejected") errors.push(`Jupiter Perps: ${why(jup.reason)}`);
  if (phx.status === "rejected") errors.push(`Phoenix: ${why(phx.reason)}`);
  if (lend.status === "rejected") errors.push(`Lending (Kamino, marginfi, Jupiter Lend): ${why(lend.reason)}`);
  else if (lend.value) for (const p of LENDING_PROTOCOLS) if (lend.value.failed[p]) errors.push(`${PROTOCOL_NAME[p]}: ${why(lend.value.failed[p])}`);
  const m = marks.status === "fulfilled" ? (marks.value as Record<string, number>) : {};
  for (const p of jup.status === "fulfilled" ? jup.value.positions : []) {
    const u = unifyJupiter(p, m[p.market] ?? null);
    items.push({ id: u.id, label: `Jupiter ${u.market} ${u.side}`, distance: u.distance, liquidated: u.state === "liquidated", unknown: u.state === "unknown" });
  }
  for (const p of phx.status === "fulfilled" ? phx.value?.positions ?? [] : []) {
    const u = unifyPhoenix(p, null);
    items.push({ id: u.id, label: `Phoenix ${u.market} ${u.side}`, distance: u.distance, liquidated: u.state === "liquidated", unknown: u.state === "unknown" });
  }
  // Borrow positions, ids as the protocol position ("kamino:<obligation>", ...), the same in the alert link.
  if (lend.status === "fulfilled" && lend.value)
    for (const r of lendingRows(wallet, { data: lend.value, at: Date.now() }, Date.now())) items.push({ ...lendingWatched(r), id: r.id, detail: lendingDetail(r) });
  return { items, errors };
}

export async function statusText(wallet: string, deps: ReadDeps = DEFAULT_DEPS): Promise<string> {
  const { items, errors } = await readWatched(wallet, deps);
  const head = `${wallet.slice(0, 4)}…${wallet.slice(-4)}`;
  const errLines = errors.map((e) => `• could not read ${e}`);
  if (!items.length && !errors.length) return `${head}: no open Jupiter Perps or Phoenix positions${deps.lending ? " and no borrow positions on Kamino, marginfi or Jupiter Lend" : ""}.`;
  const lines = items.map((i) =>
    i.detail !== undefined
      ? `• ${i.label}: ${i.unknown ? `unknown (${i.detail})` : i.distance !== null ? `${(i.distance * 100).toFixed(1)}% to liquidation (${i.detail})` : i.detail}`
      : `• ${i.label}: ${i.liquidated ? "liquidated" : i.unknown || (i.distance === null && i.id.startsWith("jup:")) ? "unknown (could not compute the distance)" : i.distance === null ? "no liquidation price" : `${(i.distance * 100).toFixed(1)}% to liquidation`}`,
  );
  return [head, ...lines, ...errLines, ...(errors.length ? ["Positions on a venue that could not be read are not listed; this is not \"no positions\"."] : [])].join("\n");
}
