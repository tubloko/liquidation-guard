// marginfi v2 main group: Bank / MarginfiAccount layouts, oracle prices and maintenance health.
// Re-expressed from internal decoders that follow mrgnlabs/marginfi-v2 main @ 8665b8d1 (Apache-2.0); layouts checked
// on mainnet bytes 2026-11-28..30.
//
// Maintenance health (what liquidation checks; "healthy" = A - L > 0):
//   A = sum(asset tokens x (price - conf) x asset_weight_maint)   (risk tier Isolated counts 0)
//   L = sum(liability tokens x (price + conf) x liab_weight_maint)
// tokens = shares x share value / 10^decimals. Price per the bank's oracle setup (spot):
//   PythPushOracle: Pyth PriceUpdateV2 (full verification only), conf x 2.12 capped at 5 % of the price;
//   KaminoPythPush: the same x the Kamino reserve's collateral exchange rate; PythLST: x the stake pool rate;
//   Scope: the Scope entry (no confidence); Fixed: the bank's fixed price.
//   PythMSOL: x the Marinade mSOL rate; StakedWithPythPush: x the single-validator pool's stake / LST supply;
//   JuplendPythPull / ScopeJuplend: x the Jupiter Lend jlToken exchange price.
// Any other setup (e.g. PTPyth) has no price here: the account is counted as unpriced (never guessed), except when the
// unpriced leg is collateral with maintenance weight 0, which adds nothing to A.
// E-mode asset-weight boosts are modelled (emodeMaintWeights).
import { Le } from "./bytes.ts";
import { emptyExposure, type Exposure } from "./exposure.ts";
import { isPartlySol, isSolGroup } from "./groups.ts";

export const MARGINFI_PROGRAM = "MFv2hWf31Z9kbCa1snEPYctwafyhdvnV7FZnsebVacA";
export const MARGINFI_GROUP = "4qp6Fx6tnZkY5Wropq9wUYgtFxXKwE6viZxFHg3rdAG8";
export const BANK_SIZE = 3912;
export const ACCOUNT_SIZE = 2312;
/** MarginfiAccount bytes 72..1736: the 16 balance slots. Group and authority are outside it. */
export const ACCOUNT_SLICE = { offset: 72, length: 1664 } as const;

const C = 296; // BankConfig offset inside Bank
const CONF_MULT = 2.12;
const MAX_CONF = 0.05;
const U32_MAX = 2 ** 32 - 1;

/** FeeState PDA (seed "feestate"): the global liquidation max fee caps the receivership premium (src/risk-core/liqCost.ts). */
export const FEE_STATE = "HoMNdUF3RDZDPKAARYK1mxcPFfUnPjLmpKYibZzAijev";
/** FeeState.liquidation_max_fee (I80F48 @120, fee_state.rs order; 0.06 on mainnet 2026-12-09). */
export function parseFeeStateMaxFee(bytes: Uint8Array | null | undefined): number | null {
  if (!bytes || bytes.length < 136) return null;
  const v = new Le(bytes).i80f48(120);
  return Number.isFinite(v) && v >= 0 && v < 1 ? v : null;
}

const SETUPS = [
  "None", "PythLegacy", "SwitchboardV2", "PythPushOracle", "SwitchboardPull", "StakedWithPythPush", "KaminoPythPush",
  "KaminoSwitchboardPull", "Fixed", "DriftPythPull", "DriftSwitchboardPull", "SolendPythPull", "SolendSwitchboardPull",
  "FixedKamino", "FixedDrift", "JuplendPythPull", "JuplendSwitchboardPull", "FixedJuplend", "Scope", "PythMSOL", "KaminoMSOL",
  "JuplendMSOL", "PythLST", "KaminoLST", "JuplendLST", "PTPyth", "PTFixed", "ScopeKamino", "ScopeJuplend",
] as const;

export interface MBank {
  address: string;
  mint: string;
  decimals: number;
  assetShareValue: number;
  liabShareValue: number;
  assetWeightMaint: number;
  liabWeightMaint: number;
  setup: string;
  oracleKeys: string[];
  riskTier: number;
  scopeIndex: number;
  maxConf: number;
  fixedPrice: number;
  /** E-mode: this bank's tag (as collateral) and, when its e-mode is on, its entries (as a liability). */
  emodeTag: number;
  emodeOn: boolean;
  emodeEntries: { tag: number; maint: number }[];
  /** Classic liquidation fees of this bank as a liability: liquidator + insurance (u32 @1544 / @1548, u32::MAX = 100%,
   *  0 = the default 2.5%; offsets checked on mainnet bytes 2026-11-30, 165 of 166 main-group banks use the default). */
  liqFee?: number;
}

