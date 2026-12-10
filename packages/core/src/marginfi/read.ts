// Fresh read of one marginfi account (main group) for an action: the account, every bank it uses (and the plain SOL
// bank for the SOL reference price), their oracle accounts and the mints (owner program = token program, Token-2022
// transfer fee). Three getMultipleAccounts (I/O injected). Legs are valued exactly as the Borrow positions row
// (src/lending/wallet.ts marginfiPosition, src/lending/marginfi.ts marginfiExposure): each bank's own oracle price,
// assets at (price - conf) x maintenance asset weight (e-mode boost, isolated = 0), liabilities at (price + conf) x
// maintenance liability weight. The confidence is folded into each leg's weight so src/kamino/math.ts applies as is.
import * as K from "../lending/kamino.ts";
import * as M from "../lending/marginfi.ts";
import { isPartlySol, SOL_MINT } from "../lending/groups.ts";
import { tokenSymbol } from "../lending/tokens.ts";
import { metrics, type KMetrics, type KState, type WeightedLeg } from "../kamino/math.ts";
import { MARGINFI_SOL_BANK } from "../lending/wallet.ts";
import { isAsset, isLiability, parseAccountRefs, parseBankRefs, type AccountRefs, type BalanceRefs, type BankRefs } from "./accounts.ts";
import { MARGINFI_MAIN_GROUP, MARGINFI_PROGRAM_ID, TOKEN_2022_PROGRAM_ID } from "./constants.ts";
import { TOKEN_PROGRAM_ID } from "../tx/constants.ts";

export type Gmo = (keys: string[]) => Promise<({ data: Uint8Array; owner: string } | null)[]>;

export interface FreshAccount {
  account: AccountRefs;
  banks: Map<string, BankRefs>;
  mbanks: Map<string, M.MBank>;
  prices: Map<string, { price: number; conf: number } | null>;
  /** mint -> its owner program (SPL Token / Token-2022), and whether a Token-2022 transfer fee is configured. */
  mints: Map<string, { tokenProgram: string; transferFee: boolean }>;
  /** Oracle / stake / reserve accounts read for prices (also the risk accounts of staked banks). */
  oracleBytes: Map<string, Uint8Array | null>;
  state: KState;
  /** Oldest oracle update used, unix seconds (0 when none has a time, e.g. Fixed). */
  priceTs: number;
  readAt: number;
}

/** Token-2022 mint with a TransferFeeConfig extension (TLV type 1) whose fee is not zero in either epoch slot. */
export function hasTransferFee(mint: Uint8Array): boolean {
  if (mint.length <= 166 || mint[165] !== 1) return false;
  const dv = new DataView(mint.buffer, mint.byteOffset, mint.byteLength);
  for (let o = 166; o + 4 <= mint.length; ) {
    const type = dv.getUint16(o, true), len = dv.getUint16(o + 2, true);
    if (type === 0) break;
    // TransferFeeConfig: 2 authorities (64), withheld u64, older fee (epoch u64, max u64, bps u16), newer fee (same).
    if (type === 1 && len >= 108) return dv.getUint16(o + 4 + 88, true) > 0 || dv.getUint16(o + 4 + 106, true) > 0;
    o += 4 + len;
  }
  return false;
}

const kaminoRate = (rb: Uint8Array) => {
  try {
    const r = K.parseReserve("", rb);
    return r.ctokenSupply ? (r.available + r.borrowed - r.fees) / r.ctokenSupply : null;
  } catch {
    return null;
  }
};

/** Pyth publish time or Scope entry time of a bank's price; null for setups without one (Fixed). */
function priceTs(B: M.MBank, read: (k: string) => Uint8Array | null | undefined): number | null {
  const raw = B.oracleKeys[0] ? read(B.oracleKeys[0]) : null;
  if (!raw) return null;
  if (B.setup === "Scope" || B.setup === "ScopeJuplend") return M.parseScopeEntry(raw, B.scopeIndex)?.ts ?? null;
  if (/Pyth/.test(B.setup)) return M.parsePythPush(raw)?.publishTime ?? null;
  return null;
}

export interface Shares { bank: string; assetShares: number; liabShares: number }

/**
 * Legs of `balances` with the row's rule. Throws when a leg that counts has no price. E-mode is recomputed from the
 * liability banks of THESE balances, so a full repay that changes the account's e-mode is valued as the program would.
 */
export function stateOf(balances: Shares[], f: Pick<FreshAccount, "mbanks" | "prices">, solPrice: number | null): KState {
  const emode = M.emodeMaintWeights({ balances }, f.mbanks);
  const collateral: WeightedLeg[] = [], debt: WeightedLeg[] = [];
  for (const b of balances) {
    const B = f.mbanks.get(b.bank);
    if (!B) throw new Error("A bank of the account was not read");
    const liab = isLiability(b), asset = isAsset(b);
    if (!liab && !asset) continue;
    const pc = f.prices.get(b.bank);
    const aw = B.riskTier === 1 ? 0 : Math.max(B.assetWeightMaint, (B.emodeTag ? emode.get(B.emodeTag) : undefined) ?? 0);
    if (!pc || !(pc.price > 0)) {
      if (asset && aw === 0) continue; // adds nothing to the weighted collateral whatever its price
      throw new Error(`A bank's oracle (${B.setup}) has no price here`);
    }
    const leg = (amount: number, weight: number): WeightedLeg => ({
      reserve: b.bank, mint: B.mint, symbol: tokenSymbol(B.mint), decimals: B.decimals, price: pc.price, weight, amount,
      sol: M.isSolBank(B), partlySol: isPartlySol(B.mint) || undefined,
    });
    if (liab) debt.push(leg((b.liabShares * B.liabShareValue) / 10 ** B.decimals, (B.liabWeightMaint * (pc.price + pc.conf)) / pc.price));
    else collateral.push(leg((b.assetShares * B.assetShareValue) / 10 ** B.decimals, (aw * (pc.price - pc.conf)) / pc.price));
  }
  return { collateral, debt, solPrice };
}

