// The marginfi account fields a repay / deposit transaction needs, on top of what src/lending/marginfi.ts decodes for
// the Borrow positions row. Offsets from the marginfi IDL 0.1.12 types (Bank 3912 B, MarginfiAccount 2312 B; zero-copy,
// repr(C), the 8-byte Anchor discriminator first); the ones src/lending/marginfi.ts already uses agree with it.
import { PublicKey } from "@solana/web3.js";
import { Le } from "../lending/bytes.ts";
import { ACCOUNT_SIZE, BANK_SIZE } from "../lending/marginfi.ts";
import { BANK_STAKED_ORACLE_USES_ONRAMP } from "./constants.ts";

export const DEFAULT_KEY = "11111111111111111111111111111111";
/** spl-single-pool program: the staked-SOL banks' pools (seeds "pool" + vote account, "onramp" + pool). */
export const SINGLE_POOL_PROGRAM_ID = "SVSPxpvHdN29nkVg9rPapPNDddN5DipNLRUFhyjFThE";

export interface BankRefs {
  address: string;
  group: string;
  mint: string;
  decimals: number;
  liquidityVault: string;
  /** BankConfig.operational_state (constants.ts BANK_OPERATIONAL). */
  operationalState: number;
  /** BankConfig.oracle_setup (index into src/lending/marginfi.ts SETUPS). */
  oracleSetup: number;
  /** BankConfig.oracle_keys, unset = null (positions kept: the risk accounts are picked by index). */
  oracleKeys: (string | null)[];
  riskTier: number;
  assetTag: number;
  flags: bigint;
}

export const BANK_AT = {
  mint: 8,
  decimals: 40,
  group: 41,
  liquidityVault: 112,
  operationalState: 608,
  oracleSetup: 609,
  oracleKeys: 610,
  riskTier: 784,
  assetTag: 785,
  flags: 840,
} as const;

export function parseBankRefs(address: string, bytes: Uint8Array): BankRefs {
  if (bytes.length !== BANK_SIZE) throw new Error("marginfi bank: unexpected size");
  const r = new Le(bytes);
  const A = BANK_AT;
  return {
    address,
    group: r.pubkey(A.group),
    mint: r.pubkey(A.mint),
    decimals: r.u8(A.decimals),
    liquidityVault: r.pubkey(A.liquidityVault),
    operationalState: r.u8(A.operationalState),
    oracleSetup: r.u8(A.oracleSetup),
    oracleKeys: [0, 1, 2, 3, 4].map((i) => r.pubkeyOrNull(A.oracleKeys + 32 * i)),
    riskTier: r.u8(A.riskTier),
    assetTag: r.u8(A.assetTag),
    flags: r.u64n(A.flags),
  };
}

export interface BalanceRefs {
  bank: string;
  assetShares: number;
  liabShares: number;
  /** Premium materialised on a liability (base units of the bank's token); settled first by a repay. */
  premiumOutstanding: number;
}

export interface AccountRefs {
  address: string;
  group: string;
  authority: string;
  flags: bigint;
  /** Active balances, in slot order. */
  balances: BalanceRefs[];
}

export const ACCOUNT_AT = {
  group: 8,
  authority: 40,
  balances: 72,
  balanceSize: 104,
  flags: 1800,
  healthCache: 1840,
} as const;

export function parseAccountRefs(address: string, bytes: Uint8Array): AccountRefs {
  if (bytes.length !== ACCOUNT_SIZE) throw new Error("marginfi account: unexpected size");
  const r = new Le(bytes);
  const A = ACCOUNT_AT;
  const balances: BalanceRefs[] = [];
  for (let k = 0; k < 16; k++) {
    const o = A.balances + k * A.balanceSize;
    if (r.u8(o) !== 1) continue;
    balances.push({ bank: r.pubkey(o + 1), assetShares: r.i80f48(o + 40), liabShares: r.i80f48(o + 56), premiumOutstanding: r.i80f48(o + 72) });
  }
  return { address, group: r.pubkey(A.group), authority: r.pubkey(A.authority), flags: r.u64n(A.flags), balances };
}

/** Same thresholds as src/lending/marginfi.ts: a side counts when its shares exceed 0.0001. */
export const isLiability = (b: Pick<BalanceRefs, "liabShares">) => b.liabShares > 0.0001;
export const isAsset = (b: Pick<BalanceRefs, "assetShares" | "liabShares">) => !isLiability(b) && b.assetShares > 0.0001;