export function parseBank(address: string, bytes: Uint8Array): MBank {
  const r = new Le(bytes);
  if (r.length < BANK_SIZE) throw new Error("marginfi bank: short account");
  const s = r.u8(C + 313);
  const oracleKeys: string[] = [];
  for (let i = 0; i < 5; i++) {
    const k = r.pubkeyOrNull(C + 314 + 32 * i);
    if (k) oracleKeys.push(k);
  }
  return {
    address,
    mint: r.pubkey(8),
    decimals: r.u8(40),
    assetShareValue: r.i80f48(80),
    liabShareValue: r.i80f48(96),
    assetWeightMaint: r.i80f48(C + 16),
    liabWeightMaint: r.i80f48(C + 48),
    setup: SETUPS[s] ?? `Unknown${s}`,
    oracleKeys,
    riskTier: r.u8(C + 488),
    scopeIndex: r.u16(C + 506),
    maxConf: r.u32(C + 508),
    fixedPrice: r.i80f48(C + 512),
    liqFee: bankFee(r.u32(1544)) + bankFee(r.u32(1548)),
    ...parseEmode(r),
  };
}

export const DEFAULT_LIQ_FEE = 0.05;
const bankFee = (raw: number) => (raw === 0 ? 0.025 : raw / U32_MAX);

/** Bank.emode (EmodeSettings @920): emode_tag u16, timestamp i64 @928, flags u64 @936 (bit 0 = on), 10 entries @944 of
 *  40 B (collateral tag u16, flags u8, init weight I80F48 @+8, maint weight I80F48 @+24). Offsets located on mainnet
 *  bytes 2026-12-04 (they sit right before the fee destination / cache / position counts, which end at the
 *  liquidation-fee offset 1544) and validated against the program's own pulse_health (docs/lending-levels.md). */
function parseEmode(r: Le) {
  const emodeEntries: { tag: number; maint: number }[] = [];
  for (let i = 0; i < 10; i++) {
    const o = 944 + 40 * i;
    const tag = r.u16(o);
    if (tag) emodeEntries.push({ tag, maint: r.i80f48(o + 24) });
  }
  return { emodeTag: r.u16(920), emodeOn: (r.u64n(936) & 1n) === 1n, emodeEntries };
}

/**
 * E-mode (marginfi reconcile_emode_configs): the account's entries are those every liability bank offers (e-mode on),
 * each at the lowest weight among them; a collateral bank whose tag has an entry uses max(its own maintenance asset
 * weight, the entry's). Any liability bank with e-mode off -> no e-mode for the account.
 */
export function emodeMaintWeights(acct: MAccount, banks: Map<string, MBank>): Map<number, number> {
  const liab = acct.balances.filter((b) => b.liabShares > 0.0001).map((b) => banks.get(b.bank));
  if (!liab.length || liab.some((b) => !b || !b.emodeOn)) return new Map();
  let out = new Map(liab[0]!.emodeEntries.map((e) => [e.tag, e.maint]));
  for (const b of liab.slice(1)) {
    const next = new Map<number, number>();
    for (const e of b!.emodeEntries) if (out.has(e.tag)) next.set(e.tag, Math.min(out.get(e.tag)!, e.maint));
    out = next;
  }
  return out;
}

/** SOL-priced setups: the price is SOL x a staking exchange rate, so the token moves with SOL. */
export const isSolBank = (b: MBank) => isSolGroup(b.mint) || b.setup === "StakedWithPythPush" || b.setup === "PythLST" || b.setup === "PythMSOL";

export interface MAccount {
  balances: { bank: string; assetShares: number; liabShares: number }[];
}

/** Parses a full MarginfiAccount or the ACCOUNT_SLICE. Active balances only, in slot order. */
export function parseAccount(bytes: Uint8Array): MAccount {
  const r = new Le(bytes);
  const base = bytes.length === ACCOUNT_SLICE.length ? ACCOUNT_SLICE.offset : 0;
  const balances: MAccount["balances"] = [];
  for (let k = 0; k < 16; k++) {
    const o = 72 + k * 104 - base;
    if (r.u8(o) !== 1) continue;
    balances.push({ bank: r.pubkey(o + 1), assetShares: r.i80f48(o + 40), liabShares: r.i80f48(o + 56) });
  }
  return { balances };
}

/** The program's own health cache (written on every health check / pulse): for parity checks only. */
export function parseHealthCache(bytes: Uint8Array): { assetMaint: number; liabMaint: number; timestamp: number; prices: number[] } {
  const r = new Le(bytes);
  const prices: number[] = [];
  for (let i = 0; i < 16; i++) prices.push(new DataView(bytes.buffer, bytes.byteOffset + 1952 + 8 * i, 8).getFloat64(0, true));
  return { assetMaint: r.i80f48(1872), liabMaint: r.i80f48(1888), timestamp: r.i64(1936), prices };
}

