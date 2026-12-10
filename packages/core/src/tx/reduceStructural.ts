// Structural allow-list for the "reduce part of a Jupiter Perps position" transaction (docs/jupiter-partial-close.md).
// Dependency-free (browser guard AND /api/rpc Edge check before simulateTransaction / sendTransaction). It does not
// know the user's intent; reduceGuard.ts adds the exact-account / exact-size checks on top.
//
//   ComputeBudget SetComputeUnitLimit · ComputeBudget SetComputeUnitPrice
//   · [not for wSOL: Associated Token CreateIdempotent (payer = owner, wallet = owner, account = the request's
//     receivingAccount, mint = desiredMint)]
//   · Jupiter Perps createDecreasePositionMarketRequest (16 accounts; collateralUsdDelta 0; jupiterMinimumOut None) as
//     either a part (sizeUsdDelta > 0, entirePosition None) or the whole position (sizeUsdDelta 0, entirePosition
//     Some(true): Jupiter's own full-close request); paid out in the collateral token, or in USDC for a long (the
//     keeper's internal pool swap, as Jupiter's own requests do it: no jupiterMinimumOut).
import { ASSOCIATED_TOKEN_PROGRAM_ID, COMPUTE_BUDGET_PROGRAM_ID, CREATE_DECREASE_MARKET_REQUEST_DISC, MAX_CU_LIMIT, MAX_CU_PRICE_MICROLAMPORTS, PERPS_PROGRAM_ID, SYSTEM_PROGRAM_ID, TOKEN_PROGRAM_ID, USDC_MINT, USDT_MINT, WSOL_MINT } from "./constants.ts";
import { decodeCreateDecreasePositionMarketRequest, type DecreaseMarketRequestParams } from "./encode.ts";
import { CUSTODIES, MARKET_MINTS } from "../jupiter/constants.ts";
import { classify as classifyAdd, TxRejected } from "./structural.ts";
import type { WireInstruction, WireMessage } from "./wire.ts";

/** Programs a reduce may call: no System transfer, no Token instruction (nothing leaves the wallet but fees and rent). */
const REDUCE_PROGRAMS = new Set([COMPUTE_BUDGET_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID, PERPS_PROGRAM_ID]);

const fail = (m: string): never => {
  throw new TxRejected(m);
};

/** True when the message calls the Perps program with the decrease-request discriminator (routes /api/rpc to this check). */
export function isReduceMessage(m: WireMessage): boolean {
  return m.instructions.some((ix) => ix.programId === PERPS_PROGRAM_ID && ix.data.length >= 8 && CREATE_DECREASE_MARKET_REQUEST_DISC.every((b, i) => ix.data[i] === b));
}

export type ReduceIxKind =
  | { kind: "cuLimit"; units: number }
  | { kind: "cuPrice"; microLamports: bigint }
  | { kind: "ataCreateIdempotent" }
  | { kind: "perpsDecrease"; params: DecreaseMarketRequestParams };

function classify(ix: WireInstruction): ReduceIxKind {
  if (ix.programId === PERPS_PROGRAM_ID) {
    let params: DecreaseMarketRequestParams;
    try {
      params = decodeCreateDecreasePositionMarketRequest(ix.data);
    } catch (e) {
      return fail(`Jupiter Perps instruction is not createDecreasePositionMarketRequest (${(e as Error).message})`);
    }
    if (ix.accounts.length !== 16) return fail("Jupiter Perps instruction must have exactly 16 accounts");
    return { kind: "perpsDecrease", params };
  }
  // ComputeBudget and Associated Token: the exact shapes the add-collateral check accepts.
  const k = classifyAdd(ix);
  if (k.kind === "cuLimit" || k.kind === "cuPrice" || k.kind === "ataCreateIdempotent") return k;
  return fail(`instruction not allowed in a reduce: ${k.kind}`);
}

/** Collateral custody -> its mint, for the supported collaterals (JUPUSD is not offered). */
const CUSTODY_MINT: Record<string, string> = {
  [CUSTODIES.SOL]: MARKET_MINTS.SOL,
  [CUSTODIES.ETH]: MARKET_MINTS.ETH,
  [CUSTODIES.BTC]: MARKET_MINTS.BTC,
  [CUSTODIES.USDC]: USDC_MINT,
  [CUSTODIES.USDT]: USDT_MINT,
};
const LONG_COLLATERAL = new Set([CUSTODIES.SOL, CUSTODIES.ETH, CUSTODIES.BTC] as string[]);