/**
 * The account's HealthCache as the program last wrote it (pulse_health or a health check): maintenance assets and
 * liabilities (USD, weighted, confidence applied), the flags and error codes. Read from the account a simulation
 * returns after its trailing pulse_health.
 */
export function healthCache(bytes: Uint8Array): { assetMaint: number; liabMaint: number; timestamp: number; flags: number; mrgnErr: number; internalErr: number; engineOk: boolean; oracleOk: boolean; buffer: number | null } {
  if (bytes.length !== ACCOUNT_SIZE) throw new Error("marginfi account: unexpected size");
  const r = new Le(bytes);
  const h = ACCOUNT_AT.healthCache;
  const assetMaint = r.i80f48(h + 32), liabMaint = r.i80f48(h + 48);
  const flags = r.u32(h + 104);
  const engineOk = (flags & 2) !== 0, oracleOk = (flags & 4) !== 0;
  return {
    assetMaint,
    liabMaint,
    timestamp: r.i64(h + 96),
    flags,
    mrgnErr: r.u32(h + 108),
    internalErr: r.u32(h + 240),
    engineOk,
    oracleOk,
    buffer: engineOk && oracleOk && assetMaint > 0 ? 1 - liabMaint / assetMaint : null,
  };
}

const pda = (seeds: Uint8Array[], program: string) => PublicKey.findProgramAddressSync(seeds, new PublicKey(program))[0].toBase58();
const enc = new TextEncoder();

/** Vote account a single-pool stake account is delegated to (StakeStateV2::Stake: delegation.voter_pubkey @124). */
export function stakeVoter(bytes: Uint8Array | null | undefined): string | null {
  if (!bytes || bytes.length < 164 || new Le(bytes).u32(0) !== 2) return null;
  return new Le(bytes).pubkeyOrNull(124);
}

/**
 * The accounts the risk engine reads for one bank (marginfi's health "remaining accounts"): the bank, its first
 * oracle key (when set), then per setup / asset tag the extra price inputs. Re-expressed from the p0 SDK's
 * computeBankRiskAccountKeys (MIT, 2.12.0); unset keys are passed as the default key, as the SDK does.
 */
export function riskKeys(b: BankRefs, read?: (key: string) => Uint8Array | null | undefined): string[] {
  const k = (i: number) => b.oracleKeys[i] ?? DEFAULT_KEY;
  const out = b.oracleKeys[0] ? [b.address, b.oracleKeys[0]] : [b.address];
  if (b.assetTag >= 3 && b.assetTag <= 6) out.push(k(1)); // Kamino / Drift / Solend / Jupiter Lend banks
  if (b.oracleSetup === 19 || b.oracleSetup === 22 || b.oracleSetup === 25) out.push(k(1)); // PythMSOL, PythLST, PTPyth
  if (b.oracleSetup === 20 || b.oracleSetup === 21 || b.oracleSetup === 23 || b.oracleSetup === 24) out.push(k(2)); // Kamino/Juplend MSOL, LST
  if (b.assetTag === 2) {
    // Staked SOL: LST mint, pool stake account, then the on-ramp stake account (or the default key).
    out.push(k(1), k(2));
    let onramp = b.oracleKeys[3];
    if (!onramp && (b.flags & BANK_STAKED_ORACLE_USES_ONRAMP) !== 0n && b.oracleKeys[2] && read) {
      const voter = stakeVoter(read(b.oracleKeys[2]));
      if (voter) {
        const pool = pda([enc.encode("pool"), new PublicKey(voter).toBytes()], SINGLE_POOL_PROGRAM_ID);
        onramp = pda([enc.encode("onramp"), new PublicKey(pool).toBytes()], SINGLE_POOL_PROGRAM_ID);
      }
    }
    out.push(onramp ?? DEFAULT_KEY);
  }
  return out;
}

const cmpDesc = (x: string, y: string) => {
  const a = new PublicKey(x).toBytes(), b = new PublicKey(y).toBytes();
  for (let i = 0; i < 32; i++) if (a[i] !== b[i]) return b[i] - a[i];
  return 0;
};

/** pulse_health remaining accounts for these banks: per bank its risk keys, banks in descending byte order (the
 *  order marginfi's SDK sends, composeRemainingAccounts). */
export function healthAccounts(banks: BankRefs[], read?: (key: string) => Uint8Array | null | undefined): string[] {
  return [...banks].sort((a, b) => cmpDesc(a.address, b.address)).flatMap((b) => riskKeys(b, read));
}
