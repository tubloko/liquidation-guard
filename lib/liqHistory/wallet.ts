// Per-wallet liquidation history, computed in the browser for the wallet on screen and never stored by the server.
// Window: the last LOOKBACK_DAYS; caps per venue below, every cap shown in the card ("checked N of M").
//
// Solana wallet (calls go through the user's own RPC or /api/rpc, whose allow-list has exactly these shapes):
//   Jupiter Perps  the wallet's 12 position PDAs (packages/core/src/jupiter/pdas.ts) → 1 getMultipleAccounts (which exist) → 1
//                  getSignaturesForAddress per existing PDA → getTransaction for the newest successful ones (cap) →
//                  LiquidateFullPositionEvent of that position.
//   Kamino         the wallet's obligations (the discovery scan of packages/core/src/lending/wallet.ts) → signatures → transactions →
//                  the liquidate instruction on that obligation + klend's log lines.
//   marginfi       the wallet's main-group accounts (same) → signatures → transactions → the account's liquidation events.
//   GMTrade        GMTrade's public indexer: the wallet's TradeEvents with a liquidation fee (1 request) + 1
//                  getMultipleAccounts for the market names.
//   Jupiter Lend   not available: a liquidation absorbs a range of ticks and never touches the position account.
//   Phoenix        not available: no documented liquidation history and no decoded liquidation event.
// EVM wallet: Hyperliquid's Info API (userFillsByTime pages + userNonFundingLedgerUpdates).
import { walletPositionPdas } from "@kroklabs/core/jupiter/pdas";
import { KLEND_PROGRAM, OBLIGATION_SIZE } from "@kroklabs/core/lending/kamino";
import { ACCOUNT_SIZE, MARGINFI_GROUP, MARGINFI_PROGRAM } from "@kroklabs/core/lending/marginfi";
import { isRateLimit, KEYS_ONLY, type LendingIo } from "@kroklabs/core/lending/wallet";
import { marketPda } from "@kroklabs/core/gmtrade/wallet";
import { decodeMarket } from "@kroklabs/core/gmtrade/layout";
import { jupiterLiquidations } from "./jupiter";
import { kaminoLiquidations } from "./kamino";
import { marginfiLiquidations } from "./marginfi";
import { gmtradeEvent, gmtradeQuery, type GmTradeEvent } from "./gmtrade";
import { hyperliquidLiquidations, type HlFill, type HlLedger } from "./hyperliquid";
import type { TxJson } from "./txjson";
import { byTimeDesc, type LiqCoverage, type LiqEvent, type LiqVenue } from "./types";

export const LOOKBACK_DAYS = 90;
/** Transactions decoded per venue and wallet, newest first. */
export const TX_CAP: Record<"jupiter" | "kamino" | "marginfi", number> = { jupiter: 40, kamino: 30, marginfi: 30 };
/** Hyperliquid keeps a user's 10,000 latest fills; 2,000 per page. */
export const HL_MAX_PAGES = 5;
export const UNAVAILABLE: Partial<Record<LiqVenue | "phoenix", string>> = {
  jlend: "Jupiter Lend liquidates by price range, not by position: a wallet's liquidations are not in its own history.",
  phoenix: "Phoenix publishes no liquidation history.",
};

export interface SigInfo { signature: string; blockTime: number | null; err: unknown }

export interface HistoryIo {
  rpc<T>(method: string, params: unknown[]): Promise<T>;
  lending: LendingIo;
  /** POST to GMTrade's indexer; returns the parsed JSON. */
  gmtrade(body: string): Promise<unknown>;
  /** Hyperliquid Info request. */
  hl(body: Record<string, unknown>): Promise<unknown>;
  nowSec(): number;
}

export interface HistoryResult { events: LiqEvent[]; coverage: LiqCoverage[]; sinceSec: number }
export type Progress = (done: number, total: number) => void;

/** Runs `fn` over `items` with at most `n` in flight. */
async function pool<T, R>(items: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}

/** The cockpit's own discovery shares the per-network scan budget: on a rate limit, wait and try again (3 times). */
export async function afterLimit<T>(fn: () => Promise<T>, waitsMs: readonly number[] = [4000, 10000, 20000], sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= waitsMs.length || !isRateLimit(e)) throw e;
      await sleep(waitsMs[i]);
    }
  }
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 120);

