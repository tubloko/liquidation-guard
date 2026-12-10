// Per-wallet lending positions: Kamino (every klend market), marginfi (main group) and Jupiter Lend, read from chain
// with the same decoders and liquidation rules as the market-wide lending levels (./kamino.ts, ./marginfi.ts,
// ./jlend.ts, ./exposure.ts; parity in docs/lending-levels.md and docs/lending-positions.md). I/O is injected.
//
// Two steps:
//   discover(owner)  which accounts the wallet has (changes rarely; the browser repeats it every 5 min):
//     Kamino       1 x getProgramAccounts  klend, dataSize = Obligation, memcmp owner @64      (keys only)
//     marginfi     1 x getProgramAccounts  marginfi, dataSize = Account, group @8, authority @40 (keys only)
//     Jupiter Lend 1 x getTokenAccountsByOwner (SPL Token, 72-byte slice) -> amount-1 tokens;
//                  1 x getMultipleAccounts of those mints -> bare NFT mints (supply 1, 0 decimals, no authorities);
//                  1 x getProgramAccounts per such mint: Position discriminator @0, position mint @14 (keys only).
//                  The position mint has no metadata and no authority, so the mint itself is the only link; a mint
//                  is resolved once and remembered (mint -> position never changes).
//   readWallets(owners)  every account of every wallet plus what they depend on, in as few getMultipleAccounts as
//     the 100-key limit allows (usually ONE per refresh for all wallets): obligations, marginfi accounts, positions,
//     their reserves / markets / banks / bank oracle accounts / vault config, state, metadata and tick accounts, and
//     the Kamino reserves that price Jupiter Lend mints. Keys needed last time are requested up front ("hints"), so a
//     second round happens only when a position moved into a new reserve, bank or vault.
//     The Kamino main-market reserve list (mint -> reserve, a 32-byte slice of 58 accounts) is read once per 30 min,
//     only when a Jupiter Lend position needs prices.
// Fail closed: a protocol that cannot be discovered for a wallet is listed in `failed` (never "no positions"); a
// position that cannot be priced is shown as unknown, never as safe.
import { PublicKey } from "@solana/web3.js";
import type { LendingProtocol } from "./protocols.ts";
import { riskState, type RiskState } from "../risk-core/types.ts";
import { kaminoLiqCost, marginfiPremium, restoreLiqCost, scaleAtLiq, type LiqCost } from "../risk-core/liqCost.ts";
import { b58encode } from "../tx/base58.ts";
import { Le } from "./bytes.ts";
import { solLiquidation, type Exposure } from "./exposure.ts";
import { isPartlySol, isSolGroup, SOL_MINT } from "./groups.ts";
import * as J from "./jlend.ts";
import * as K from "./kamino.ts";
import * as M from "./marginfi.ts";
import { tokenSymbol } from "./tokens.ts";
import type { KState, WeightedLeg } from "../kamino/math.ts";
import { stateOf } from "../marginfi/state.ts";

export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
/** Kamino main market's SOL reserve and marginfi's plain Pyth SOL bank: the SOL reference price of each protocol
 *  (checked at run time: a key whose account is not that reserve / bank gives no reference, never a guessed one). */
export const KAMINO_SOL_RESERVE = "d4A2prbA2whesmvHaL88BH6Ewn5N4bTSU2Ze8P6Bc4Q";
export const MARGINFI_SOL_BANK = "CCKtUs6Cgwo4aaQUmBPmyoApH2gUDErxNZCAntD6LYGh";
/** Byte slice of getTokenAccountsByOwner: mint @0, amount @64. */
export const TOKEN_SLICE = { offset: 0, length: 72 } as const;
/** Kamino reserve list slice: the mint (@128). */
export const RESERVE_MINT_SLICE = { offset: 128, length: 32 } as const;
/** Keys only (discovery). */
export const KEYS_ONLY = { offset: 0, length: 0 } as const;
export const JLEND_POSITION_SIZE = 71;
/** Position mint offset inside a Jupiter Lend Position account. */
export const JLEND_POSITION_MINT_AT = 14;
/** Above this many candidate NFT mints in one wallet, Jupiter Lend discovery gives up for it (each costs one call). */
export const MAX_NFT_CANDIDATES = 12;
/** A protocol price older than this makes the position unknown (the program refreshes prices before liquidating). */
export const MAX_PRICE_AGE_S = 30 * 60;
/** Above this the row shows its price age ("price 4 min old"). Pyth push feeds of marginfi banks were measured at up
 *  to ~5 min between updates on 2026-12-08 (p90 ~4 min), so a shorter bound would flag normal rows. */
export const SHOW_PRICE_AGE_S = 120;
/** Above this a position is never shown as Safe (Unknown instead; Watch / Danger / Liquidated stay): in a fast move,
 *  numbers from minutes-old prices must not look safe. */
export const NO_SAFE_PRICE_AGE_S = 5 * 60;
export const MIN_DEBT_USD = 1;

export type Filter = { dataSize: number } | { memcmp: { offset: number; bytes: string } };
export interface LendingIo {
  gpa(program: string, filters: Filter[], slice: { offset: number; length: number }): Promise<{ pubkey: string; data: Uint8Array }[]>;
  /** SPL Token accounts of `owner` (TOKEN_SLICE bytes each). */
  tokenAccounts(owner: string): Promise<Uint8Array[]>;
  /** Any number of keys (the implementation splits by 100); null for a missing account. */
  gma(keys: string[]): Promise<(Uint8Array | null)[]>;
  /** Unix seconds (tests pin it). */
  nowSec?: () => number;
}

// ---- model ----------------------------------------------------------------------------------------------------------
export interface LendingLeg {
  mint: string;
  symbol: string;
  /** Whole tokens. */
  amount: number;
  /** At the protocol's price. */
  usd: number;
  /** SOL or a SOL liquid-staking token (moves with SOL in the SOL-move model). */
  sol: boolean;
}

