// Ask Krok's store: one Upstash REST pipeline per round trip (the same adapter as the metrics, lib/metrics/metrics.ts),
// a wrapper that counts commands (plan §5: ≤ 10 per answered question, asserted in tests and measured by the eval),
// and an in-memory Redis subset for tests and the eval (the commands Ask uses, with expiry).
import type { Cmd, MetricsStore } from "../metrics/metrics";
export type { Cmd } from "../metrics/metrics";

export type AskStore = MetricsStore;

export interface CountingStore extends AskStore {
  /** Commands sent so far, and round trips. */
  readonly commands: number;
  readonly trips: number;
  /** Command names in order (tests). */
  readonly log: string[];
}

export function countingStore(inner: AskStore): CountingStore {
  let commands = 0, trips = 0;
  const log: string[] = [];
  return {
    get commands() {
      return commands;
    },
    get trips() {
      return trips;
    },
    log,
    async pipeline(cmds: Cmd[]) {
      if (!cmds.length) return [];
      commands += cmds.length;
      trips++;
      log.push(...cmds.map((c) => String(c[0]).toUpperCase()));
      return inner.pipeline(cmds);
    },
  };
}

/** The Redis commands Ask sends, in memory (strings and lists, EX / NX, TTL). `now` drives expiry. */
export function memoryStore(now: () => number = Date.now): AskStore & { dump(): Map<string, string | string[]>; ttl(key: string): number } {
  const data = new Map<string, { v: string | string[]; exp: number | null }>();
  const live = (k: string) => {
    const e = data.get(k);
    if (e && e.exp !== null && e.exp <= now()) data.delete(k);
    return data.get(k);
  };
  const int = (k: string) => {
    const e = live(k);
    if (e && Array.isArray(e.v)) throw new Error("WRONGTYPE");
    const n = e ? Number(e.v) : 0;
    if (!Number.isInteger(n)) throw new Error("not an integer");
    return n;
  };
  const exec = (c: Cmd): unknown => {
    const [name, ...a] = c;
    const op = String(name).toUpperCase();
    const k = String(a[0]);
    switch (op) {
      case "GET": {
        const e = live(k);
        return e ? (Array.isArray(e.v) ? (() => { throw new Error("WRONGTYPE"); })() : e.v) : null;
      }
      case "SET": {
        const opts = a.slice(2).map((x) => String(x).toUpperCase());
        if (opts.includes("NX") && live(k)) return null;
        const ex = opts.indexOf("EX");
        const keep = opts.includes("KEEPTTL") ? live(k)?.exp ?? null : null;
        data.set(k, { v: String(a[1]), exp: ex >= 0 ? now() + Number(a[2 + ex + 1]) * 1000 : keep });
        return "OK";
      }
      case "INCR":
      case "INCRBY":
      case "DECR": {
        const by = op === "INCR" ? 1 : op === "DECR" ? -1 : Number(a[1]);
        const v = int(k) + by;
        data.set(k, { v: String(v), exp: live(k)?.exp ?? null });
        return v;
      }
      case "RPUSH": {
        const e = live(k);
        const list = e && Array.isArray(e.v) ? e.v : [];
        list.push(...a.slice(1).map(String));
        data.set(k, { v: list, exp: e?.exp ?? null });
        return list.length;
      }
      case "LRANGE": {
        const e = live(k);
        if (!e) return [];
        const list = e.v as string[];
        const s = Number(a[1]), t = Number(a[2]);
        return list.slice(s, t < 0 ? list.length + t + 1 : t + 1);
      }
      case "EXPIRE": {
        const e = live(k);
        if (!e) return 0;
        e.exp = now() + Number(a[1]) * 1000;
        return 1;
      }
      case "DEL":
        return data.delete(k) ? 1 : 0;
      case "GETDEL": {
        const e = live(k);
        if (!e) return null;
        data.delete(k);
        return e.v;
      }
      default:
        throw new Error(`memoryStore: ${op} not supported`);
    }
  };
  return {
    async pipeline(cmds) {
      return cmds.map(exec);
    },
    dump() {
      const out = new Map<string, string | string[]>();
      for (const k of [...data.keys()]) {
        const e = live(k);
        if (e) out.set(k, e.v);
      }
      return out;
    },
    ttl(key) {
      const e = live(key);
      return !e ? -2 : e.exp === null ? -1 : Math.round((e.exp - now()) / 1000);
    },
  };
}
