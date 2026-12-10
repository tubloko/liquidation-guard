// GMTrade positions for the Telegram worker, read for all the run's wallets at once (packages/core/src/gmtrade/wallet.ts), the
// sibling of ./lendingBatch.ts:
//   - listings are kept in the alert store per wallet (`gmt:disc:<wallet>`, 24 h) and repeated only when older than
//     DISCOVERY_TTL_MS, at most MAX_DISCOVERIES_PER_RUN wallets per run, oldest first, a few at a time; after an RPC
//     rate limit no new listing starts in this run;
//   - then ONE batched read of every listed wallet (a getMultipleAccounts per 100 keys) and one price request;
//   - every RPC call has its own time limit (the io's), and nothing new starts after the run's deadline.
// A wallet whose positions were not read in this run (never listed yet, or the batch failed) is an error for that
// wallet ("could not read"), never "no GMTrade positions". I/O is injected; unit-tested with fakes.
import type { Store } from "./telegram";
import { discover, newReadCache, readWallets, type GmDiscovery, type GmtradeIo, type GmtradeWallet } from "@kroklabs/core/gmtrade/wallet";

export const DISCOVERY_TTL_MS = 10 * 60_000;
export const MAX_DISCOVERIES_PER_RUN = 40;
export const DISCOVERY_CONCURRENCY = 4;
const KEY = (w: string) => `gmt:disc:${w}`;
const KEEP_S = 24 * 3600;

export interface GmtradeBatch {
  prefetch(wallets: string[], deadline: number): Promise<void>;
  /** The wallet's positions from the last prefetch; throws when they were not read in this run. */
  gmtrade(wallet: string): Promise<GmtradeWallet>;
  stats: { discovered: number; reused: number; notListed: number; rateLimited: boolean };
}

export function gmtradeBatch(store: Store, io: GmtradeIo, now: () => number = Date.now): GmtradeBatch {
  let result = new Map<string, GmtradeWallet>();
  let failure: string | null = null;
  const stats = { discovered: 0, reused: 0, notListed: 0, rateLimited: false };
  return {
    stats,
    async prefetch(wallets, deadline) {
      result = new Map();
      failure = null;
      Object.assign(stats, { discovered: 0, reused: 0, notListed: 0, rateLimited: false });
      const disc = new Map<string, GmDiscovery>();
      await Promise.all(
        wallets.map(async (w) => {
          try {
            const raw = await store.get(KEY(w));
            if (raw) disc.set(w, JSON.parse(raw) as GmDiscovery);
          } catch {}
        }),
      );
      const due = wallets
        .filter((w) => !disc.has(w) || now() - disc.get(w)!.at >= DISCOVERY_TTL_MS)
        .sort((a, b) => (disc.get(a)?.at ?? -1) - (disc.get(b)?.at ?? -1))
        .slice(0, MAX_DISCOVERIES_PER_RUN);
      let next = 0;
      const worker = async () => {
        while (next < due.length && now() < deadline && !stats.rateLimited) {
          const w = due[next++];
          const d = await discover(w, io, disc.get(w), now());
          if (d.rateLimited) stats.rateLimited = true;
          if (d.at === 0) continue; // never listed: not cached, not read (an error for this run)
          disc.set(w, d);
          if (!d.error) {
            stats.discovered++;
            await store.set(KEY(w), JSON.stringify({ at: d.at, positions: d.positions }), { exSeconds: KEEP_S }).catch(() => false);
          }
        }
      };
      await Promise.all(Array.from({ length: DISCOVERY_CONCURRENCY }, worker));
      const listed = wallets.filter((w) => (disc.get(w)?.at ?? 0) > 0);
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
    async gmtrade(wallet) {
      const w = result.get(wallet);
      if (w) return w;
      throw new Error(failure ? `read failed (${failure})` : "not listed yet in this run (next run)");
    },
  };
}