/**
 * How a SOL price move acts on the position (./exposure.ts):
 *   sol-down / sol-up  liquidated if SOL falls / rises to `liqPrice`
 *   past               already past the protocol's threshold at its current prices
 *   hedged             SOL legs on both sides (LST loops) or covered by non-SOL collateral: no SOL price alone liquidates it
 *   no-sol-leg         no SOL leg at all (e.g. JUP against USDC): SOL does not move it
 *   jlp                a JLP leg (partly SOL): not placed on the SOL axis, as on the lending map
 *   unpriced           a leg has no on-chain price here: nothing is said about its risk
 *   in-liquidation     Jupiter Lend: its tick was liquidated; the program settles it through branches (not walked)
 */
export type Trigger = "sol-down" | "sol-up" | "past" | "hedged" | "no-sol-leg" | "jlp" | "unpriced" | "in-liquidation";

export interface LendingPosition {
  /** "kamino:<obligation>" | "marginfi:<account>" | "jlend:<position>" (the account is a protocol account of this wallet). */
  id: string;
  protocol: LendingProtocol;
  account: string;
  /** "Main market", "market 7u3H…", "Main group", "Vault 1". */
  market: string;
  /** Kamino: the lending market account. */
  marketAddress?: string;
  /** Kamino markets other than the main market: read with the same rule, but not compared with Kamino's API in the
   *  parity runs: such positions are returned, flagged so a UI can label them "not parity-checked". */
  notParityChecked?: boolean;
  collateral: LendingLeg[];
  debt: LendingLeg[];
  collateralUsd: number;
  debtUsd: number;
  /** Weighted collateral / weighted debt under the protocol's own rule: 1 = liquidation threshold. */
  health: number | null;
  /** 1 - 1 / health: how much the weighted collateral can lose (debt fixed) before the threshold. */
  buffer: number | null;
  /** Kamino: borrow-factor-adjusted debt / deposits; Jupiter Lend: tick debt / collateral. marginfi: null. */
  ltv: number | null;
  /** Kamino: liquidation LTV; Jupiter Lend: the vault's liquidation threshold. marginfi: null. */
  liqLtv: number | null;
  trigger: Trigger;
  /** The protocol's SOL price the legs were valued at (the reference of liqPrice and distance). */
  solPrice: number | null;
  /** SOL price that liquidates it (sol-down / sol-up only). */
  liqPrice: number | null;
  /** SOL move to the threshold as a fraction of solPrice (sol-down / sol-up; 0 when past; else null). */
  distance: number | null;
  /** Risk state of the SOL distance, of the health buffer when SOL does not trigger it, unknown when unpriced. */
  state: RiskState;
  /** Age of the oldest price used (s), when the protocol stores one. */
  priceAgeS: number | null;
  /** priceAgeS > SHOW_PRICE_AGE_S: the row shows the age. */
  stalePrice?: boolean;
  /** The four weighted sums of the protocol's rule at its current prices (./exposure.ts); null when unpriced. */
  exposure: Exposure | null;
  notes: string[];
  /** What a liquidation would cost at the liquidation price (an estimate; src/risk-core/liqCost.ts). Absent when unpriced. */
  liqCost?: LiqCost | null;
  /** Kamino, marginfi: the legs weighted by the protocol's rule, as the action sheets' fresh read builds them
   *  (../kamino/read.ts, ../marginfi/state.ts), for repay / deposit what-ifs (../kamino/math.ts). Absent when unpriced. */
  weighted?: KState;
}

export interface Discovery {
  /** When this discovery should count from (0: repeat it at the next refresh, e.g. after a rate limit). */
  at: number;
  kamino?: string[];
  marginfi?: string[];
  jlend?: string[];
  errors: Partial<Record<LendingProtocol, string>>;
  /** Time each protocol's list was last read successfully. */
  okAt?: Partial<Record<LendingProtocol, number>>;
  /** Re-listing failed and the previous list is used: the time that list was read (shown as "may be out of date"). */
  outdated?: Partial<Record<LendingProtocol, number>>;
  /** Not listed yet because the RPC rate-limited the scan: neither failed nor empty; retried at the next refresh. */
  pending?: Partial<Record<LendingProtocol, true>>;
  /** A scan was rate-limited: the loader stops listing further wallets until the next refresh. */
  rateLimited?: boolean;
}

/** An RPC refusal that means "slow down" (HTTP 429, our scan budget): queue, do not report a failure. */
export const isRateLimit = (e: unknown) => {
  const x = e as { status?: unknown; message?: unknown } | null;
  return x?.status === 429 || /\b429\b|rate limit/i.test(String(x?.message ?? ""));
};

export interface LendingWallet {
  positions: LendingPosition[];
  /** Accounts with collateral but no debt (< $1): not shown, counted. */
  depositOnly: number;
  /** Protocols that could not be read for this wallet (discovery or decode), with the reason. */
  failed: Partial<Record<LendingProtocol, string>>;
  /** Protocols whose position list could not be re-read: the list from this time is used (may miss new positions). */
  outdated?: Partial<Record<LendingProtocol, number>>;
  /** Protocols not listed yet (rate-limited): their positions are not known, neither failed nor empty. */
  pending?: Partial<Record<LendingProtocol, true>>;
}


const msg = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 160);
const enc = new TextEncoder();
const u16le = (n: number) => new Uint8Array([n & 0xff, (n >> 8) & 0xff]);
const u32le = (n: number) => new Uint8Array([n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff]);
const keyBytesEqual = (b: Uint8Array, o: number, key: string) => b.length >= o + 32 && b58encode(b.subarray(o, o + 32)) === key;

// ---- PDAs (Jupiter Lend vaults program; seeds as in @jup-ag/lend 1.0.0 dist/shared, MIT) --------------------------
const pdaCache = new Map<string, string>();
function pda(seeds: Uint8Array[], tag: string): string {
  let v = pdaCache.get(tag);
  if (!v) {
    v = PublicKey.findProgramAddressSync(seeds, new PublicKey(J.JLEND_VAULTS_PROGRAM))[0].toBase58();
    pdaCache.set(tag, v);
  }
  return v;
}
export const jlVaultConfig = (id: number) => pda([enc.encode("vault_config"), u16le(id)], `c${id}`);
export const jlVaultState = (id: number) => pda([enc.encode("vault_state"), u16le(id)], `s${id}`);
export const jlVaultMetadata = (id: number) => pda([enc.encode("vault_metadata"), u16le(id)], `m${id}`);
export const jlTick = (id: number, tick: number) => pda([enc.encode("tick"), u16le(id), u32le(tick + J.MAX_TICK)], `t${id}:${tick}`);
export const jlPosition = (id: number, nft: number) => pda([enc.encode("position"), u16le(id), u32le(nft)], `p${id}:${nft}`);