/** Successful signatures of `accounts` since `sinceSec`, newest first, each with the account it came from. */
async function signatures(io: HistoryIo, accounts: string[], sinceSec: number): Promise<{ sig: string; time: number; account: string }[]> {
  const lists = await pool(accounts, 3, async (a) => {
    const s = await io.rpc<SigInfo[]>("getSignaturesForAddress", [a, { limit: 1000, commitment: "confirmed" }]);
    return s.filter((x) => x.err === null && x.blockTime !== null && x.blockTime >= sinceSec).map((x) => ({ sig: x.signature, time: x.blockTime!, account: a }));
  });
  const seen = new Set<string>();
  return lists
    .flat()
    .sort((a, b) => b.time - a.time)
    .filter((x) => (seen.has(x.sig) ? false : (seen.add(x.sig), true)));
}

/** One chain venue: list, cap, decode; events whose account is one of `accounts`. */
async function chainVenue(
  io: HistoryIo,
  venue: "jupiter" | "kamino" | "marginfi",
  accounts: string[],
  sinceSec: number,
  decode: (tx: TxJson, sig: string) => LiqEvent[],
  tick: () => void,
): Promise<{ events: LiqEvent[]; coverage: LiqCoverage }> {
  if (!accounts.length) return { events: [], coverage: { venue, listed: 0, checked: 0, partial: false } };
  const sigs = await signatures(io, accounts, sinceSec);
  const pick = sigs.slice(0, TX_CAP[venue]);
  const mine = new Set(accounts);
  const events: LiqEvent[] = [];
  let checked = 0;
  let failed = 0;
  await pool(pick, 2, async (s) => {
    try {
      const tx = await io.rpc<TxJson | null>("getTransaction", [s.sig, { encoding: "json", maxSupportedTransactionVersion: 1, commitment: "confirmed" }]);
      if (tx) events.push(...decode(tx, s.sig).filter((e) => e.account && mine.has(e.account)));
      checked++;
    } catch {
      failed++;
    } finally {
      tick();
    }
  });
  return {
    events,
    coverage: { venue, listed: sigs.length, checked, partial: sigs.length > checked, error: failed ? `${failed} transactions could not be read` : undefined },
  };
}

export async function solanaHistory(owner: string, io: HistoryIo, onProgress?: Progress): Promise<HistoryResult> {
  const sinceSec = io.nowSec() - LOOKBACK_DAYS * 86400;
  let done = 0;
  let total = 3; // listing steps
  const tick = () => onProgress?.(++done, total);
  const coverage: LiqCoverage[] = [];
  const events: LiqEvent[] = [];

  const pdas = walletPositionPdas(owner).map((p) => p.pubkey);
  const listJupiter = afterLimit(() => io.lending.gma(pdas)).then((d) => pdas.filter((_, i) => d[i] !== null));
  const listKamino = afterLimit(() => io.lending.gpa(KLEND_PROGRAM, [{ dataSize: OBLIGATION_SIZE }, { memcmp: { offset: 64, bytes: owner } }], KEYS_ONLY)).then((r) => r.map((a) => a.pubkey));
  const listMarginfi = afterLimit(() =>
    io.lending.gpa(MARGINFI_PROGRAM, [{ dataSize: ACCOUNT_SIZE }, { memcmp: { offset: 8, bytes: MARGINFI_GROUP } }, { memcmp: { offset: 40, bytes: owner } }], KEYS_ONLY),
  ).then((r) => r.map((a) => a.pubkey));
  const lists = await Promise.allSettled([listJupiter, listKamino, listMarginfi]);
  const venues = ["jupiter", "kamino", "marginfi"] as const;
  const accounts = lists.map((r) => (r.status === "fulfilled" ? r.value : null));
  total += accounts.reduce((s, a, i) => s + (a ? Math.min(TX_CAP[venues[i]], 1000) : 0), 0);
  done += 3;
  onProgress?.(done, total);
  const decoders = { jupiter: jupiterLiquidations, kamino: kaminoLiquidations, marginfi: marginfiLiquidations };
  const gm = gmtradeHistory(owner, io, sinceSec).catch((e) => ({ events: [] as LiqEvent[], coverage: { venue: "gmtrade" as const, listed: 0, checked: 0, partial: true, error: errText(e) } }));
  // Venues one after another: the shared RPC budget is per network, and one venue's burst should not starve the next.
  for (let i = 0; i < venues.length; i++) {
    const a = accounts[i];
    if (!a) {
      coverage.push({ venue: venues[i], listed: 0, checked: 0, partial: true, error: errText((lists[i] as PromiseRejectedResult).reason) });
      continue;
    }
    try {
      const r = await chainVenue(io, venues[i], a, sinceSec, decoders[venues[i]], tick);
      events.push(...r.events);
      coverage.push(r.coverage);
    } catch (e) {
      coverage.push({ venue: venues[i], listed: 0, checked: 0, partial: true, error: errText(e) });
    }
  }
  const g = await gm;
  events.push(...g.events);
  coverage.push(g.coverage);
  coverage.push({ venue: "jlend", listed: 0, checked: 0, partial: false, unavailable: UNAVAILABLE.jlend });
  onProgress?.(total, total);
  return { events: events.sort(byTimeDesc), coverage, sinceSec };
}

