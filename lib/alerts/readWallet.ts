// Server-side read for the Telegram worker / status: one wallet's positions with distances (Jupiter + Phoenix).
// Fail closed: a venue that cannot be read is reported as an error ("could not read"), never as "no positions",
// and a position whose distance cannot be computed is "unknown", never "safe".
import { readJupiterWalletChain } from "../jupiter/positions";
import { fetchMarks } from "../jupiter/prices";
import { fetchPhoenixAccount, PhoenixHttpError, type PhoenixAccount } from "../phoenix/client";
import { unifyJupiter, unifyPhoenix } from "../risk-core/unify";
import type { ReadResult, Watched } from "./crossing";

export interface ReadDeps {
  jupiter: typeof readJupiterWalletChain;
  marks: typeof fetchMarks;
  phoenix: (wallet: string) => Promise<PhoenixAccount | null>;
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

const DEFAULT_DEPS: ReadDeps = { jupiter: readJupiterWalletChain, marks: fetchMarks, phoenix: phoenixOrNull };
const why = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 120);

export async function readWatched(wallet: string, deps: ReadDeps = DEFAULT_DEPS): Promise<ReadResult> {
  const [jup, marks, phx] = await Promise.allSettled([deps.jupiter(wallet), deps.marks(), deps.phoenix(wallet)]);
  const errors: string[] = [];
  const items: Watched[] = [];
  if (jup.status === "rejected") errors.push(`Jupiter Perps: ${why(jup.reason)}`);
  if (phx.status === "rejected") errors.push(`Phoenix: ${why(phx.reason)}`);
  const m = marks.status === "fulfilled" ? (marks.value as Record<string, number>) : {};
  for (const p of jup.status === "fulfilled" ? jup.value.positions : []) {
    const u = unifyJupiter(p, m[p.market] ?? null);
    items.push({ id: u.id, label: `Jupiter ${u.market} ${u.side}`, distance: u.distance, liquidated: u.state === "liquidated", unknown: u.state === "unknown" });
  }
  for (const p of phx.status === "fulfilled" ? phx.value?.positions ?? [] : []) {
    const u = unifyPhoenix(p, null);
    items.push({ id: u.id, label: `Phoenix ${u.market} ${u.side}`, distance: u.distance, liquidated: u.state === "liquidated", unknown: u.state === "unknown" });
  }
  return { items, errors };
}

export async function statusText(wallet: string, deps: ReadDeps = DEFAULT_DEPS): Promise<string> {
  const { items, errors } = await readWatched(wallet, deps);
  const head = `${wallet.slice(0, 4)}…${wallet.slice(-4)}`;
  const errLines = errors.map((e) => `• could not read ${e}`);
  if (!items.length && !errors.length) return `${head}: no open Jupiter Perps or Phoenix positions.`;
  const lines = items.map(
    (i) =>
      `• ${i.label}: ${i.liquidated ? "liquidated" : i.unknown || (i.distance === null && i.id.startsWith("jup:")) ? "unknown (could not compute the distance)" : i.distance === null ? "no liquidation price" : `${(i.distance * 100).toFixed(1)}% to liquidation`}`,
  );
  return [head, ...lines, ...errLines, ...(errors.length ? ["Positions on a venue that could not be read are not listed; this is not \"no positions\"."] : [])].join("\n");
}