/** Mints a reduce of this collateral custody may pay out in: its own token, or USDC for a long's SOL/ETH/BTC. */
export function allowedPayoutMints(collateralCustody: string): string[] {
  const own = CUSTODY_MINT[collateralCustody];
  if (!own) return [];
  return LONG_COLLATERAL.has(collateralCustody) ? [own, USDC_MINT] : [own];
}

const SEQ_TOKEN = ["cuLimit", "cuPrice", "ataCreateIdempotent", "perpsDecrease"];
const SEQ_SOL = ["cuLimit", "cuPrice", "perpsDecrease"];

export interface ReduceStructuralSummary {
  feePayer: string;
  cuLimit: number;
  cuPrice: bigint;
  params: DecreaseMarketRequestParams;
  perpsIx: WireInstruction;
  /** The owner's receiving-account creation; null on the SOL path (paid out as native SOL). */
  ataIx: WireInstruction | null;
  kinds: ReduceIxKind[];
}

export function checkReduceStructure(m: WireMessage): ReduceStructuralSummary {
  if (m.lookupTableCount !== 0) fail("address lookup tables are not allowed");
  if (m.numRequiredSignatures !== 1) fail("exactly one signer (the position owner) is required");
  if (m.numReadonlySigned !== 0) fail("fee payer must be writable");
  for (const ix of m.instructions) if (!REDUCE_PROGRAMS.has(ix.programId)) fail(`program not allowed: ${ix.programId}`);
  const kinds = m.instructions.map(classify);
  const seq = kinds.map((k) => k.kind).join(",");
  const path = seq === SEQ_TOKEN.join(",") ? "token" : seq === SEQ_SOL.join(",") ? "sol" : fail(`unexpected instruction sequence: ${seq}`);
  const feePayer = m.staticKeys[0];
  const cuLimit = (kinds[0] as { units: number }).units;
  const cuPrice = (kinds[1] as { microLamports: bigint }).microLamports;
  if (cuLimit > MAX_CU_LIMIT) fail(`compute unit limit ${cuLimit} > ${MAX_CU_LIMIT}`);
  if (cuPrice > MAX_CU_PRICE_MICROLAMPORTS) fail(`compute unit price ${cuPrice} > ${MAX_CU_PRICE_MICROLAMPORTS}`);
  const ataIx = path === "token" ? m.instructions[2] : null;
  const perpsIx = m.instructions[m.instructions.length - 1];
  const params = (kinds[kinds.length - 1] as { params: DecreaseMarketRequestParams }).params;
  const desiredMint = perpsIx.accounts[9].pubkey;
  if ((path === "sol") !== (desiredMint === WSOL_MINT)) fail("token account creation must be present for tokens and absent for SOL");
  if (params.collateralUsdDelta !== 0n) fail("collateralUsdDelta must be 0 (no collateral withdrawal)");
  if (params.jupiterMinimumOut !== null) fail("jupiterMinimumOut must be None (the keeper's pool swap needs none)");
  if (params.entirePosition === true) {
    if (params.sizeUsdDelta !== 0n) fail("a whole-position close carries sizeUsdDelta 0");
  } else {
    if (params.entirePosition !== null) fail("entirePosition must be None or true");
    if (params.sizeUsdDelta <= 0n) fail("sizeUsdDelta must be > 0");
  }
  if (!allowedPayoutMints(perpsIx.accounts[8].pubkey).includes(desiredMint)) fail("payout token must be the collateral token, or USDC for a long");
  const owner = perpsIx.accounts[0];
  if (owner.pubkey !== feePayer || !owner.isSigner || !owner.isWritable) fail("request owner must be the fee payer and the only signer");
  for (const ix of m.instructions) for (const a of ix.accounts) if (a.isSigner && a.pubkey !== feePayer) fail("unexpected signer");
  // The ATA instruction may only create the owner's own receiving account for the paid-out token.
  if (ataIx) {
    const ata = ataIx.accounts.map((a) => a.pubkey);
    const want = [feePayer, perpsIx.accounts[1].pubkey, feePayer, desiredMint, SYSTEM_PROGRAM_ID, TOKEN_PROGRAM_ID];
    if (ata.join() !== want.join()) fail("token account creation must target the owner's own receiving account");
  }
  return { feePayer, cuLimit, cuPrice, params, perpsIx, ataIx, kinds };
}