// ---- discovery ------------------------------------------------------------------------------------------------------
/** Position mint -> position account (or null: not a Jupiter Lend position). Never changes, so kept for the tab. */
const mintToPosition = new Map<string, string | null>();

/** A bare NFT mint as Jupiter Lend creates them: 82 bytes, no mint authority, supply 1, 0 decimals, no freeze authority. */
export function isBareNftMint(b: Uint8Array | null): boolean {
  if (!b || b.length !== 82) return false;
  const r = new Le(b);
  return r.u32(0) === 0 && r.u64n(36) === 1n && b[44] === 0 && b[45] === 1 && r.u32(46) === 0;
}

export async function discover(owner: string, io: LendingIo, prev?: Discovery, now = Date.now()): Promise<Discovery> {
  const out: Discovery = { at: now, errors: {}, okAt: {}, outdated: {}, pending: {} };
  let limited = false;
  const keep = (p: LendingProtocol, e: unknown) => {
    // A failed discovery keeps the previous list (accounts are still re-read, the card says the list may be out of
    // date); without one the protocol is failed, or pending when the RPC only asked to slow down.
    if (isRateLimit(e)) limited = true;
    if (prev?.[p]) {
      out[p] = prev[p];
      out.outdated![p] = prev.okAt?.[p] ?? prev.at;
      out.okAt![p] = prev.okAt?.[p] ?? prev.at;
    } else if (isRateLimit(e)) out.pending![p] = true;
    else out.errors[p] = msg(e);
  };
  const ok = (p: LendingProtocol) => (out.okAt![p] = now);
  try {
    out.kamino = (await io.gpa(K.KLEND_PROGRAM, [{ dataSize: K.OBLIGATION_SIZE }, { memcmp: { offset: 64, bytes: owner } }], KEYS_ONLY)).map((a) => a.pubkey);
    ok("kamino");
  } catch (e) {
    keep("kamino", e);
  }
  try {
    out.marginfi = (
      await io.gpa(M.MARGINFI_PROGRAM, [{ dataSize: M.ACCOUNT_SIZE }, { memcmp: { offset: 8, bytes: M.MARGINFI_GROUP } }, { memcmp: { offset: 40, bytes: owner } }], KEYS_ONLY)
    ).map((a) => a.pubkey);
    ok("marginfi");
  } catch (e) {
    keep("marginfi", e);
  }
  try {
    const tokens = await io.tokenAccounts(owner);
    const mints = [...new Set(tokens.filter((t) => t.length >= 72 && new Le(t).u64n(64) === 1n).map((t) => b58encode(t.subarray(0, 32))))];
    const unknown = mints.filter((m) => !mintToPosition.has(m));
    if (unknown.length) {
      const data = await io.gma(unknown);
      const bare = unknown.filter((m, i) => isBareNftMint(data[i]));
      unknown.forEach((m) => !bare.includes(m) && mintToPosition.set(m, null));
      if (bare.length > MAX_NFT_CANDIDATES) throw new Error(`${bare.length} candidate NFTs: too many to check one by one`);
      for (const m of bare) {
        const r = await io.gpa(J.JLEND_VAULTS_PROGRAM, [{ memcmp: { offset: 0, bytes: J.DISC.position } }, { memcmp: { offset: JLEND_POSITION_MINT_AT, bytes: m } }], KEYS_ONLY);
        mintToPosition.set(m, r[0]?.pubkey ?? null);
      }
    }
    out.jlend = mints.map((m) => mintToPosition.get(m)).filter((x): x is string => !!x);
    ok("jlend");
  } catch (e) {
    keep("jlend", e);
  }
  // Rate-limited: count this discovery from the previous one (or from 0), so it is repeated at the next refresh.
  if (limited) {
    out.at = prev?.at ?? 0;
    out.rateLimited = true;
  }
  return out;
}

// ---- batched read ---------------------------------------------------------------------------------------------------
/** Shared across wallets and refreshes: hints (keys needed last time) and the Kamino main-market reserve list. */
export interface ReadCache {
  hints: Set<string>;
  reserveList?: { at: number; byMint: Map<string, string[]> };
}
export const newReadCache = (): ReadCache => ({ hints: new Set() });
const RESERVE_LIST_MS = 30 * 60_000;

class Fetcher {
  readonly bytes = new Map<string, Uint8Array | null>();
  calls = 0;
  constructor(private io: LendingIo) {}
  async need(keys: Iterable<string>) {
    const missing = [...new Set(keys)].filter((k) => !this.bytes.has(k));
    if (!missing.length) return;
    this.calls += Math.ceil(missing.length / 100);
    const data = await this.io.gma(missing);
    missing.forEach((k, i) => this.bytes.set(k, data[i] ?? null));
  }
  get(k: string) {
    return this.bytes.get(k) ?? null;
  }
}

const tryParse = <T>(f: () => T): T | null => {
  try {
    return f();
  } catch {
    return null;
  }
};

