// Per-wallet lending loader for the cockpit (the lending sibling of lib/multi/loader.ts). One refresh reads EVERY
// watched wallet: discovery (packages/core/src/lending/wallet.ts discover) only for wallets whose list is missing or older than
// DISCOVERY_MS, one wallet after another; then one batched read of all of them (usually one getMultipleAccounts).
// Keeps the last good data per wallet (shown as stale on error), survives page changes (module cache) and never runs
// two refreshes at once. I/O is injected, so the scheduling is unit-tested with fakes.
import type { VenueState } from "../multi/loader";
import type { CallCount } from "./io";
import { discover, newReadCache, readWallets, type Discovery, type LendingIo, type LendingWallet, type ReadCache } from "@kroklabs/core/lending/wallet";

export const DISCOVERY_MS = 5 * 60_000;

export interface LendingLoaderDeps {
  io: LendingIo & { count?: CallCount };
  now?: () => number;
  discoveryMs?: number;
}

const EMPTY: VenueState<LendingWallet> = {};
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 160);

export class LendingLoader {
  private state: Record<string, VenueState<LendingWallet>> = {};
  private listeners = new Set<() => void>();
  private wallets: string[] = [];
  private discoveries = new Map<string, Discovery>();
  private forced = new Set<string>();
  private cache: ReadCache = newReadCache();
  private running: Promise<void> | null = null;
  private queued: Set<string> | null = null;
  private readonly now: () => number;
  /** Calls of the last finished refresh (discovery + read), for the card's provenance line. */
  lastCalls: CallCount & { wallets: number; at?: number } = { gpa: 0, tok: 0, gma: 0, wallets: 0 };

  constructor(private readonly d: LendingLoaderDeps) {
    this.now = d.now ?? (() => Date.now());
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  getSnapshot = () => this.state;
  get(address: string): VenueState<LendingWallet> {
    return this.state[address] ?? EMPTY;
  }

  private patch(address: string, fn: (s: VenueState<LendingWallet>) => VenueState<LendingWallet>) {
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

  /** Re-discover this wallet's accounts and read it again. */
  retry(address: string) {
    this.forced.add(address);
    return this.refresh([address]);
  }

  /**
   * Refresh some wallets (default: every watched one). A refresh already running is not doubled: the wallets asked
   * for meanwhile are read right after it, in one more refresh.
   */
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

  /** Resolves once no refresh is running or queued (tests, and callers that need the final state). */
  async settle(): Promise<void> {
    while (this.running) await this.running.catch(() => {});
  }

  private async run(owners: string[]) {
    const c = this.d.io.count;
    const c0 = c ? { ...c } : null;
    for (const a of owners) this.patch(a, (s) => ({ ...s, inflight: true }));
    const every = this.d.discoveryMs ?? DISCOVERY_MS;
    // Wallets one after another, oldest list first. After a rate limit, the rest wait for the next refresh (20 s):
    // a wallet never listed is shown as "still listing", one listed before keeps its list.
    const due = owners
      .filter((a) => {
        const prev = this.discoveries.get(a);
        return !prev || this.forced.has(a) || this.now() - prev.at >= every;
      })
      .sort((x, y) => (this.discoveries.get(x)?.at ?? -1) - (this.discoveries.get(y)?.at ?? -1));
    let limited = false;
    for (const a of due) {
      const prev = this.discoveries.get(a);
      if (limited) {
        if (!prev) this.discoveries.set(a, { at: 0, errors: {}, pending: { kamino: true, marginfi: true, jlend: true } });
        continue;
      }
      this.forced.delete(a);
      const d = await discover(a, this.d.io, prev, this.now());
      this.discoveries.set(a, d);
      if (d.rateLimited) limited = true;
    }
    try {
      const r = await readWallets(
        owners.map((owner) => ({ owner, discovery: this.discoveries.get(owner)! })),
        this.d.io,
        this.cache,
      );
      for (const a of owners) this.patch(a, () => ({ data: r.wallets[a], at: this.now() }));
    } catch (e) {
      for (const a of owners) this.patch(a, (s) => ({ data: s.data, at: s.at, error: msg(e) }));
    }
    if (c && c0) this.lastCalls = { gpa: c.gpa - c0.gpa, tok: c.tok - c0.tok, gma: c.gma - c0.gma, wallets: owners.length, at: this.now() };
  }
}
