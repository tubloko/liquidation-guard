// assertKaminoIntent: the last check before the wallet is ever called for a Kamino action. It parses the exact message
// bytes that will be signed, applies the structural allow-list (./structural.ts), then checks every account of every
// instruction against the obligation as freshly read and the user's intent, deriving each PDA / token account again.
import { SYSTEM_PROGRAM_ID, TOKEN_PROGRAM_ID, WSOL_MINT } from "../tx/constants.ts";
import { TxRejected } from "../tx/structural.ts";
import { parseMessage, parseTransaction, type WireMessage } from "../tx/wire.ts";
import { verifySignedBytes } from "../tx/signed.ts";
import type { ObligationRefs, ReserveRefs } from "./accounts.ts";
import { actionFarm, ataFor, marketAuthority, obligationFarmState, refreshOrder, type KaminoActionKind } from "./build.ts";
import { FARMS_PROGRAM_ID, KLEND_PROGRAM_ID, SYSVAR_INSTRUCTIONS_ID, U64_MAX } from "./constants.ts";
import { checkKaminoStructure, type KaminoSummary } from "./structural.ts";

export interface KaminoIntent {
  /** Connected wallet = obligation owner = fee payer. */
  wallet: string;
  kind: KaminoActionKind;
  /** Obligation as re-read from chain right before building. */
  obligation: ObligationRefs;
  /** Every reserve of the obligation, as re-read. */
  reserves: Map<string, ReserveRefs>;
  /** The reserve repaid / deposited into. */
  reserve: string;
  /** Base units; U64_MAX = repay the whole debt. */
  amount: bigint;
  /** SOL only: lamports wrapped (exact). */
  wrapLamports?: bigint;
}

export interface KaminoGuardResult extends KaminoSummary {
  message: WireMessage;
}

const fail = (m: string): never => {
  throw new TxRejected(m);
};
const optKey = (k: string | null) => k ?? KLEND_PROGRAM_ID;