// ---- oracle accounts ---------------------------------------------------------------------------------------------
export interface PythPrice { price: number; conf: number; publishTime: number }

/** Pyth PriceUpdateV2 (pyth-solana-receiver). Only Full verification is accepted, as the program does. */
export function parsePythPush(bytes: Uint8Array): PythPrice | null {
  if (bytes.length < 134 || bytes[40] !== 1) return null;
  const r = new Le(bytes);
  const o = 41 + 32;
  const expo = r.i32(o + 16);
  const scale = 10 ** expo;
  return { price: r.i64(o) * scale, conf: r.u64(o + 8) * scale, publishTime: r.i64(o + 20) };
}

/** Scope OraclePrices entry i (DatedPrice at 40 + 56 i: value u64, exp u64, slot u64, unix ts u64). */
export function parseScopeEntry(bytes: Uint8Array, i: number): { price: number; ts: number } | null {
  const o = 40 + 56 * i;
  if (o + 56 > bytes.length) return null;
  const r = new Le(bytes);
  const v = r.u64(o);
  const e = r.u64(o + 8);
  return v > 0 ? { price: v / 10 ** e, ts: r.u64(o + 24) } : null;
}

/** spl-stake-pool: SOL per pool token (total_lamports @258 / pool_token_supply @266). */
export function stakePoolRate(bytes: Uint8Array): number | null {
  if (bytes.length < 274) return null;
  const r = new Le(bytes);
  const sup = r.u64(266);
  return sup > 0 ? r.u64(258) / sup : null;
}

/**
 * Marinade State: SOL per mSOL = (total_active_balance + delayed_unstake_cooling_down + emergency_cooling_down +
 * available_reserve_balance - circulating_ticket_balance) / msol_supply. Formula and offsets from internal decoders
 * (equal to Jupiter Lend's oracle view on 2026-12-01).
 */
export function marinadeRate(bytes: Uint8Array): number | null {
  if (bytes.length < 576) return null;
  const r = new Le(bytes);
  const supply = r.u64(504);
  if (!(supply > 0)) return null;
  return Math.max(0, r.u64(376) + r.u64(226) + r.u64(568) + r.u64(496) - r.u64(528)) / supply;
}

/** SPL token mint supply (u64 @36). */
const mintSupply = (bytes: Uint8Array) => (bytes.length >= 82 ? new Le(bytes).u64(36) : 0);
/** Stake account delegated lamports (StakeStateV2::Stake: tag 2 @0, delegation.stake @156), else 0. */
const delegatedStake = (bytes: Uint8Array) => (bytes.length >= 164 && new Le(bytes).u32(0) === 2 ? new Le(bytes).u64(156) : 0);

/**
 * Single-validator staked-SOL bank (StakedWithPythPush): SOL per LST = delegated stake of the pool's stake accounts /
 * LST supply. Oracle keys: [SOL price, LST mint, pool stake account, (onramp stake account)].
 */
export function stakedRate(mint: Uint8Array, stakes: Uint8Array[]): number | null {
  const sup = mintSupply(mint);
  if (!(sup > 0)) return null;
  const lamports = stakes.reduce((a, s) => a + delegatedStake(s), 0);
  return lamports > 0 ? lamports / sup : null;
}

/** Jupiter Lend (Fluid) Lending account (196 B): token_exchange_price u64 @115, 1e12 precision = tokens per jlToken. */
export function jlLendingRate(bytes: Uint8Array): number | null {
  if (bytes.length !== 196) return null;
  const v = new Le(bytes).u64(115);
  return v > 0 ? v / 1e12 : null;
}

/** Oracle accounts a bank's price needs (to fetch with getMultipleAccounts). */
export function oracleAccountsFor(b: MBank): string[] {
  switch (b.setup) {
    case "PythPushOracle":
    case "Scope":
      return b.oracleKeys.slice(0, 1);
    case "KaminoPythPush":
    case "PythLST":
    case "PythMSOL":
    case "JuplendPythPull":
    case "ScopeJuplend":
      return b.oracleKeys.slice(0, 2);
    case "StakedWithPythPush":
      return b.oracleKeys.slice(0, 4);
    default:
      return [];
  }
}

export type OracleReader = (key: string) => Uint8Array | null | undefined;

