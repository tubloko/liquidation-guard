// Access levels of watched wallets. Pure, unit-tested; the React binding is lib/hooks/useMine.ts.
//
// "Mine" = the wallet adapter (Solana) or the EVM wallet (lib/wallet/evm.ts, Hyperliquid) has exposed this account in
// this browser at least once (connect or account switch).
// There is deliberately NO signMessage: the app never asks for any signature except the reviewed add-collateral
// transaction. Being "mine" unlocks nothing by itself: signing is only ever offered for positions owned by the
// account the extension exposes right now (`canSignFor`), and the transaction guard + simulation gate still apply.
import type { WalletAccess } from "./types";

export const MINE_KEY = "lg:mine:v1";
/** A Solana account, or an EVM (Hyperliquid) account in the app's lowercase form (lib/address.ts). */
const B58 = /^([1-9A-HJ-NP-Za-km-z]{32,44}|0x[0-9a-f]{40})$/;

export interface MineEntry {
  /** Extension (wallet-adapter name) that exposed it last, e.g. "Phantom". */
  via?: string;
  firstAt: number;
  lastAt: number;
}
export type MineMap = Record<string, MineEntry>;

export function parseMine(raw: string | null | undefined): MineMap {
  let v: unknown;
  try {
    v = JSON.parse(raw ?? "null");
  } catch {
    return {};
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) return {};
  const out: MineMap = {};
  for (const [k, e] of Object.entries(v as Record<string, any>)) {
    if (!B58.test(k) || !e || typeof e !== "object") continue;
    out[k] = {
      via: typeof e.via === "string" && e.via.length <= 64 ? e.via : undefined,
      firstAt: typeof e.firstAt === "number" ? e.firstAt : 0,
      lastAt: typeof e.lastAt === "number" ? e.lastAt : 0,
    };
  }
  return out;
}

/** Remember that the adapter exposed `address` (via extension `via`). Returns the same object when nothing changed. */
export function recordConnection(m: MineMap, address: string, via: string | undefined, now = Date.now()): MineMap {
  if (!B58.test(address)) return m;
  const cur = m[address];
  if (cur && cur.via === (via ?? cur.via) && now - cur.lastAt < 60_000) return m;
  return { ...m, [address]: { via: via ?? cur?.via, firstAt: cur?.firstAt ?? now, lastAt: now } };
}

export function forgetMine(m: MineMap, address: string): MineMap {
  if (!(address in m)) return m;
  const { [address]: _, ...rest } = m;
  return rest;
}

/** active = the adapter's account right now; mine = seen connected before; otherwise watch-only. */
export function accessFor(address: string, active: string | null | undefined, mine: MineMap): WalletAccess {
  if (active && address === active) return "active";
  return mine[address] ? "mine" : "watch";
}

/** Extension that holds the wallet: the live one for the active account, else the one remembered. */
export function viaFor(address: string, active: string | null | undefined, activeVia: string | undefined, mine: MineMap): string | undefined {
  if (active && address === active) return activeVia ?? mine[address]?.via;
  return mine[address]?.via;
}

/** The only rule for offering a signature: the position's owner IS the adapter's current account. */
export const canSignFor = (owner: string, active: string | null | undefined) => !!active && owner === active;

/**
 * What acting on a wallet needs right now:
 *  sign            -> it is active: sign now
 *  switch-account  -> mine, same extension as the live one (or none known): pick the account in the extension
 *  switch-wallet   -> mine, held by another installed extension: switch the adapter to that extension
 *  connect         -> watch-only, or mine with no wallet connected
 */
export type NextStep = "sign" | "switch-account" | "switch-wallet" | "connect";
export function nextStep(access: WalletAccess, connected: boolean, via: string | undefined, activeVia: string | undefined, installed: string[]): NextStep {
  if (access === "active") return "sign";
  if (access === "watch") return "connect";
  if (via && via !== activeVia && installed.includes(via)) return "switch-wallet";
  return connected ? "switch-account" : "connect";
}
