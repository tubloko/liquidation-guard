// Per-wallet Hyperliquid loader for the cockpit (the sibling of lib/gmtrade/loader.ts). One refresh reads every watched
// EVM wallet (./wallet.ts readAccount: the first perp dex + the HIP-3 dexs the account uses, a full HIP-3 listing every
// DISCOVERY_MS or on Retry, and the spot state for the portfolio-margin flag), then the market data (metaAndAssetCtxs:
// funding, oracle price, margin tiers) of the dexs with positions, at most once per META_MS each. Requests are paced
// by the io's WeightLimiter (./api.ts). Keeps the last good data per wallet (shown as stale on error), survives page
// changes (module cache) and never runs two refreshes at once. I/O is injected, so the scheduling is unit-tested.
import type { VenueState } from "../multi/loader";
import { parseMeta, parsePerpDexs, type HlIo, type HlMeta } from "./api";
import { DISCOVERY_MS, dexesOf, readAccount, type HlDiscovery, type HlWallet } from "@kroklabs/core/hyperliquid/wallet";

export const META_MS = 60_000;
export const DEX_LIST_MS = 60 * 60_000;
/** Wallets read at the same time (the limiter paces the requests themselves). */
export const CONCURRENCY = 3;

export interface HlLoaderDeps {
  io: HlIo;
  now?: () => number;
  discoveryMs?: number;
}

const EMPTY: VenueState<HlWallet> = {};
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 160);

export class HyperliquidLoader {
  private state: Record<string, VenueState<HlWallet>> = {};
  private listeners = new Set<() => void>();
  private wallets: string[] = [];
  private discoveries = new Map<string, HlDiscovery>();
  private forced = new Set<string>();
  private meta = new Map<string, { at: number; m: HlMeta }>();
  private dexList: { at: number; names: string[] } | null = null;
  private running: Promise<void> | null = null;
  private queued: Set<string> | null = null;
  private readonly now: () => number;
  /** Requests and weight of the last finished refresh, for the docs' budget and tests. */
  lastCalls: { requests: number; weight: number; wallets: number; at?: number } = { requests: 0, weight: 0, wallets: 0 };

  constructor(private readonly d: HlLoaderDeps) {
    this.now = d.now ?? (() => Date.now());
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  getSnapshot = () => this.state;
  get(address: string): VenueState<HlWallet> {
    return this.state[address] ?? EMPTY;
  }

  private patch(address: string, fn: (s: VenueState<HlWallet>) => VenueState<HlWallet>) {
    this.state = { ...this.state, [address]: fn(this.state[address] ?? EMPTY) };
    for (const l of this.listeners) l();
  }

  /** Sets the watched list; wallets new to it (or whose data is older than `staleMs`) load at once. */
  setWallets(list: string[], staleMs = 20_000): string[] {
    const fresh = list.filter((a) => !this.wallets.includes(a) && (!this.state[a]?.at || this.state[a].at! < this.now() - staleMs));
    this.wallets = [...list];
    if (fresh.length) void this.refresh(fresh);
    return fresh;
  }

  /** List the wallet's HIP-3 dexs again and read it. */
  retry(address: string) {
    this.forced.add(address);
    return this.refresh([address]);
  }

  refresh(only?: string[]): Promise<void> {
    const owners = [...new Set(only ?? this.wallets)];
    if (!owners.length) return Promise.resolve();
    if (this.running) {
      this.queued = new Set([...(this.queued ?? []), ...owners]);
      return this.running;
    }
    this.running = this.run(owners).finally(() => {
      this.running = null;
      const next = this.queued;
      this.queued = null;
      if (next?.size) void this.refresh([...next]);
    });
    return this.running;
  }

  async settle(): Promise<void> {
    while (this.running) await this.running.catch(() => {});
  }

  private async allDexes(): Promise<string[]> {
    if (this.dexList && this.now() - this.dexList.at < DEX_LIST_MS) return this.dexList.names;
    const names = parsePerpDexs(await this.d.io.info({ type: "perpDexs" }));
    this.dexList = { at: this.now(), names };
    return names;
  }

  private async metaFor(dex: string): Promise<HlMeta | null> {
    const c = this.meta.get(dex);
    if (c && this.now() - c.at < META_MS) return c.m;
    try {
      const m = parseMeta(await this.d.io.info(dex ? { type: "metaAndAssetCtxs", dex } : { type: "metaAndAssetCtxs" }), dex);
      this.meta.set(dex, { at: this.now(), m });
      return m;
    } catch {
      return c?.m ?? null; // market data is optional: Burn / h and the liquidation cost show "—" without it
    }
  }

  private async run(owners: string[]) {
    const c = this.d.io.count;
    const c0 = c ? { ...c } : null;
    for (const a of owners) this.patch(a, (s) => ({ ...s, inflight: true }));
    const every = this.d.discoveryMs ?? DISCOVERY_MS;
    let all: string[] | null = null;
    let listErr: string | null = null;
    const due = owners.filter((a) => this.forced.has(a) || !this.discoveries.has(a) || this.now() - this.discoveries.get(a)!.at >= every);
    if (due.length) {
      try {
        all = await this.allDexes();
      } catch (e) {
        listErr = msg(e);
      }
    }
    let next = 0;
    const worker = async () => {
      while (next < owners.length) {
        const a = owners[next++];
        const disc = this.discoveries.get(a);
        // Without the dex list a wallet never listed cannot be read completely: an error, never "no positions".
        if (due.includes(a) && !all && !disc) {
          this.patch(a, (s) => ({ data: s.data, at: s.at, error: `HIP-3 dex list: ${listErr}` }));
          continue;
        }
        try {
          const r = await readAccount(a, this.d.io, { allDexes: all ?? this.dexList?.names ?? [], discovery: disc, discover: due.includes(a) && !!all, spot: true }, this.now());
          this.discoveries.set(a, r.discovery);
          this.forced.delete(a);
          const metas = new Map<string, HlMeta | null>();
          for (const dex of dexesOf(r.wallet.positions)) metas.set(dex, await this.metaFor(dex));
          const data: HlWallet = { ...r.wallet, positions: r.wallet.positions.map((p) => ({ ...p, asset: metas.get(p.dex)?.assets[p.coin] ?? null })) };
          this.patch(a, () => ({ data, at: this.now() }));
        } catch (e) {
          this.patch(a, (s) => ({ data: s.data, at: s.at, error: msg(e) }));
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, owners.length) }, worker));
    if (c && c0) this.lastCalls = { requests: c.requests - c0.requests, weight: c.weight - c0.weight, wallets: owners.length, at: this.now() };
  }
}
