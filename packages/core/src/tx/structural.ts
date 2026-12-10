// Structural allow-list for the add-collateral transaction. Dependency-free (runs in the browser guard AND in the
// /api/rpc Edge function before simulateTransaction / sendTransaction are forwarded). It does not know the user's
// intent; guard.ts adds the exact-account / exact-amount checks on top of this.
import {
  ALLOWED_PROGRAMS, ASSOCIATED_TOKEN_PROGRAM_ID, COMPUTE_BUDGET_PROGRAM_ID, MAX_CU_LIMIT, MAX_CU_PRICE_MICROLAMPORTS,
  PERPS_PROGRAM_ID, SYSTEM_PROGRAM_ID, TOKEN_PROGRAM_ID,
} from "./constants.ts";
import { decodeCreateIncreasePositionMarketRequest, type IncreaseMarketRequestParams } from "./encode.ts";
import type { WireInstruction, WireMessage } from "./wire.ts";

export class TxRejected extends Error {
  constructor(message: string) {
    super(`Transaction rejected by the guard: ${message}`);
  }
}
const fail = (m: string): never => {
  throw new TxRejected(m);
};

const u32 = (d: Uint8Array, o: number) => new DataView(d.buffer, d.byteOffset, d.byteLength).getUint32(o, true);
const u64 = (d: Uint8Array, o: number) => new DataView(d.buffer, d.byteOffset, d.byteLength).getBigUint64(o, true);

export type IxKind =
  | { kind: "cuLimit"; units: number }
  | { kind: "cuPrice"; microLamports: bigint }
  | { kind: "ataCreateIdempotent" }
  | { kind: "systemTransfer"; lamports: bigint }
  | { kind: "syncNative" }
  | { kind: "closeAccount" }
  | { kind: "perpsRequest"; params: IncreaseMarketRequestParams };

/** Classifies one instruction or throws. Only the exact instruction types the app builds are recognised. */
export function classify(ix: WireInstruction): IxKind {
  const d = ix.data;
  switch (ix.programId) {
    case COMPUTE_BUDGET_PROGRAM_ID:
      if (d.length === 5 && d[0] === 2) return { kind: "cuLimit", units: u32(d, 1) };
      if (d.length === 9 && d[0] === 3) return { kind: "cuPrice", microLamports: u64(d, 1) };
      return fail("unexpected ComputeBudget instruction");
    case ASSOCIATED_TOKEN_PROGRAM_ID:
      if (d.length === 1 && d[0] === 1 && ix.accounts.length === 6) return { kind: "ataCreateIdempotent" };
      return fail("unexpected Associated Token instruction");
    case SYSTEM_PROGRAM_ID:
      if (d.length === 12 && u32(d, 0) === 2 && ix.accounts.length === 2) return { kind: "systemTransfer", lamports: u64(d, 4) };
      return fail("unexpected System instruction (only Transfer is allowed)");
    case TOKEN_PROGRAM_ID:
      if (d.length === 1 && d[0] === 17 && ix.accounts.length === 1) return { kind: "syncNative" };
      if (d.length === 1 && d[0] === 9 && ix.accounts.length === 3) return { kind: "closeAccount" };
      return fail("unexpected Token instruction (only SyncNative and CloseAccount are allowed)");
    case PERPS_PROGRAM_ID: {
      let params: IncreaseMarketRequestParams;
      try {
        params = decodeCreateIncreasePositionMarketRequest(d);
      } catch (e) {
        return fail(`Jupiter Perps instruction is not createIncreasePositionMarketRequest (${(e as Error).message})`);
      }
      if (ix.accounts.length !== 16) return fail("Jupiter Perps instruction must have exactly 16 accounts");
      return { kind: "perpsRequest", params };
    }
    default:
      return fail(`program not allowed: ${ix.programId}`);
  }
}

const SEQ_STABLE = ["cuLimit", "cuPrice", "perpsRequest"];
const SEQ_SOL = ["cuLimit", "cuPrice", "ataCreateIdempotent", "systemTransfer", "syncNative", "perpsRequest", "closeAccount"];

export interface StructuralSummary {
  path: "stable" | "sol";
  feePayer: string;
  cuLimit: number;
  cuPrice: bigint;
  params: IncreaseMarketRequestParams;
  perpsIx: WireInstruction;
  kinds: IxKind[];
}

/** Rules every add-collateral transaction must satisfy regardless of who built it. */
export function checkStructure(m: WireMessage): StructuralSummary {
  if (m.lookupTableCount !== 0) fail("address lookup tables are not allowed");
  if (m.numRequiredSignatures !== 1) fail("exactly one signer (the position owner) is required");
  if (m.numReadonlySigned !== 0) fail("fee payer must be writable");
  for (const ix of m.instructions) if (!ALLOWED_PROGRAMS.has(ix.programId)) fail(`program not allowed: ${ix.programId}`);
  const kinds = m.instructions.map(classify);
  const seq = kinds.map((k) => k.kind).join(",");
  const path = seq === SEQ_STABLE.join(",") ? "stable" : seq === SEQ_SOL.join(",") ? "sol" : fail(`unexpected instruction sequence: ${seq}`);
  const feePayer = m.staticKeys[0];
  const cuLimit = (kinds[0] as { units: number }).units;
  const cuPrice = (kinds[1] as { microLamports: bigint }).microLamports;
  if (cuLimit > MAX_CU_LIMIT) fail(`compute unit limit ${cuLimit} > ${MAX_CU_LIMIT}`);
  if (cuPrice > MAX_CU_PRICE_MICROLAMPORTS) fail(`compute unit price ${cuPrice} > ${MAX_CU_PRICE_MICROLAMPORTS}`);
  const perpsIdx = kinds.findIndex((k) => k.kind === "perpsRequest");
  const perpsIx = m.instructions[perpsIdx];
  const params = (kinds[perpsIdx] as { params: IncreaseMarketRequestParams }).params;
  if (params.sizeUsdDelta !== 0n) fail("sizeUsdDelta must be 0 (collateral only)");
  if (params.jupiterMinimumOut !== null) fail("swap leg not allowed (jupiterMinimumOut must be None)");
  if (params.collateralTokenDelta <= 0n) fail("amount must be > 0");
  const owner = perpsIx.accounts[0];
  if (owner.pubkey !== feePayer || !owner.isSigner || !owner.isWritable) fail("request owner must be the fee payer and the only signer");
  // Every signer/writable flag outside the owner must be on an account the Perps instruction or the wSOL wrap touches.
  for (const ix of m.instructions)
    for (const a of ix.accounts) if (a.isSigner && a.pubkey !== feePayer) fail("unexpected signer");
  if (path === "sol") {
    const tr = m.instructions[3];
    if (tr.accounts[0].pubkey !== feePayer) fail("System transfer must come from the owner");
    if ((kinds[3] as { lamports: bigint }).lamports !== params.collateralTokenDelta) fail("wrapped lamports must equal the collateral amount");
    if (tr.accounts[1].pubkey !== perpsIx.accounts[1].pubkey) fail("System transfer must go to the owner's own wSOL account (the funding account)");
    const close = m.instructions[6];
    if (close.accounts[0].pubkey !== perpsIx.accounts[1].pubkey || close.accounts[1].pubkey !== feePayer || close.accounts[2].pubkey !== feePayer)
      fail("CloseAccount must close the owner's wSOL account back to the owner");
  }
  return { path, feePayer, cuLimit, cuPrice, params, perpsIx, kinds };
}