/** Keys every discovered account depends on, from the bytes fetched so far (unknown dependencies are skipped). */
function dependencies(f: Fetcher, accounts: { kamino: string[]; marginfi: string[]; jlend: string[] }, cache: ReadCache): string[] {
  const out = new Set<string>(accounts.kamino.length || accounts.jlend.length ? [KAMINO_SOL_RESERVE] : []);
  for (const a of accounts.kamino) {
    const b = f.get(a);
    if (!b || b.length < K.OBLIGATION_SIZE) continue;
    out.add(b58encode(b.subarray(32, 64))); // lending market (elevation groups)
    const ob = tryParse(() => K.parseObligation(b));
    for (const x of [...(ob?.deposits ?? []), ...(ob?.borrows ?? [])]) out.add(x.reserve);
  }
  // Scope price feeds of every reserve read so far (Kamino legs, Jupiter Lend prices, the SOL reference).
  for (const [, b] of f.bytes) {
    if (!b || b.length !== K.RESERVE_SIZE) continue;
    const feed = tryParse(() => K.parseScopeConfig(b).feed);
    if (feed) out.add(feed);
  }
  const banks = new Set<string>(accounts.marginfi.length ? [MARGINFI_SOL_BANK] : []);
  for (const a of accounts.marginfi) {
    const b = f.get(a);
    const acct = b && b.length >= M.ACCOUNT_SIZE ? tryParse(() => M.parseAccount(b)) : null;
    for (const x of acct?.balances ?? []) banks.add(x.bank);
  }
  if (accounts.marginfi.length) out.add(M.FEE_STATE);
  for (const k of banks) {
    out.add(k);
    const bb = f.get(k);
    const bank = bb && bb.length >= M.BANK_SIZE ? tryParse(() => M.parseBank(k, bb)) : null;
    if (bank) for (const o of M.oracleAccountsFor(bank)) out.add(o);
  }
  for (const a of accounts.jlend) {
    const b = f.get(a);
    if (!b || b.length < JLEND_POSITION_SIZE) continue;
    const p = J.parsePosition(b);
    out.add(jlVaultConfig(p.vaultId)).add(jlVaultState(p.vaultId)).add(jlVaultMetadata(p.vaultId));
    if (!p.supplyOnly && p.tick !== J.MIN_TICK) out.add(jlTick(p.vaultId, p.tick));
    const cb = f.get(jlVaultConfig(p.vaultId));
    if (cb && cache.reserveList) {
      const c = J.parseVaultConfig(cb);
      for (const m of [c.supplyToken, c.borrowToken]) for (const r of cache.reserveList.byMint.get(m) ?? []) out.add(r);
    }
  }
  return [...out];
}

export interface ReadResultLending {
  wallets: Record<string, LendingWallet>;
  /** getMultipleAccounts calls (and the reserve-list getProgramAccounts, when it ran) of this read. */
  calls: { gma: number; gpa: number };
}

/**
 * Reads every discovered account of `wallets` and computes their positions. A wallet whose discovery failed for a
 * protocol carries that failure; a decode failure of one account fails that protocol for that wallet only.
 */
export async function readWallets(wallets: { owner: string; discovery: Discovery }[], io: LendingIo, cache: ReadCache = newReadCache()): Promise<ReadResultLending> {
  const f = new Fetcher(io);
  let gpaCalls = 0;
  const nowSec = io.nowSec?.() ?? Math.floor(Date.now() / 1000);
  const all = { kamino: [] as string[], marginfi: [] as string[], jlend: [] as string[] };
  for (const w of wallets) for (const p of ["kamino", "marginfi", "jlend"] as const) all[p].push(...(w.discovery[p] ?? []));
  const anyJl = all.jlend.length > 0;
  if (anyJl && (!cache.reserveList || Date.now() - cache.reserveList.at > RESERVE_LIST_MS)) {
    gpaCalls++;
    try {
      const list = await io.gpa(K.KLEND_PROGRAM, [{ dataSize: K.RESERVE_SIZE }, { memcmp: { offset: 32, bytes: K.KAMINO_MAIN_MARKET } }], RESERVE_MINT_SLICE);
      const byMint = new Map<string, string[]>();
      for (const a of list) {
        const m = b58encode(a.data.subarray(0, 32));
        byMint.set(m, [...(byMint.get(m) ?? []), a.pubkey]);
      }
      cache.reserveList = { at: Date.now(), byMint };
    } catch {
      // Jupiter Lend positions are then shown unpriced (unknown), with the reason; an older list is still used.
    }
  }
  // Round 1: the accounts plus last time's dependencies; then until nothing new is needed (max 3 more rounds).
  await f.need([...all.kamino, ...all.marginfi, ...all.jlend, ...[...cache.hints]]);
  for (let i = 0; i < 3; i++) {
    const before = f.bytes.size;
    await f.need(dependencies(f, all, cache));
    if (f.bytes.size === before) break;
  }
  cache.hints = new Set(dependencies(f, all, cache));
  const ctx = buildContext(f, nowSec);
  const out: Record<string, LendingWallet> = {};
  for (const w of wallets) {
    const lw: LendingWallet = { positions: [], depositOnly: 0, failed: { ...w.discovery.errors } };
    if (w.discovery.outdated && Object.keys(w.discovery.outdated).length) lw.outdated = { ...w.discovery.outdated };
    if (w.discovery.pending && Object.keys(w.discovery.pending).length) lw.pending = { ...w.discovery.pending };
    for (const a of w.discovery.kamino ?? []) addOrFail(lw, "kamino", () => kaminoPosition(a, w.owner, f, ctx));
    for (const a of w.discovery.marginfi ?? []) addOrFail(lw, "marginfi", () => marginfiPosition(a, w.owner, f, ctx));
    for (const a of w.discovery.jlend ?? []) addOrFail(lw, "jlend", () => jlendPosition(a, f, ctx));
    lw.positions.sort((x, y) => (x.distance ?? x.buffer ?? Infinity) - (y.distance ?? y.buffer ?? Infinity));
    out[w.owner] = lw;
  }
  return { wallets: out, calls: { gma: f.calls, gpa: gpaCalls } };
}

function addOrFail(lw: LendingWallet, p: LendingProtocol, fn: () => LendingPosition | "deposit-only" | null) {
  try {
    const r = fn();
    if (r === "deposit-only") lw.depositOnly++;
    else if (r) lw.positions.push(r);
  } catch (e) {
    lw.failed[p] = lw.failed[p] ?? msg(e);
  }
}

// ---- shared prices --------------------------------------------------------------------------------------------------
interface Ctx {
  nowSec: number;
  reserves: Map<string, K.KReserve>;
  kaminoSol: K.KReserve | null;
  banks: Map<string, M.MBank>;
  bankPrices: Map<string, { price: number; conf: number } | null>;
  marginfiSol: { price: number; publishTime: number } | null;
  /** mint -> { price, ts, name } from Kamino main-market reserves (newest refresh wins). */
  mintPrice: Map<string, { price: number; ts: number; name: string }>;
  /** marginfi FeeState liquidation max fee (receivership premium cap), null when not read. */
  marginfiMaxFee: number | null;
}

