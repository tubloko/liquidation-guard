// Data loader of the combined cockpit: every watched wallet, loaded progressively, each wallet failing on its own.
//   Jupiter: position PDAs of up to 7 wallets per getMultipleAccounts (lib/multi/batch.ts); a failed call falls
//            back per wallet to perps-api.jup.ag, exactly like the single-wallet read.
//   Phoenix: trader state (every refresh) and hourly funding (every 5 min) through one RateQueue: <= 1 request/s,
//            global backoff on HTTP 429, deduped by key.
// The loader keeps the last good data per venue (shown as stale on error) and survives page changes (module cache).
// I/O is injected, so the scheduling is unit-tested with fakes.
import type { JupiterWallet } from "@kroklabs/core/jupiter/positions";
import type { FundingHourlyEvent, PhoenixAccount } from "@kroklabs/core/phoenix/trader";
import type { WalletLoad, WalletSummary } from "../watchlist/types";
import { readJupiterBatched, type BatchResult, type Gma } from "./batch";
import type { RateQueue } from "./queue";
import { totals, type CockpitRow } from "./merge";

export interface VenueState<T> {
  data?: T;
  error?: string;
  /** Time of the last successful read. */
  at?: number;
  /** A request is running now. */
  inflight?: boolean;
  /** Waiting in the queue (Phoenix). */
  queued?: boolean;
}
export interface WalletState {
  jup: VenueState<JupiterWallet>;
  phx: VenueState<PhoenixAccount>;
  funding?: FundingHourlyEvent[];
  fundingAt?: number;
}

export interface LoaderDeps {
  gma: Gma;
  jupiterApi: (owner: string, signal?: AbortSignal) => Promise<JupiterWallet>;
  phoenix: (owner: string, signal?: AbortSignal) => Promise<PhoenixAccount>;
  funding: (owner: string, signal?: AbortSignal) => Promise<FundingHourlyEvent[]>;
  queue: RateQueue;
  now?: () => number;
  fundingEveryMs?: number;
}