export async function readAccount(address: string, gmo: Gmo): Promise<FreshAccount> {
  const [ab] = await gmo([address]);
  if (!ab) throw new Error("marginfi account not found (closed?)");
  if (ab.owner !== MARGINFI_PROGRAM_ID) throw new Error("Not a marginfi account");
  const account = parseAccountRefs(address, ab.data);
  if (account.group !== MARGINFI_MAIN_GROUP) throw new Error("Only marginfi's main group is supported here");
  const bankKeys = [...new Set(account.balances.map((b) => b.bank))];
  const withSol = bankKeys.includes(MARGINFI_SOL_BANK) ? bankKeys : [...bankKeys, MARGINFI_SOL_BANK];
  const bb = await gmo(withSol);
  const banks = new Map<string, BankRefs>();
  const mbanks = new Map<string, M.MBank>();
  withSol.forEach((k, i) => {
    const b = bb[i];
    if (!b || b.owner !== MARGINFI_PROGRAM_ID) {
      if (k === MARGINFI_SOL_BANK) return;
      throw new Error("A bank of the account was not found");
    }
    const refs = parseBankRefs(k, b.data);
    if (bankKeys.includes(k) && refs.group !== account.group) throw new Error("A bank belongs to another group");
    banks.set(k, refs);
    mbanks.set(k, M.parseBank(k, b.data));
  });
  const oracleKeys = [...new Set([...mbanks.values()].flatMap((B) => M.oracleAccountsFor(B)))];
  const mintKeys = [...new Set(bankKeys.map((k) => banks.get(k)!.mint))];
  const b3 = await gmo([...oracleKeys, ...mintKeys]);
  const oracleBytes = new Map(oracleKeys.map((k, i) => [k, b3[i]?.data ?? null]));
  const mints = new Map<string, { tokenProgram: string; transferFee: boolean }>();
  mintKeys.forEach((m, i) => {
    const r = b3[oracleKeys.length + i];
    if (!r) throw new Error("A token mint was not found");
    if (r.owner !== TOKEN_PROGRAM_ID && r.owner !== TOKEN_2022_PROGRAM_ID) throw new Error("A token mint has an unknown token program");
    mints.set(m, { tokenProgram: r.owner, transferFee: r.owner === TOKEN_2022_PROGRAM_ID && hasTransferFee(r.data) });
  });
  const read = (k: string) => oracleBytes.get(k);
  const prices = new Map<string, { price: number; conf: number } | null>();
  for (const B of mbanks.values()) {
    let p: { price: number; conf: number } | null = null;
    try {
      p = M.bankPrice(B, read, kaminoRate);
    } catch {}
    prices.set(B.address, p);
  }
  const sb = mbanks.get(MARGINFI_SOL_BANK);
  const solPx = sb && sb.mint === SOL_MINT && sb.setup === "PythPushOracle" ? prices.get(MARGINFI_SOL_BANK)?.price ?? null : null;
  const state = stateOf(account.balances, { mbanks, prices }, solPx);
  const ts = bankKeys.map((k) => priceTs(mbanks.get(k)!, read)).filter((x): x is number => x !== null);
  return { account, banks, mbanks, prices, mints, oracleBytes, state, priceTs: ts.length ? Math.min(...ts) : 0, readAt: Date.now() };
}

/** The balances after an action (shares). `tokens` whole tokens, or "all" (the liability closes). */
export function sharesAfter(balances: BalanceRefs[], f: Pick<FreshAccount, "mbanks">, kind: "repay" | "deposit", bank: string, tokens: number | "all"): Shares[] {
  const B = f.mbanks.get(bank);
  if (!B) throw new Error("bank not read");
  return balances
    .map((b) => {
      if (b.bank !== bank) return b;
      if (kind === "repay") {
        if (tokens === "all") return { ...b, liabShares: 0 };
        return { ...b, liabShares: Math.max(0, b.liabShares - (tokens * 10 ** B.decimals) / B.liabShareValue) };
      }
      if (tokens === "all") throw new Error("deposit needs an amount");
      return { ...b, assetShares: b.assetShares + (tokens * 10 ** B.decimals) / B.assetShareValue };
    })
    .filter((b) => isLiability(b) || isAsset(b));
}

/** What an action does to the fresh state, by our model (e-mode recomputed on the new balances). */
export function predictAfter(f: FreshAccount, kind: "repay" | "deposit", bank: string, tokens: number | "all"): KMetrics {
  return metrics(stateOf(sharesAfter(f.account.balances, f, kind, bank, tokens), f, f.state.solPrice));
}

/** The exact debt in base units (liability shares x share value, plus premium already materialised), rounded up. */
export function debtBaseUnits(f: FreshAccount, bank: string): bigint {
  const b = f.account.balances.find((x) => x.bank === bank && isLiability(x));
  const B = f.mbanks.get(bank);
  if (!b || !B) return 0n;
  return BigInt(Math.ceil(b.liabShares * B.liabShareValue + Math.max(0, b.premiumOutstanding)));
}
