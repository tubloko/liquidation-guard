// Per-wallet GMTrade loader for the cockpit (the sibling of lib/lending/loader.ts). One refresh reads EVERY watched
// wallet: discovery (./wallet.ts discover, one getProgramAccounts per wallet) only for wallets whose list is missing or
// older than DISCOVERY_MS, then one batched read of all of them (usually ONE getMultipleAccounts) and one keeper-API
// price request. Keeps the last good data per wallet (shown as stale on error), survives page changes (module cache)
// and never runs two refreshes at once. I/O is injected, so the scheduling is unit-tested with fakes.
import type { VenueState } from "../multi/loader";
import { discover, newReadCache, readWallets, type GmDiscovery, type GmtradeIo, type GmtradeWallet, type ReadCache } from "@kroklabs/core/gmtrade/wallet";

export const DISCOVERY_MS = 5 * 60_000;

export interface GmCallCount { gpa: number; gma: number; prices: number }
export const noGmCalls = (): GmCallCount => ({ gpa: 0, gma: 0, prices: 0 });

export interface GmtradeLoaderDeps {
  io: GmtradeIo & { count?: GmCallCount };
  now?: () => number;
  discoveryMs?: number;
}

const EMPTY: VenueState<GmtradeWallet> = {};
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 160);

export class GmtradeLoader {
  private state: Record<string, VenueState<GmtradeWallet>> = {};
  private listeners = new Set<() => void>();
  private wallets: string[] = [];
  private discoveries = new Map<string, GmDiscovery>();
  private forced = new Set<string>();
  private cache: ReadCache = newReadCache();
  private running: Promise<void> | null = null;
  private queued: Set<string> | null = null;
  private readonly now: () => number;
  /** Calls of the last finished refresh, for the card's info line and the docs' budget. */
  lastCalls: GmCallCount & { wallets: number; at?: number } = { ...noGmCalls(), wallets: 0 };

  constructor(private readonly d: GmtradeLoaderDeps) {
    this.now = d.now ?? (() => Date.now());
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  getSnapshot = () => this.state;
  get(address: string): VenueState<GmtradeWallet> {
    return this.state[address] ?? EMPTY;
  }

  private patch(address: string, fn: (s: VenueState<GmtradeWallet>) => VenueState<GmtradeWallet>) {
    this.state = { ...this.state, [address]: fn(this.state[address] ?? EMPTY) };
    for (const l of this.listeners) l();
  }

  /** Sets the watched list; wallets new to it (or whose data is older than `staleMs`) load at once. */
  setWallets(list: string[], staleMs = 20_000): string[] {
    const fresh = list.filter((a) => !this.wallets.includes(a) && (this.state[a]?.at ?? 0) < this.now() - staleMs);
    this.wallets = [...list];
    if (fresh.length) void this.refresh(fresh);
    return fresh;
  }

  /** Re-list this wallet's positions and read it again. */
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

  private async run(owners: string[]) {
    const c = this.d.io.count;
    const c0 = c ? { ...c } : null;
    for (const a of owners) this.patch(a, (s) => ({ ...s, inflight: true }));
    const every = this.d.discoveryMs ?? DISCOVERY_MS;
    // One wallet after another; after a rate limit the rest wait for the next refresh (20 s): a wallet never listed
    // stays "loading", one listed before keeps its list.
    let limited = false;
    for (const a of owners) {
      const prev = this.discoveries.get(a);
      if (prev && prev.at > 0 && !this.forced.has(a) && this.now() - prev.at < every) continue;
      if (limited) {
        if (!prev) this.discoveries.set(a, { at: 0, positions: [], error: "waiting for the RPC's rate limit", rateLimited: true });
        continue;
      }
      this.forced.delete(a);
      const d = await discover(a, this.d.io, prev, this.now());
      this.discoveries.set(a, d);
      if (d.rateLimited) limited = true;
    }
    try {
      const r = await readWallets(owners.map((owner) => ({ owner, discovery: this.discoveries.get(owner)! })), this.d.io, this.cache);
      for (const a of owners) {
        const w = r.wallets[a];
        // A wallet never listed: an error (positions unknown), never "no positions".
        if (w.failed) this.patch(a, (s) => ({ data: s.data, at: s.at, error: `listing failed: ${w.failed}` }));
        else if (w.pending) this.patch(a, (s) => ({ data: s.data, at: s.at }));
        else this.patch(a, () => ({ data: w, at: this.now() }));
      }
    } catch (e) {
      for (const a of owners) this.patch(a, (s) => ({ data: s.data, at: s.at, error: msg(e) }));
    }
    if (c && c0) this.lastCalls = { gpa: c.gpa - c0.gpa, gma: c.gma - c0.gma, prices: c.prices - c0.prices, wallets: owners.length, at: this.now() };
  }
}
