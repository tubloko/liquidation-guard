// One Hyperliquid account's open perps positions (the app's cockpit loader and alert worker both read through it).
// I/O through HlIo (./info.ts): bring your own fetch and rate limit; unit-tested with a fake.
//
// Reads: the first perp dex always; HIP-3 (builder-deployed) dexs only where the account had positions at its last
// listing, and every HIP-3 dex when the listing is due (DISCOVERY_MS, or on Retry). So a quiet account costs one
// weight-2 request per refresh plus a listing (one request per HIP-3 dex) every 5 min. A new position on a HIP-3 dex
// the account did not use before appears at the next listing. Fail closed: any request of the read failing fails the
// whole read (the caller keeps the last good data and marks it stale), never a partial "no positions".
import { parseClearinghouse, parseSpot, type AssetCtx, type HlIo, type HlPosition, type HlSpot } from "./info.ts";

export const DISCOVERY_MS = 5 * 60_000;

/** HIP-3 dexs where the account had positions at `at` (0 = never listed). */
export interface HlDiscovery { at: number; dexes: string[] }

export interface HlReadPosition extends HlPosition {
  /** Funding, oracle price and margin tiers of the market at read time (null when the market data was unavailable). */
  asset: AssetCtx | null;
}

export interface HlWallet {
  address: string;
  positions: HlReadPosition[];
  /** Portfolio-margin account (liquidation follows the account's ratio, ./rows.ts). Null when not read. */
  spot: HlSpot | null;
  /** HIP-3 dexs read this time. */
  dexes: string[];
}

export interface ReadPlan {
  /** All HIP-3 dex names (perpDexs); used when the listing is due. */
  allDexes: string[];
  discovery: HlDiscovery | undefined;
  /** List every HIP-3 dex now (the listing is due or forced). */
  discover: boolean;
  /** Also read the spot state (portfolio-margin flag). */
  spot: boolean;
}

export interface WalletRead {
  wallet: Omit<HlWallet, "positions"> & { positions: HlPosition[] };
  discovery: HlDiscovery;
}

const settle = async <T>(ps: Promise<T>[]): Promise<T[]> => {
  const r = await Promise.allSettled(ps);
  const bad = r.find((x) => x.status === "rejected") as PromiseRejectedResult | undefined;
  if (bad) throw bad.reason instanceof Error ? bad.reason : new Error(String(bad.reason));
  return r.map((x) => (x as PromiseFulfilledResult<T>).value);
};

export async function readAccount(address: string, io: HlIo, plan: ReadPlan, now: number, signal?: AbortSignal): Promise<WalletRead> {
  const hip3 = plan.discover ? plan.allDexes : (plan.discovery?.dexes ?? []).filter((d) => plan.allDexes.length === 0 || plan.allDexes.includes(d));
  const dexes = ["", ...hip3];
  const [states, spot] = await Promise.all([
    settle(dexes.map(async (dex) => parseClearinghouse(await io.info(dex ? { type: "clearinghouseState", user: address, dex } : { type: "clearinghouseState", user: address }, signal), dex))),
    plan.spot ? io.info({ type: "spotClearinghouseState", user: address }, signal).then(parseSpot) : Promise.resolve(null),
  ]);
  const positions = states.flatMap((s) => s.positions);
  const used = states.filter((s) => s.dex && s.positions.length).map((s) => s.dex);
  const discovery: HlDiscovery = plan.discover ? { at: now, dexes: used } : { at: plan.discovery?.at ?? 0, dexes: [...new Set([...(plan.discovery?.dexes ?? []), ...used])] };
  return { wallet: { address, positions, spot, dexes: hip3 }, discovery };
}

/** Dexs whose market data the positions need ("" first). */
export const dexesOf = (positions: Pick<HlPosition, "dex">[]): string[] => [...new Set(positions.map((p) => p.dex))].sort();