function buildContext(f: Fetcher, nowSec: number): Ctx {
  const reserves = new Map<string, K.KReserve>();
  const banks = new Map<string, M.MBank>();
  for (const [k, b] of f.bytes) {
    if (!b) continue;
    if (b.length === K.RESERVE_SIZE) {
      const r = tryParse(() => K.parseReserve(k, b));
      if (r) reserves.set(k, withScopePrice(r, b, f));
    } else if (b.length === M.BANK_SIZE) {
      const r = tryParse(() => M.parseBank(k, b));
      if (r) banks.set(k, r);
    }
  }
  const ks = reserves.get(KAMINO_SOL_RESERVE);
  const kaminoSol = ks && ks.mint === SOL_MINT && ks.market === K.KAMINO_MAIN_MARKET && ks.price > 0 ? ks : null;
  const kaminoRate = (rb: Uint8Array) => {
    const r = tryParse(() => K.parseReserve("", rb));
    return r && r.ctokenSupply ? (r.available + r.borrowed - r.fees) / r.ctokenSupply : null;
  };
  const bankPrices = new Map<string, { price: number; conf: number } | null>();
  for (const B of banks.values()) bankPrices.set(B.address, tryParse(() => M.bankPrice(B, (key) => f.get(key), kaminoRate)));
  const sb = banks.get(MARGINFI_SOL_BANK);
  const sbp = sb && sb.mint === SOL_MINT && sb.setup === "PythPushOracle" ? bankPrices.get(MARGINFI_SOL_BANK) : null;
  const pyth = sb ? M.parsePythPush(f.get(sb.oracleKeys[0]) ?? new Uint8Array()) : null;
  const marginfiSol = sbp && pyth ? { price: sbp.price, publishTime: pyth.publishTime } : null;
  const mintPrice = new Map<string, { price: number; ts: number; name: string }>();
  for (const r of reserves.values()) {
    if (r.market !== K.KAMINO_MAIN_MARKET || !(r.price > 0)) continue;
    const cur = mintPrice.get(r.mint);
    if (!cur || r.priceTs > cur.ts) mintPrice.set(r.mint, { price: r.price, ts: r.priceTs, name: r.name });
  }
  return { nowSec, reserves, kaminoSol, banks, bankPrices, marginfiSol, mintPrice, marginfiMaxFee: M.parseFeeStateMaxFee(f.get(M.FEE_STATE)) };
}

/**
 * The reserve at its Scope price (the price refresh_reserve would write now, ./kamino.ts scopeChainPrice) when its
 * chain resolves; else its cached price and refresh time, as stored.
 */
function withScopePrice(r: K.KReserve, bytes: Uint8Array, f: Fetcher): K.KReserve {
  const cfg = tryParse(() => K.parseScopeConfig(bytes));
  const feed = cfg?.feed ? f.get(cfg.feed) : null;
  const p = feed && cfg ? K.scopeChainPrice(feed, cfg.chain) : null;
  return p ? { ...r, price: p.price, priceTs: p.ts } : r;
}

// ---- position from an exposure (shared by the three protocols) ------------------------------------------------------
function finish(
  base: Omit<LendingPosition, "health" | "buffer" | "trigger" | "liqPrice" | "distance" | "state" | "solPrice" | "notes" | "exposure"> & { notes?: string[] },
  e: Exposure,
  solPrice: number | null,
  stale: string | null,
): LendingPosition {
  const wColl = e.collSol + e.collOther;
  const wDebt = e.debtSol + e.debtOther;
  const health = wDebt > 0 ? wColl / wDebt : null;
  const buffer = health !== null ? 1 - 1 / health : null;
  const notes = [...(base.notes ?? [])];
  let trigger: Trigger;
  let liqPrice: number | null = null;
  let distance: number | null = null;
  if (health !== null && health <= 1) {
    trigger = "past";
    distance = 0;
  } else if (e.partlySolLeg) trigger = "jlp";
  else if (e.collSol === 0 && e.debtSol === 0) trigger = "no-sol-leg";
  else if (!(solPrice && solPrice > 0)) {
    trigger = "unpriced";
    notes.push("The protocol's SOL price could not be read, so the SOL liquidation price is not shown.");
  } else {
    const r = solLiquidation(e, solPrice);
    if (r.kind === "down" || r.kind === "up") {
      trigger = r.kind === "down" ? "sol-down" : "sol-up";
      liqPrice = r.liq;
      distance = r.kind === "down" ? 1 - r.k : r.k - 1;
    } else if (r.kind === "now") {
      trigger = "past";
      distance = 0;
    } else trigger = "hedged";
  }
  let state: RiskState =
    trigger === "past" ? "liquidated" : trigger === "unpriced" ? "unknown" : distance !== null ? riskState(distance) : riskState(buffer);
  const age = base.priceAgeS;
  if (stale && state !== "liquidated") {
    state = "unknown";
    notes.push(stale);
  } else if (age !== null && age > NO_SAFE_PRICE_AGE_S && state === "safe") {
    state = "unknown";
    notes.push(`The oldest price used is ${Math.round(age / 60)} min old: not shown as Safe until it is refreshed.`);
  }
  const stalePrice = age !== null && age > SHOW_PRICE_AGE_S;
  if (trigger === "jlp") notes.push("A JLP leg: JLP holds SOL next to BTC, ETH and stables, so its SOL share is not modelled; the risk shown is the health buffer.");
  if (trigger === "hedged") notes.push("SOL (or LST) legs on both sides, or debt covered by non-SOL collateral: no SOL price alone liquidates it; the risk shown is the health buffer (e.g. an LST depeg or interest).");
  if (trigger === "no-sol-leg") notes.push("No SOL leg: SOL does not move this position; the risk shown is the health buffer.");
  return { ...base, health, buffer, trigger, solPrice, liqPrice, distance, state, exposure: e, notes, ...(stalePrice ? { stalePrice } : null) };
}

const unpricedPosition = (
  base: Omit<LendingPosition, "health" | "buffer" | "trigger" | "liqPrice" | "distance" | "state" | "solPrice" | "notes" | "ltv" | "liqLtv" | "priceAgeS" | "exposure">,
  why: string,
  trigger: Trigger = "unpriced",
): LendingPosition => ({ ...base, health: null, buffer: null, ltv: null, liqLtv: null, trigger, solPrice: null, liqPrice: null, distance: null, state: "unknown", priceAgeS: null, exposure: null, notes: [why] });

