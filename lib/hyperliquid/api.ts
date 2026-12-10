// Hyperliquid's public Info API (POST https://api.hyperliquid.xyz/info), read-only, no key. A tiny own client instead
// of an SDK: the app needs four request types and their JSON, nothing signed (docs/hyperliquid.md).
// Every request goes through a WeightLimiter that keeps well under that limit; HTTP 429 is a HlRateLimited error.
// Weights, the HlIo interface and the parsers are in ./info.ts (the open core), re-exported here.
import { HL_WEIGHT_PER_MIN, WEIGHT, type HlCallCount, type HlIo } from "@kroklabs/core/hyperliquid/info";

export * from "@kroklabs/core/hyperliquid/info";

export const HL_INFO_URL = "https://api.hyperliquid.xyz/info";
export const HL_ORIGIN = "https://api.hyperliquid.xyz";

export class HlHttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}
export class HlRateLimited extends HlHttpError {
  constructor() {
    super(429, "Hyperliquid rate limit (HTTP 429)");
  }
}

/**
 * Sliding one-minute window of request weight. `take(w)` resolves once w more fits under `budget`; a request heavier
 * than the whole budget still runs alone. Time and sleep are injectable for tests.
 */
export class WeightLimiter {
  private log: { t: number; w: number }[] = [];
  constructor(
    readonly budget: number,
    private readonly now: () => number = Date.now,
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
    readonly windowMs = 60_000,
  ) {}
  used(): number {
    const cut = this.now() - this.windowMs;
    this.log = this.log.filter((e) => e.t > cut);
    return this.log.reduce((s, e) => s + e.w, 0);
  }
  async take(w: number, signal?: AbortSignal): Promise<void> {
    for (;;) {
      if (signal?.aborted) throw new Error("aborted");
      const used = this.used();
      if (used + w <= this.budget || this.log.length === 0) break;
      await this.sleep(Math.max(50, this.log[0].t + this.windowMs - this.now() + 5));
    }
    this.log.push({ t: this.now(), w });
  }
}

/** The production io: fetch + limiter + timeout. `budget` defaults to half of Hyperliquid's per-IP limit. */
export function httpHlIo(o: { fetch?: typeof fetch; limiter?: WeightLimiter; timeoutMs?: number; budget?: number } = {}): HlIo & { count: HlCallCount; limiter: WeightLimiter } {
  const f = o.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  const limiter = o.limiter ?? new WeightLimiter(o.budget ?? HL_WEIGHT_PER_MIN / 2);
  const count: HlCallCount = { requests: 0, weight: 0 };
  const timeoutMs = o.timeoutMs ?? 10_000;
  return {
    count,
    limiter,
    async info(body, signal) {
      const w = WEIGHT[body.type];
      await limiter.take(w, signal);
      count.requests++;
      count.weight += w;
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      const onAbort = () => ctrl.abort();
      signal?.addEventListener("abort", onAbort);
      try {
        const r = await f(HL_INFO_URL, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: ctrl.signal, cache: "no-store" });
        if (r.status === 429) throw new HlRateLimited();
        if (!r.ok) throw new HlHttpError(r.status, `Hyperliquid HTTP ${r.status}`);
        return await r.json();
      } catch (e) {
        if (e instanceof HlHttpError) throw e;
        throw new Error(ctrl.signal.aborted && !signal?.aborted ? "Hyperliquid timed out" : `Hyperliquid unreachable (${e instanceof Error ? e.message : String(e)})`.slice(0, 120));
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
      }
    },
  };
}