export async function gmtradeHistory(owner: string, io: HistoryIo, sinceSec: number): Promise<{ events: LiqEvent[]; coverage: LiqCoverage }> {
  const LIMIT = 200;
  const j = (await io.gmtrade(gmtradeQuery({ limit: LIMIT, user: owner, sinceIso: new Date(sinceSec * 1000).toISOString() }))) as { data?: { tradeEvents?: GmTradeEvent[] }; errors?: unknown[] };
  const rows = j?.data?.tradeEvents;
  if (!Array.isArray(rows)) throw new Error("GMTrade indexer: unexpected answer");
  const tokens = [...new Set(rows.map((r) => r.marketToken).filter((t) => typeof t === "string"))];
  const names = new Map<string, string>();
  if (tokens.length) {
    const keys = tokens.map(marketPda);
    const data = await io.lending.gma(keys);
    data.forEach((b, i) => {
      if (!b) return;
      try {
        names.set(tokens[i], decodeMarket(keys[i], b).name);
      } catch {}
    });
  }
  const events = rows.map((r) => gmtradeEvent(r, (t) => names.get(t))).filter((e): e is LiqEvent => !!e && e.account === owner);
  return { events, coverage: { venue: "gmtrade", listed: rows.length, checked: rows.length, partial: rows.length >= LIMIT } };
}

export async function hyperliquidHistory(user: string, io: HistoryIo, onProgress?: Progress): Promise<HistoryResult> {
  const sinceSec = io.nowSec() - LOOKBACK_DAYS * 86400;
  const fills: HlFill[] = [];
  let start = sinceSec * 1000;
  let partial = false;
  for (let page = 0; page < HL_MAX_PAGES; page++) {
    onProgress?.(page, HL_MAX_PAGES + 1);
    const r = (await io.hl({ type: "userFillsByTime", user, startTime: start, aggregateByTime: false })) as HlFill[];
    if (!Array.isArray(r)) throw new Error("Hyperliquid: unexpected fills answer");
    fills.push(...r);
    if (r.length < 2000) break;
    const last = Math.max(...r.map((f) => f.time));
    if (!(last > start)) break;
    start = last; // inclusive: the boundary fill may repeat; deduplicated below by trade id
    if (page === HL_MAX_PAGES - 1) partial = true;
  }
  const seen = new Set<string>();
  const uniq = fills.filter((f) => {
    const k = `${(f as { tid?: number }).tid ?? ""}|${f.hash}|${f.time}|${f.sz}|${f.px}`;
    return seen.has(k) ? false : (seen.add(k), true);
  });
  const ledger = (await io.hl({ type: "userNonFundingLedgerUpdates", user, startTime: sinceSec * 1000 })) as HlLedger[];
  if (!Array.isArray(ledger)) throw new Error("Hyperliquid: unexpected ledger answer");
  onProgress?.(1, 1);
  const events = hyperliquidLiquidations(user, uniq, ledger).filter((e) => e.time >= sinceSec);
  return {
    events: events.sort(byTimeDesc),
    coverage: [{ venue: "hyperliquid", listed: uniq.length, checked: uniq.length, partial }],
    sinceSec,
  };
}
