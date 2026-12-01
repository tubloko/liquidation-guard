// A one-at-a-time request queue for a rate-limited public API (Phoenix: ~20-request bursts get HTTP 429 with
// retry-after: 2, measured 2026-12-01). Starts at most one task per `minGapMs`; on a 429 the WHOLE queue waits
// (retry-after or exponential backoff, whichever is longer) and the task is retried at the head of the queue.
// Identical keys that are already waiting or running share one promise (dedupe). `low` tasks (e.g. hourly funding)
// wait behind every normal task (e.g. positions), so positions of all wallets arrive first. Clock and sleep are injected
// so the pacing is unit-tested without real time.
export interface QueueOptions {
  minGapMs?: number;
  maxRetries?: number;
  baseBackoffMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/** What the queue reads from a failed task to decide on a backoff. */
export function rateLimitOf(e: unknown): { limited: boolean; retryAfterMs: number | null } {
  const x = e as { status?: number; retryAfterS?: number | null } | null;
  if (!x || x.status !== 429) return { limited: false, retryAfterMs: null };
  return { limited: true, retryAfterMs: typeof x.retryAfterS === "number" && Number.isFinite(x.retryAfterS) ? x.retryAfterS * 1000 : null };
}

interface Item {
  key: string;
  task: () => Promise<unknown>;
  attempts: number;
  resolve: (v: unknown) => void;
  reject: (e: unknown) => void;
  signal?: AbortSignal;
  low: boolean;
}

export class RateQueue {
  private items: Item[] = [];
  private pending = new Map<string, Promise<unknown>>();
  private running = false;
  private nextAt = 0;
  private readonly o: Required<QueueOptions>;
  /** Number of 429s seen (shown as "slowed down" in the UI and used by tests). */
  limitedCount = 0;

  constructor(o: QueueOptions = {}) {
    this.o = {
      minGapMs: o.minGapMs ?? 1000,
      maxRetries: o.maxRetries ?? 4,
      baseBackoffMs: o.baseBackoffMs ?? 2000,
      now: o.now ?? (() => Date.now()),
      sleep: o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))),
    };
  }

  /** Tasks waiting (not counting the running one). */
  get size() {
    return this.items.length;
  }
  has(key: string) {
    return this.pending.has(key);
  }

  run<T>(key: string, task: () => Promise<T>, signal?: AbortSignal, o: { low?: boolean } = {}): Promise<T> {
    const existing = this.pending.get(key);
    if (existing) return existing as Promise<T>;
    const p = new Promise<T>((resolve, reject) => {
      const it: Item = { key, task, attempts: 0, resolve: resolve as (v: unknown) => void, reject, signal, low: !!o.low };
      const firstLow = it.low ? -1 : this.items.findIndex((x) => x.low);
      if (firstLow === -1) this.items.push(it);
      else this.items.splice(firstLow, 0, it);
    });
    this.pending.set(key, p);
    const clear = () => this.pending.get(key) === p && this.pending.delete(key);
    p.then(clear, clear);
    void this.pump();
    return p;
  }

  /** Drops every waiting task (e.g. the wallet list changed); running tasks finish. */
  clear(reason = "cancelled") {
    const drop = this.items.splice(0);
    for (const it of drop) it.reject(new Error(reason));
  }

  private async pump() {
    if (this.running) return;
    this.running = true;
    try {
      while (this.items.length) {
        const wait = this.nextAt - this.o.now();
        if (wait > 0) await this.o.sleep(wait);
        const it = this.items.shift()!;
        if (it.signal?.aborted) {
          it.reject(new Error("aborted"));
          continue;
        }
        this.nextAt = this.o.now() + this.o.minGapMs;
        try {
          it.resolve(await it.task());
        } catch (e) {
          const rl = rateLimitOf(e);
          if (rl.limited && it.attempts < this.o.maxRetries && !it.signal?.aborted) {
            this.limitedCount++;
            const backoff = Math.max(rl.retryAfterMs ?? 0, this.o.baseBackoffMs * 2 ** it.attempts);
            it.attempts++;
            this.nextAt = Math.max(this.nextAt, this.o.now() + backoff);
            this.items.unshift(it);
          } else it.reject(e);
        }
      }
    } finally {
      this.running = false;
    }
  }
}