export function assertKaminoIntent(bytes: Uint8Array, intent: KaminoIntent, opts: { isMessage?: boolean } = {}): KaminoGuardResult {
  let m: WireMessage;
  try {
    m = opts.isMessage ? parseMessage(bytes) : parseTransaction(bytes).message;
  } catch (e) {
    return fail(`cannot parse transaction (${(e as Error).message})`);
  }
  const s = checkKaminoStructure(m);
  const o = intent.obligation;
  const r = intent.reserves.get(intent.reserve) ?? fail("reserve not read");
  if (o.owner !== intent.wallet) fail("connected wallet is not the obligation owner");
  if (s.feePayer !== intent.wallet) fail("fee payer is not the connected wallet");
  if (s.action !== intent.kind) fail(`instruction is ${s.action}, expected ${intent.kind}`);
  if (s.obligation !== o.address) fail("instruction targets another obligation");
  if (s.market !== o.market || r.market !== o.market) fail("instruction targets another market");
  if (s.reserve !== r.address) fail("instruction targets another reserve");
  if (o.referrer) fail("obligations with a referrer are not supported");
  if (s.amount !== intent.amount) fail("amount does not match what you entered");
  if (intent.kind === "repay" && !o.borrows.some((b) => b.reserve === r.address)) fail("the obligation has no debt in this reserve");
  if (intent.kind === "deposit" && !o.deposits.some((d) => d.reserve === r.address)) fail("the obligation has no deposit in this reserve");
  const isSol = r.mint === WSOL_MINT;
  if ((s.wrap !== null) !== isSol) fail("SOL wrap present/absent does not match the token");
  if (isSol && s.wrap!.lamports !== (intent.wrapLamports ?? intent.amount)) fail("wrapped lamports do not match");
  if (isSol && r.tokenProgram !== TOKEN_PROGRAM_ID) fail("wSOL must use SPL Token");

  const source = ataFor(r.mint, intent.wallet, r.tokenProgram);
  if (s.source !== source) fail("tokens must come from your own token account");
  const farm = actionFarm(intent.kind, r);
  const farmUser = farm ? obligationFarmState(farm, o.address) : null;
  const lma = marketAuthority(o.market);
  // [pubkey, writable] per account, in IDL order.
  const expected: [string, boolean][] =
    intent.kind === "repay"
      ? [
          [intent.wallet, false], [o.address, true], [o.market, false], [r.address, true], [r.mint, false], [r.supplyVault, true], [source, true],
          [r.tokenProgram, false], [SYSVAR_INSTRUCTIONS_ID, false], [optKey(farmUser), !!farm], [optKey(farm), !!farm], [lma, false], [FARMS_PROGRAM_ID, false],
          ...(o.elevationGroup ? o.deposits.map((d) => [d.reserve, true] as [string, boolean]) : []),
        ]
      : [
          [intent.wallet, true], [o.address, true], [o.market, false], [lma, false], [r.address, true], [r.mint, false], [r.supplyVault, true],
          [r.collateralMint, true], [r.collateralSupplyVault, true], [source, true], [KLEND_PROGRAM_ID, false], [TOKEN_PROGRAM_ID, false],
          [r.tokenProgram, false], [SYSVAR_INSTRUCTIONS_ID, false], [optKey(farmUser), !!farm], [optKey(farm), !!farm], [FARMS_PROGRAM_ID, false],
        ];
  if (s.actionIx.accounts.length !== expected.length) fail(`${intent.kind}: ${s.actionIx.accounts.length} accounts, expected ${expected.length}`);
  s.actionIx.accounts.forEach((a, i) => {
    const [k, w] = expected[i];
    if (a.pubkey !== k) fail(`${intent.kind} account ${i} is ${a.pubkey}, expected ${k}`);
    if (w && !a.isWritable) fail(`${intent.kind} account ${i} must be writable`);
  });

  // Refreshes: every reserve of the obligation, each with its own oracle accounts; refresh_obligation lists deposits
  // then borrows in slot order (after a full repay, without the repaid reserve).
  const order = refreshOrder(o, r.address);
  const reserveRefreshes = m.instructions.filter((_, n) => s.kinds[n].kind === "refreshReserve");
  const perPass = order.length;
  if (reserveRefreshes.length !== perPass * (s.postRefresh ? 2 : 1)) fail("every reserve of the obligation must be refreshed exactly once per pass");
  reserveRefreshes.forEach((x, n) => {
    const key = order[n % perPass];
    const rr = intent.reserves.get(key) ?? fail("reserve not read");
    const want = [key, o.market, optKey(rr.pyth), optKey(rr.switchboardPrice), optKey(rr.switchboardTwap), optKey(rr.scope)];
    if (x.accounts.map((a) => a.pubkey).join() !== want.join()) fail(`refresh_reserve ${n + 1} does not match reserve ${key}`);
  });
  const obRefreshes = m.instructions.filter((_, n) => s.kinds[n].kind === "refreshObligation");
  obRefreshes.forEach((x, n) => {
    const gone = n === 1 && intent.kind === "repay" && intent.amount === U64_MAX ? r.address : undefined;
    const want = [o.market, o.address, ...o.deposits.map((d) => d.reserve), ...o.borrows.filter((b) => b.reserve !== gone).map((b) => b.reserve)];
    if (x.accounts.map((a) => a.pubkey).join() !== want.join()) fail("refresh_obligation reserves do not match the obligation");
  });

  if (s.wrap) {
    const ata = m.instructions[2].accounts.map((a) => a.pubkey);
    if (ata.join() !== [intent.wallet, source, intent.wallet, WSOL_MINT, SYSTEM_PROGRAM_ID, TOKEN_PROGRAM_ID].join()) fail("wSOL account creation does not target your own wSOL account");
  }

  // Every writable account in the whole message must be one this action is expected to change.
  const allowedWritable = new Set<string>([intent.wallet, o.address, source, r.supplyVault, ...order]);
  if (intent.kind === "deposit") (allowedWritable.add(r.collateralMint), allowedWritable.add(r.collateralSupplyVault));
  if (farm && farmUser) (allowedWritable.add(farm), allowedWritable.add(farmUser));
  m.staticKeys.forEach((k, i) => {
    const writable = i < m.numRequiredSignatures ? i < m.numRequiredSignatures - m.numReadonlySigned : i < m.staticKeys.length - m.numReadonlyUnsigned;
    if (writable && !allowedWritable.has(k)) fail(`unexpected writable account ${k}`);
  });
  return { ...s, message: m };
}

/** Checks the wallet's signed bytes against the guarded message and the same intent; returns what to broadcast. */
export function verifySignedKamino(signed: Uint8Array, guardedMessage: Uint8Array, intent: KaminoIntent) {
  return verifySignedBytes(signed, guardedMessage, (b) => assertKaminoIntent(b, intent));
}