/** The position with its liquidation cost at its liquidation price (SOL legs scaled to it when SOL triggers it). */
function withCost(p: LendingPosition, cost: (k: number) => LiqCost | null): LendingPosition {
  if (p.exposure === null || p.trigger === "unpriced" || p.trigger === "in-liquidation") return p;
  const k = p.liqPrice !== null && p.solPrice ? p.liqPrice / p.solPrice : 1;
  try {
    return { ...p, liqCost: cost(k) };
  } catch {
    return { ...p, liqCost: null };
  }
}

/** Restore-to-threshold inputs from the protocol's weighted sums: average weights stay put when prices move. */
const restoreInputs = (p: LendingPosition, k: number) => {
  const e = p.exposure!;
  return {
    debtUsd: scaleAtLiq(p.debt, k).reduce((s, x) => s + x, 0),
    wA: e.collateralUsd > 0 ? (e.collSol + e.collOther) / e.collateralUsd : NaN,
    wL: e.debtUsd > 0 ? (e.debtSol + e.debtOther) / e.debtUsd : NaN,
  };
};

const tooOld = (ageS: number | null, what: string) => (ageS !== null && ageS > MAX_PRICE_AGE_S ? `${what} is ${Math.round(ageS / 60)} min old: the numbers may be out of date, so the risk is shown as Unknown.` : null);

// ---- Kamino ---------------------------------------------------------------------------------------------------------
function kaminoPosition(addr: string, owner: string, f: Fetcher, ctx: Ctx): LendingPosition | "deposit-only" | null {
  const b = f.get(addr);
  if (!b) return null; // closed since discovery
  if (b.length !== K.OBLIGATION_SIZE || !keyBytesEqual(b, 64, owner)) throw new Error("Kamino: account is not this wallet's obligation");
  const market = b58encode(b.subarray(32, 64));
  const ob = K.parseObligation(b);
  const mb = f.get(market);
  const groups = K.parseElevationGroups(mb ?? new Uint8Array());
  if (ob.elevationGroup && !groups.has(ob.elevationGroup)) throw new Error("Kamino: elevation group not found in the market");
  const legs = (xs: { reserve: string; tokens: number }[]) =>
    xs.map(({ reserve, tokens }) => {
      const r = ctx.reserves.get(reserve);
      if (!r) throw new Error("Kamino: reserve not read");
      return { mint: r.mint, symbol: tokenSymbol(r.mint, r.name), amount: tokens, usd: tokens * r.price, sol: isSolGroup(r.mint) };
    });
  const tok = (reserve: string, f2: (r: K.KReserve) => number) => {
    const r = ctx.reserves.get(reserve);
    if (!r) throw new Error("Kamino: reserve not read");
    return f2(r);
  };
  const depRes = ob.deposits.filter((d) => d.ctokens > 0).map((d) => ctx.reserves.get(d.reserve));
  const borRes = ob.borrows.filter((x) => x.borrowedSf > 0).map((x) => ctx.reserves.get(x.reserve));
  const collateral = legs(
    ob.deposits.filter((d) => d.ctokens > 0).map((d) => ({ reserve: d.reserve, tokens: tok(d.reserve, (r) => (r.ctokenSupply ? (d.ctokens * (r.available + r.borrowed - r.fees)) / r.ctokenSupply : 0) / 10 ** r.decimals) })),
  );
  const debt = legs(
    ob.borrows.filter((x) => x.borrowedSf > 0).map((x) => ({ reserve: x.reserve, tokens: tok(x.reserve, (r) => (x.borrowedSf * (x.cumRate ? r.cumBorrowRate / x.cumRate : 1)) / 10 ** r.decimals) })),
  );
  const isMain = market === K.KAMINO_MAIN_MARKET;
  const base = {
    id: `kamino:${addr}`, protocol: "kamino" as const, account: addr, market: isMain ? "Main market" : `Market ${market.slice(0, 4)}…`, marketAddress: market,
    ...(isMain ? null : { notParityChecked: true }), collateral, debt, collateralUsd: sum(collateral), debtUsd: sum(debt),
  };
  const allPriced = [...ob.deposits, ...ob.borrows].every((x) => (ctx.reserves.get(x.reserve)?.price ?? 0) > 0);
  if (!debt.length || (allPriced && !(base.debtUsd >= MIN_DEBT_USD))) return "deposit-only";
  // SOL reference: this market's SOL reserve when the obligation uses one, else the main market's.
  const own = [...ob.deposits, ...ob.borrows].map((x) => ctx.reserves.get(x.reserve)).find((r) => r?.mint === SOL_MINT && r.price > 0);
  const solRef = own ?? ctx.kaminoSol;
  const r = K.kaminoExposure(ob, ctx.reserves, groups, solRef?.price ?? 0);
  if (!r.ok) return unpricedPosition(base, r.reason === "no-price" ? "A reserve has no price yet: nothing is guessed." : `Kamino: ${r.reason}`);
  const h = K.kaminoHealth(r.exposure);
  const used = [...ob.deposits, ...ob.borrows].map((x) => ctx.reserves.get(x.reserve)!).filter(Boolean);
  if (solRef && (r.exposure.collSol > 0 || r.exposure.debtSol > 0)) used.push(solRef);
  const priceAgeS = used.length ? ctx.nowSec - Math.min(...used.map((x) => x.priceTs)) : null;
  const g = ob.elevationGroup ? groups.get(ob.elevationGroup) : undefined;
  // The weighted legs, as kamino/read.ts readObligation values them (elevation group: its threshold, borrow factor 1).
  const wleg = (reserve: string, amount: number, weight: (r: K.KReserve) => number): WeightedLeg => {
    const rr = ctx.reserves.get(reserve)!;
    return { reserve, mint: rr.mint, symbol: tokenSymbol(rr.mint, rr.name), decimals: rr.decimals, price: rr.price, weight: weight(rr), amount, sol: isSolGroup(rr.mint), partlySol: isPartlySol(rr.mint) || undefined };
  };
  const dep = ob.deposits.filter((d) => d.ctokens > 0), bor = ob.borrows.filter((x) => x.borrowedSf > 0);
  const weighted: KState = {
    collateral: dep.map((d, i) => wleg(d.reserve, collateral[i].amount, (rr) => (g ? g.lt : rr.liqThreshold))),
    debt: bor.map((x, i) => wleg(x.reserve, debt[i].amount, (rr) => (g ? 1 : rr.borrowFactor))),
    solPrice: solRef?.price ?? null,
  };
  const pos = { ...finish({ ...base, ltv: h.ltv, liqLtv: h.liquidationLtv, priceAgeS }, r.exposure, solRef?.price ?? null, tooOld(priceAgeS, "A reserve price")), weighted };
  const ml = mb ? K.parseMarketLiq(mb) : null;
  const bonus = (rs: (K.KReserve | undefined)[]) => rs.map((x) => x?.liqBonus?.minBps ?? NaN);
  const collBonusBps = bonus(depRes), debtBonusBps = bonus(borRes);
  if (!ml || [...collBonusBps, ...debtBonusBps].some((x) => !Number.isFinite(x))) return { ...pos, liqCost: null };
  return withCost(pos, (k) =>
    kaminoLiqCost(
      { collateral, debt, liqLtv: h.liquidationLtv, debtUsd: base.debtUsd, bfDebtUsd: r.exposure.debtSol + r.exposure.debtOther, k },
      { ...ml, collBonusBps, debtBonusBps, emodeMaxBonusBps: g ? g.maxBonusBps : null },
    ),
  );
}

