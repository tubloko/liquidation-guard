// Hyperliquid positions for the Telegram worker (the sibling of ./gmtradeBatch.ts). Hyperliquid's Info API answers per
// account, so there is nothing to batch; what is shared across the run is kept small:
//   - each account's HIP-3 listing (the dexs it has positions on) is kept in the alert store (`hl:dex:<wallet>`, 24 h)
//     and repeated only when older than DISCOVERY_TTL_MS, at most MAX_DISCOVERIES_PER_RUN accounts per run;
//   - the HIP-3 dex list (perpDexs) is read once per run, only when some listing is due;
//   - every read goes through one WeightLimiter for the run (lib/hyperliquid/api.ts), well under Hyperliquid's limit.
// So a known account costs one weight-2 request per run (plus one per HIP-3 dex it uses); the spot state (portfolio-
// margin flag) is not read here: alerts use the distance either way. An account whose read fails is
// an error for that wallet ("could not read"), never "no Hyperliquid positions". I/O is injected; unit-tested.
import type { Store } from "./telegram";
import { parsePerpDexs, type HlIo } from "../hyperliquid/api";
import { readAccount, type HlDiscovery, type HlWallet } from "@kroklabs/core/hyperliquid/wallet";

export const DISCOVERY_TTL_MS = 30 * 60_000;
export const MAX_DISCOVERIES_PER_RUN = 20;
const KEY = (w: string) => `hl:dex:${w}`;
const KEEP_S = 24 * 3600;

export interface HyperliquidBatch {
  prefetch(wallets: string[], deadline: number): Promise<void>;
  /** One account's positions (read now, with the run's listing state). */
  hyperliquid(wallet: string): Promise<HlWallet>;
  stats: { discovered: number; reused: number; failed: number };
}

export function hyperliquidBatch(store: Store, io: HlIo, now: () => number = Date.now): HyperliquidBatch {
  const disc = new Map<string, HlDiscovery>();
  let due = new Set<string>();
  let all: string[] | null = null;
  let listErr: string | null = null;
  const stats = { discovered: 0, reused: 0, failed: 0 };
  return {
    stats,
    async prefetch(wallets, deadline) {
      disc.clear();
      all = null;
      listErr = null;
      Object.assign(stats, { discovered: 0, reused: 0, failed: 0 });
      const evm = wallets.filter((w) => /^0x[0-9a-f]{40}$/.test(w));
      await Promise.all(
        evm.map(async (w) => {
          try {
            const raw = await store.get(KEY(w));
            if (raw) disc.set(w, JSON.parse(raw) as HlDiscovery);
          } catch {}
        }),
      );
      due = new Set(
        evm
          .filter((w) => !disc.has(w) || now() - disc.get(w)!.at >= DISCOVERY_TTL_MS)
          .sort((a, b) => (disc.get(a)?.at ?? -1) - (disc.get(b)?.at ?? -1))
          .slice(0, MAX_DISCOVERIES_PER_RUN),
      );
      if (due.size && now() < deadline) {
        try {
          all = parsePerpDexs(await io.info({ type: "perpDexs" }));
        } catch (e) {
          listErr = (e instanceof Error ? e.message : String(e)).slice(0, 120);
        }
      }
    },
    async hyperliquid(wallet) {
      const prev = disc.get(wallet);
      const listNow = due.has(wallet) && !!all;
      // Never listed and the dex list unavailable: positions on HIP-3 dexs would be missing, so this is an error.
      if (!prev && !listNow) {
        stats.failed++;
        throw new Error(listErr ? `HIP-3 dex list: ${listErr}` : "not listed yet in this run (next run)");
      }
      try {
        // No spot read: the portfolio-margin flag only changes how a row is shown; alerts use the distance either way.
        const r = await readAccount(wallet, io, { allDexes: all ?? [], discovery: prev, discover: listNow, spot: false }, now());
        if (listNow) {
          stats.discovered++;
          disc.set(wallet, r.discovery);
          await store.set(KEY(wallet), JSON.stringify(r.discovery), { exSeconds: KEEP_S }).catch(() => false);
        } else stats.reused++;
        return { ...r.wallet, positions: r.wallet.positions.map((p) => ({ ...p, asset: null })) };
      } catch (e) {
        stats.failed++;
        throw e;
      }
    },
  };
}