/** Pyth price with the program's confidence rule: x2.12, refused above the bank maximum, capped at 5 % of the price. */
function pythWithConf(b: MBank, raw: Uint8Array | null | undefined): { price: number; conf: number } | null {
  const p = raw ? parsePythPush(raw) : null;
  if (!p || !(p.price > 0)) return null;
  const conf = p.conf * CONF_MULT;
  const maxConf = b.maxConf > 0 ? b.maxConf : Math.floor(U32_MAX / 10);
  if (conf > (p.price * maxConf) / U32_MAX) return null; // the program refuses the price
  return { price: p.price, conf: Math.min(conf, p.price * MAX_CONF) };
}

/** (price, conf) in USD per whole token, or null when this setup / account cannot be priced. */
export function bankPrice(b: MBank, read: OracleReader, kaminoRate: (reserveBytes: Uint8Array) => number | null): { price: number; conf: number } | null {
  const k = b.oracleKeys;
  if (b.setup === "Fixed") return b.fixedPrice >= 0 ? { price: b.fixedPrice, conf: 0 } : null;
  if (b.setup === "Scope" || b.setup === "ScopeJuplend") {
    const raw = read(k[0]);
    const e = raw ? parseScopeEntry(raw, b.scopeIndex) : null;
    if (!e) return null;
    if (b.setup === "Scope") return { price: e.price, conf: 0 };
    const lr = read(k[1]);
    const m = lr ? jlLendingRate(lr) : null;
    return m ? { price: e.price * m, conf: 0 } : null;
  }
  const base = pythWithConf(b, read(k[0]));
  if (!base) return null;
  let mult: number | null = 1;
  switch (b.setup) {
    case "PythPushOracle":
      break;
    case "KaminoPythPush": {
      const rb = read(k[1]);
      mult = rb ? kaminoRate(rb) : null;
      break;
    }
    case "PythLST": {
      const sp = read(k[1]);
      mult = sp ? stakePoolRate(sp) : null;
      break;
    }
    case "PythMSOL": {
      const st = read(k[1]);
      mult = st ? marinadeRate(st) : null;
      break;
    }
    case "JuplendPythPull": {
      const lr = read(k[1]);
      mult = lr ? jlLendingRate(lr) : null;
      break;
    }
    case "StakedWithPythPush": {
      const mint = read(k[1]);
      const stakes = k.slice(2, 4).map((x) => read(x)).filter((x): x is Uint8Array => !!x);
      mult = mint ? stakedRate(mint, stakes) : null;
      break;
    }
    default:
      return null;
  }
  return mult ? { price: base.price * mult, conf: base.conf * mult } : null;
}

export type MarginfiResult = { ok: true; exposure: Exposure } | { ok: false; reason: "unknown-bank" | "no-price" | "no-debt"; bank?: string };

/** `prices`: bank address -> (price, conf), null when unpriceable. */
export function marginfiExposure(acct: MAccount, banks: Map<string, MBank>, prices: Map<string, { price: number; conf: number } | null>): MarginfiResult {
  const e = emptyExposure();
  if (acct.balances.some((b) => !banks.has(b.bank))) return { ok: false, reason: "unknown-bank" };
  const emode = emodeMaintWeights(acct, banks);
  for (const bal of acct.balances) {
    if (bal.assetShares <= 0 && bal.liabShares <= 0) continue;
    const B = banks.get(bal.bank)!;
    const sol = isSolBank(B);
    if (isPartlySol(B.mint)) e.partlySolLeg = true;
    const pc = prices.get(bal.bank);
    if (!pc) {
      // An asset leg with maintenance weight 0 adds nothing to A whatever its price: count it as worthless collateral.
      if (bal.liabShares <= 0.0001 && (B.assetWeightMaint === 0 || B.riskTier === 1)) continue;
      return { ok: false, reason: "no-price", bank: bal.bank };
    }
    if (bal.liabShares > 0.0001) {
      const t = (bal.liabShares * B.liabShareValue) / 10 ** B.decimals;
      const w = t * (pc.price + pc.conf) * B.liabWeightMaint;
      e.debtUsd += t * pc.price;
      if (sol) e.debtSol += w;
      else e.debtOther += w;
    } else if (bal.assetShares > 0.0001) {
      const t = (bal.assetShares * B.assetShareValue) / 10 ** B.decimals;
      const boost = B.emodeTag ? emode.get(B.emodeTag) : undefined;
      const aw = B.riskTier === 1 ? 0 : Math.max(B.assetWeightMaint, boost ?? 0);
      const w = t * (pc.price - pc.conf) * aw;
      e.collateralUsd += t * pc.price;
      if (sol) e.collSol += w;
      else e.collOther += w;
    }
  }
  if (!(e.debtUsd > 0)) return { ok: false, reason: "no-debt" };
  return { ok: true, exposure: e };
}