// ---- marginfi -------------------------------------------------------------------------------------------------------
function marginfiPosition(addr: string, owner: string, f: Fetcher, ctx: Ctx): LendingPosition | "deposit-only" | null {
  const b = f.get(addr);
  if (!b) return null;
  if (b.length !== M.ACCOUNT_SIZE || !keyBytesEqual(b, 8, M.MARGINFI_GROUP) || !keyBytesEqual(b, 40, owner)) throw new Error("marginfi: account is not this wallet's");
  const acct = M.parseAccount(b);
  const collateral: LendingLeg[] = [];
  const debt: LendingLeg[] = [];
  let unpriced = false;
  for (const bal of acct.balances) {
    const B = ctx.banks.get(bal.bank);
    if (!B) throw new Error("marginfi: bank not read");
    const pc = ctx.bankPrices.get(bal.bank);
    const leg = (shares: number, value: number) => {
      const amount = (shares * value) / 10 ** B.decimals;
      if (!pc) unpriced = true;
      return { mint: B.mint, symbol: tokenSymbol(B.mint, ctx.mintPrice.get(B.mint)?.name), amount, usd: pc ? amount * pc.price : NaN, sol: M.isSolBank(B) };
    };
    if (bal.liabShares > 0.0001) debt.push(leg(bal.liabShares, B.liabShareValue));
    else if (bal.assetShares > 0.0001) collateral.push(leg(bal.assetShares, B.assetShareValue));
  }
  const base = { id: `marginfi:${addr}`, protocol: "marginfi" as const, account: addr, market: "Main group", collateral, debt, collateralUsd: sum(collateral), debtUsd: sum(debt) };
  if (!debt.length) return "deposit-only";
  if (!unpriced && !(base.debtUsd >= MIN_DEBT_USD)) return "deposit-only";
  const r = M.marginfiExposure(acct, ctx.banks, ctx.bankPrices);
  if (!r.ok) {
    const setup = r.bank ? ctx.banks.get(r.bank)?.setup : undefined;
    return unpricedPosition(base, r.reason === "no-price" ? `A bank's oracle (${setup ?? "unknown setup"}) has no price here: nothing is guessed.` : `marginfi: ${r.reason}`);
  }
  // Oldest oracle update among the account's banks (and the SOL reference when a SOL leg is priced against it).
  const ts = acct.balances.map((b) => bankPriceTs(ctx.banks.get(b.bank)!, f)).filter((x): x is number => x !== null);
  if (ctx.marginfiSol && (r.exposure.collSol > 0 || r.exposure.debtSol > 0)) ts.push(ctx.marginfiSol.publishTime);
  const ageS = ts.length ? ctx.nowSec - Math.min(...ts) : null;
  const weighted = tryParse(() => stateOf(acct.balances, { mbanks: ctx.banks, prices: ctx.bankPrices }, ctx.marginfiSol?.price ?? null));
  const pos = { ...finish({ ...base, collateralUsd: r.exposure.collateralUsd, debtUsd: r.exposure.debtUsd, ltv: null, liqLtv: null, priceAgeS: ageS }, r.exposure, ctx.marginfiSol?.price ?? null, tooOld(ageS, "An oracle price")), ...(weighted ? { weighted } : null) };
  const fees = acct.balances.filter((b) => b.liabShares > 0.0001).map((b) => ctx.banks.get(b.bank)?.liqFee ?? M.DEFAULT_LIQ_FEE);
  const prem = marginfiPremium(ctx.marginfiMaxFee, fees);
  return withCost(pos, (k) => restoreLiqCost("marginfi", { ...restoreInputs(pos, k), rate: prem.rate, upTo: prem.upTo }));
}

/** Time of a bank's oracle price: Pyth publish time or Scope entry time; null for setups without one (Fixed). */
function bankPriceTs(B: M.MBank, f: Fetcher): number | null {
  const raw = B.oracleKeys[0] ? f.get(B.oracleKeys[0]) : null;
  if (!raw) return null;
  if (B.setup === "Scope" || B.setup === "ScopeJuplend") return M.parseScopeEntry(raw, B.scopeIndex)?.ts ?? null;
  if (/Pyth/.test(B.setup)) return M.parsePythPush(raw)?.publishTime ?? null;
  return null;
}

