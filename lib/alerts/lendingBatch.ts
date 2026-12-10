// Borrow positions for the Telegram worker, read for all the run's wallets at once (packages/core/src/lending/wallet.ts):
//   - discovery results are kept in the alert store per wallet (`lend:disc:<wallet>`, 24 h) and repeated only when
//     older than DISCOVERY_TTL_MS, at most MAX_DISCOVERIES_PER_RUN wallets per run, oldest list first, a few at a time;
//   - then ONE batched read of every wallet's accounts (a getMultipleAccounts per 100 keys);
//   - every RPC call has its own time limit, and nothing new starts after the run's deadline.
// A wallet whose positions were not read in this run (never listed yet, or the batch failed) is an error for that
// wallet ("could not read"), never "no borrow positions". I/O is injected; unit-tested with fakes.
import type { Store } from "./telegram";
import { discover, newReadCache, readWallets, type Discovery, type LendingIo, type LendingWallet } from "@kroklabs/core/lending/wallet";

export const DISCOVERY_TTL_MS = 10 * 60_000;
export const MAX_DISCOVERIES_PER_RUN = 40;
export const DISCOVERY_CONCURRENCY = 4;
const KEY = (w: string) => `lend:disc:${w}`;
const KEEP_S = 24 * 3600;

export interface LendingBatch {
  /** Lists (when due) and reads the borrow positions of `wallets`, before `deadline` (ms). */
  prefetch(wallets: string[], deadline: number): Promise<void>;
  /** The wallet's positions from the last prefetch; throws when they were not read in this run. */
  lending(wallet: string): Promise<LendingWallet>;
  /** Discoveries run and calls made by the last prefetch (for the run's report). */
  stats: { discovered: number; reused: number; notListed: number };
}

export function lendingBatch(store: Store, io: LendingIo, now: () => number = Date.now): LendingBatch {
  let result = new Map<string, LendingWallet>();
  let failure: string | null = null;
  const stats = { discovered: 0, reused: 0, notListed: 0 };
  return {
    stats,
    async prefetch(wallets, deadline) {
      result = new Map();
      failure = null;
      Object.assign(stats, { discovered: 0, reused: 0, notListed: 0 });
      const disc = new Map<string, Discovery>();
      await Promise.all(
        wallets.map(async (w) => {
          try {
            const raw = await store.get(KEY(w));
            if (raw) disc.set(w, JSON.parse(raw) as Discovery);
          } catch {}
        }),
      );
      const due = wallets
        .filter((w) => !disc.has(w) || now() - disc.get(w)!.at >= DISCOVERY_TTL_MS)
        .sort((a, b) => (disc.get(a)?.at ?? -1) - (disc.get(b)?.at ?? -1))
        .slice(0, MAX_DISCOVERIES_PER_RUN);
      let next = 0;
      const worker = async () => {
        while (next < due.length && now() < deadline) {
          const w = due[next++];
          const d = await discover(w, io, disc.get(w), now());
          disc.set(w, d);
          stats.discovered++;
          await store.set(KEY(w), JSON.stringify(d), { exSeconds: KEEP_S }).catch(() => false);
        }
      };
      await Promise.all(Array.from({ length: DISCOVERY_CONCURRENCY }, worker));
      const listed = wallets.filter((w) => disc.has(w));
      stats.reused = listed.length - stats.discovered;
      stats.notListed = wallets.length - listed.length;
      if (!listed.length || now() >= deadline) return;
      try {
        const r = await readWallets(listed.map((owner) => ({ owner, discovery: disc.get(owner)! })), io, newReadCache());
        result = new Map(Object.entries(r.wallets));
      } catch (e) {
        failure = (e instanceof Error ? e.message : String(e)).slice(0, 120);
      }
    },
    async lending(wallet) {
      const w = result.get(wallet);
      if (w) return w;
      throw new Error(failure ? `read failed (${failure})` : "not listed yet in this run (next run)");
    },
  };
}
