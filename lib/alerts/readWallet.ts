// Server-side read for the Telegram worker / status: one wallet's positions with distances (Jupiter + Phoenix).
import { readJupiterWalletChain } from "../jupiter/positions";
import { fetchMarks } from "../jupiter/prices";
import { fetchPhoenixAccount } from "../phoenix/client";
import { unifyJupiter, unifyPhoenix } from "../risk-core/unify";
import type { Watched } from "./crossing";

export async function readWatched(wallet: string): Promise<Watched[]> {
  const [jup, marks, phx] = await Promise.all([
    readJupiterWalletChain(wallet).catch(() => null),
    fetchMarks().catch(() => ({}) as Record<string, number>),
    fetchPhoenixAccount(wallet).catch(() => null),
  ]);
  const out: Watched[] = [];
  for (const p of jup?.positions ?? []) {
    const u = unifyJupiter(p, (marks as Record<string, number>)[p.market] ?? null);
    out.push({ id: u.id, label: `Jupiter ${u.market} ${u.side}`, distance: u.distance, liquidated: u.state === "liquidated" });
  }
  for (const p of phx?.positions ?? []) {
    const u = unifyPhoenix(p, null);
    out.push({ id: u.id, label: `Phoenix ${u.market} ${u.side}`, distance: u.distance, liquidated: u.state === "liquidated" });
  }
  return out;
}

export async function statusText(wallet: string): Promise<string> {
  const items = await readWatched(wallet);
  const head = `${wallet.slice(0, 4)}…${wallet.slice(-4)}`;
  if (!items.length) return `${head}: no open Jupiter Perps or Phoenix positions.`;
  return [head, ...items.map((i) => `• ${i.label}: ${i.liquidated ? "liquidated" : i.distance === null ? "no liquidation price" : `${(i.distance * 100).toFixed(1)}% to liquidation`}`)].join("\n");
}