const EMPTY: WalletState = { jup: {}, phx: {} };
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export class MultiWalletLoader {
  private state: Record<string, WalletState> = {};
  private listeners = new Set<() => void>();
  private wallets: string[] = [];
  private readonly now: () => number;

  constructor(private readonly d: LoaderDeps) {
    this.now = d.now ?? (() => Date.now());
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  /** Immutable snapshot (a new object on every change), for useSyncExternalStore. */
  getSnapshot = () => this.state;

  get(address: string): WalletState {
    return this.state[address] ?? EMPTY;
  }

  private patch(address: string, fn: (s: WalletState) => WalletState) {
    this.state = { ...this.state, [address]: fn(this.state[address] ?? EMPTY) };
    for (const l of this.listeners) l();
  }

  /** Sets the watched list; wallets new to it (or whose cached data is older than `staleMs`) load at once. */
  setWallets(list: string[], staleMs = 20_000): string[] {
    const fresh = list.filter((a) => {
      if (this.wallets.includes(a)) return false;
      const s = this.state[a];
      return !s || Math.max(s.jup.at ?? 0, s.phx.at ?? 0) < this.now() - staleMs;
    });
    this.wallets = [...list];
    if (fresh.length) void this.refresh(fresh);
    return fresh;
  }

  /** Refresh some wallets (default: all). Wallets already being read are skipped (dedupe). */
  async refresh(only?: string[], o: { forceFunding?: boolean } = {}): Promise<void> {
    const owners = only ?? this.wallets;
    await Promise.all([this.refreshJupiter(owners), this.refreshPhoenix(owners, o.forceFunding)]);
  }

  retry(address: string) {
    return this.refresh([address], { forceFunding: true });
  }

  private async refreshJupiter(owners: string[]) {
    const todo = owners.filter((a) => !this.get(a).jup.inflight);
    if (!todo.length) return;
    for (const a of todo) this.patch(a, (s) => ({ ...s, jup: { ...s.jup, inflight: true } }));
    const apply = async (r: BatchResult) => {
      if (r.ok) return this.patch(r.owner, (s) => ({ ...s, jup: { data: r.wallet, at: this.now() } }));
      try {
        const w = await this.d.jupiterApi(r.owner);
        this.patch(r.owner, (s) => ({ ...s, jup: { data: w, at: this.now() } }));
      } catch (e) {
        this.patch(r.owner, (s) => ({ ...s, jup: { data: s.jup.data, at: s.jup.at, error: `${r.error}; API fallback: ${msg(e)}` } }));
      }
    };
    const fallbacks: Promise<void>[] = [];
    try {
      await readJupiterBatched(todo, this.d.gma, (res) => {
        for (const r of res) fallbacks.push(apply(r));
      });
    } finally {
      await Promise.all(fallbacks);
      for (const a of todo) if (this.get(a).jup.inflight) this.patch(a, (s) => ({ ...s, jup: { ...s.jup, inflight: false } }));
    }
  }

  private refreshPhoenix(owners: string[], forceFunding = false) {
    const q = this.d.queue;
    const every = this.d.fundingEveryMs ?? 300_000;
    const jobs: Promise<unknown>[] = [];
    for (const a of owners) {
      // Already waiting or running: await that same request instead of queueing another one (dedupe).
      if (q.has(`phx:${a}`)) jobs.push(q.run(`phx:${a}`, () => this.d.phoenix(a)).catch(() => {}));
      else {
        this.patch(a, (s) => ({ ...s, phx: { ...s.phx, queued: true } }));
        jobs.push(
          q
            .run(`phx:${a}`, async () => {
              this.patch(a, (s) => ({ ...s, phx: { ...s.phx, queued: false, inflight: true } }));
              return this.d.phoenix(a);
            })
            .then(
              (data) => this.patch(a, (s) => ({ ...s, phx: { data, at: this.now() } })),
              (e) => this.patch(a, (s) => ({ ...s, phx: { data: s.phx.data, at: s.phx.at, error: msg(e) } })),
            ),
        );
      }
      const st = this.get(a);
      if (q.has(`fund:${a}`)) jobs.push(q.run(`fund:${a}`, () => this.d.funding(a)).catch(() => {}));
      else if (forceFunding || !st.fundingAt || this.now() - st.fundingAt >= every) {
        jobs.push(
          q.run(`fund:${a}`, () => this.d.funding(a), undefined, { low: true }).then(
            (f) => this.patch(a, (s) => ({ ...s, funding: f, fundingAt: this.now() })),
            () => {}, // funding is optional: the burn column shows "—" without it
          ),
        );
      }
    }
    return Promise.all(jobs);
  }
}

/** A venue whose last read failed and whose good data is older than `maxAgeMs`: its rows must show Unknown. */
export function venueStale(v: VenueState<unknown>, now: number, maxAgeMs = 60_000): boolean {
  return !!v.error && v.data !== undefined && now - (v.at ?? 0) > maxAgeMs;
}

/** Per-wallet load state for the watchlist and the wallet blocks. */
export function walletLoad(s: WalletState): { load: WalletLoad; error?: string; pending?: string } {
  const hasJ = s.jup.data !== undefined, hasP = s.phx.data !== undefined;
  const busyJ = !!s.jup.inflight, busyP = !!s.phx.inflight || !!s.phx.queued;
  const errs = [s.jup.error && `Jupiter: ${s.jup.error}`, s.phx.error && `Phoenix: ${s.phx.error}`].filter(Boolean).join(" · ") || undefined;
  if (!hasJ && !hasP) {
    if (s.jup.error && s.phx.error) return { load: "error", error: errs };
    if (s.jup.inflight || s.phx.inflight) return { load: "loading" };
    return { load: s.jup.error || s.phx.error ? "loading" : "queued", error: errs };
  }
  const pending = !hasJ && busyJ ? "Jupiter" : !hasP && busyP ? "Phoenix" : undefined;
  // A venue that failed (now, or never answered) while the other has data: rows are shown, marked stale.
  const failed = (s.jup.error && !busyJ) || (s.phx.error && !busyP);
  return { load: failed ? "stale" : "ready", error: errs, pending };
}

/** Summary numbers of one wallet from its rows (same totals() as the combined view). */
export function walletSummary(s: WalletState, rows: CockpitRow[]): WalletSummary {
  const l = walletLoad(s);
  const t = totals(rows);
  const ats = [s.jup.at, s.phx.at].filter((x): x is number => typeof x === "number");
  return {
    ...l,
    positions: l.load === "queued" || l.load === "loading" || l.load === "error" ? undefined : t.positions,
    sizeUsd: t.size,
    closest: t.closest?.distance ?? null,
    unknown: t.unknown,
    burnPerHourUsd: t.burn,
    updatedAt: ats.length ? Math.min(...ats) : undefined,
  };
}