// ---- Jupiter Lend ---------------------------------------------------------------------------------------------------
function jlendPosition(addr: string, f: Fetcher, ctx: Ctx): LendingPosition | "deposit-only" | null {
  const b = f.get(addr);
  if (!b) return null;
  if (b.length !== JLEND_POSITION_SIZE || b58encode(b.subarray(0, 8)) !== J.DISC.position) throw new Error("Jupiter Lend: account is not a position");
  const p = J.parsePosition(b);
  if (jlPosition(p.vaultId, p.nftId) !== addr) throw new Error("Jupiter Lend: position address does not match its vault and id");
  if (p.supplyOnly || p.tick === J.MIN_TICK) return "deposit-only";
  const cb = f.get(jlVaultConfig(p.vaultId)), sb = f.get(jlVaultState(p.vaultId)), mb = f.get(jlVaultMetadata(p.vaultId));
  if (!cb || !sb || !mb) throw new Error("Jupiter Lend: vault accounts not read");
  const v: J.JVault = { ...J.parseVaultConfig(cb), ...J.parseVaultState(sb), ...J.parseVaultMetadata(mb) };
  const tb = f.get(jlTick(p.vaultId, p.tick));
  const tick = tb ? J.parseTick(tb) : undefined;
  const px = (m: string) => ctx.mintPrice.get(m)?.price;
  const sym = (m: string) => tokenSymbol(m, ctx.mintPrice.get(m)?.name);
  const market = `Vault ${p.vaultId}`;
  const rpt = (d: number) => (d < 9 ? 1e9 : 10 ** d);
  const colTokens = (Number(p.supplyRaw) * v.vaultSupplyExchangePrice) / 1e12 / rpt(v.supplyDecimals);
  const tickDebtRaw = Number(p.supplyRaw) * (Number(J.ratioAtTick(p.tick)) / 2 ** 48);
  const debtTokens = (Math.max(0, tickDebtRaw - Number(p.dustDebtRaw)) * v.vaultBorrowExchangePrice) / 1e12 / rpt(v.borrowDecimals);
  const legs = (mint: string, amount: number): LendingLeg[] => [{ mint, symbol: sym(mint), amount, usd: px(mint) ? amount * px(mint)! : NaN, sol: isSolGroup(mint) }];
  const base = { id: `jlend:${addr}`, protocol: "jlend" as const, account: addr, market, collateral: legs(v.supplyToken, colTokens), debt: legs(v.borrowToken, debtTokens) };
  const withUsd = { ...base, collateralUsd: sum(base.collateral), debtUsd: sum(base.debt) };
  if (tick && (tick.isLiquidated || tick.totalIds > p.tickId)) return unpricedPosition(withUsd, "Its tick was liquidated: the program settles what is left through branches, which are not read here.", "in-liquidation");
  // Exposure with the on-chain prices of the two mints (as on the lending map). The rule needs a SOL / JLP leg
  // only to place it on the SOL axis; a position without one is still evaluated here.
  const r = J.jlendExposure(p, v, tick, (m) => px(m));
  const noPrice = () => unpricedPosition(withUsd, `${!px(v.supplyToken) ? sym(v.supplyToken) : sym(v.borrowToken)} has no on-chain price here (Kamino main market): nothing is guessed.`);
  if (!r.ok && r.reason === "not-sol") {
    if (!(px(v.supplyToken) && px(v.borrowToken))) return noPrice();
    const e = jlNonSolExposure(p, v, px);
    if (!(e.debtUsd >= MIN_DEBT_USD)) return "deposit-only";
    const ageS = ctx.nowSec - Math.min(...[v.supplyToken, v.borrowToken].map((m) => ctx.mintPrice.get(m)?.ts ?? 0));
    return jlCost(finish({ ...withUsd, collateralUsd: e.collateralUsd, debtUsd: e.debtUsd, ltv: e.collateralUsd > 0 ? e.debtOther / e.collateralUsd : null, liqLtv: v.liquidationThreshold, priceAgeS: ageS }, e, null, tooOld(ageS, "A Kamino reserve price used for this vault")), v);
  }
  if (!r.ok) {
    if (r.reason === "no-debt") return "deposit-only";
    return r.reason === "no-price" ? noPrice() : unpricedPosition(withUsd, `Jupiter Lend: ${r.reason}`);
  }
  if (!(r.exposure.debtUsd >= MIN_DEBT_USD)) return "deposit-only";
  const ts = [v.supplyToken, v.borrowToken].map((m) => ctx.mintPrice.get(m)?.ts ?? 0);
  if (r.exposure.collSol > 0 || r.exposure.debtSol > 0) ts.push(ctx.mintPrice.get(SOL_MINT)?.ts ?? 0);
  const priceAgeS = ctx.nowSec - Math.min(...ts);
  const wDebt = r.exposure.debtSol + r.exposure.debtOther;
  return jlCost(
    finish(
      { ...withUsd, collateralUsd: r.exposure.collateralUsd, debtUsd: r.exposure.debtUsd, ltv: r.exposure.collateralUsd > 0 ? wDebt / r.exposure.collateralUsd : null, liqLtv: v.liquidationThreshold, priceAgeS },
      r.exposure,
      ctx.mintPrice.get(SOL_MINT)?.price ?? null,
      tooOld(priceAgeS, "A Kamino reserve price used for this vault"),
    ),
    v,
  );
}

const jlCost = (p: LendingPosition, v: J.JVault) =>
  v.liquidationPenalty === undefined ? { ...p, liqCost: null } : withCost(p, (k) => restoreLiqCost("jlend", { ...restoreInputs(p, k), rate: v.liquidationPenalty! }));

/** Jupiter Lend vault with no SOL / JLP leg (e.g. JUP/USDC): the same rule, without the SOL axis. */
function jlNonSolExposure(p: J.JPosition, v: J.JVault, px: (m: string) => number | undefined): Exposure {
  const pc = px(v.supplyToken)!, pd = px(v.borrowToken)!;
  const rpt = (d: number) => (d < 9 ? 1e9 : 10 ** d);
  const supply = Number(p.supplyRaw);
  const tickDebtRaw = supply * (Number(J.ratioAtTick(p.tick)) / 2 ** 48);
  const collUsd = ((supply * v.vaultSupplyExchangePrice) / 1e12 / rpt(v.supplyDecimals)) * pc;
  const toUsd = (raw: number) => ((raw * v.vaultBorrowExchangePrice) / 1e12 / rpt(v.borrowDecimals)) * pd;
  return { collSol: 0, collOther: collUsd * v.liquidationThreshold, debtSol: 0, debtOther: toUsd(tickDebtRaw), debtUsd: toUsd(Math.max(0, tickDebtRaw - Number(p.dustDebtRaw))), collateralUsd: collUsd };
}

const sum = (legs: LendingLeg[]) => legs.reduce((s, l) => s + l.usd, 0);

