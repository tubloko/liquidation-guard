// After the wallet signs (signTransaction, never signAndSend): the signed transaction must carry, byte for byte, the
// message that passed the guard and the simulation. Any difference (a wallet-injected priority-fee or assertion
// instruction, a new blockhash, a different account order) means the bytes the user would broadcast are not the
// bytes we checked, so we refuse to broadcast and say what changed. The guard then runs once more on the signed
// transaction itself, and only that transaction goes to sendTransaction.
import { assertOnlyExpectedInstructions, type GuardResult, type Intent } from "./guard.ts";
import { b58encode } from "./base58.ts";
import { parseMessage, parseTransaction, bytesToB64, type WireMessage } from "./wire.ts";

export class SignedTxMismatch extends Error {
  constructor(readonly detail: string) {
    super(
      `Your wallet returned a different transaction than the one we checked and simulated (${detail}). ` +
        "Nothing was sent. Some wallets add their own instructions (priority fees, protection checks) when they sign; " +
        "we only broadcast the exact bytes that passed the guard.",
    );
  }
}

export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Short, human-readable description of how message `got` differs from `want` (both parsed). */
export function describeMessageDiff(want: WireMessage, got: WireMessage): string {
  const out: string[] = [];
  if (want.version !== got.version) out.push(`message version ${String(want.version)} → ${String(got.version)}`);
  if (want.recentBlockhash !== got.recentBlockhash) out.push("different recent blockhash");
  if (want.staticKeys[0] !== got.staticKeys[0]) out.push("different fee payer");
  if (want.instructions.length !== got.instructions.length) {
    const wantP = new Set(want.instructions.map((i) => i.programId));
    const added = [...new Set(got.instructions.map((i) => i.programId).filter((p) => !wantP.has(p)))];
    out.push(`${want.instructions.length} → ${got.instructions.length} instructions${added.length ? `, new program(s): ${added.map((p) => p.slice(0, 8) + "…").join(", ")}` : ""}`);
  } else {
    want.instructions.forEach((w, i) => {
      const g = got.instructions[i];
      if (w.programId !== g.programId) out.push(`instruction ${i + 1} calls a different program`);
      else if (!bytesEqual(w.data, g.data)) out.push(`instruction ${i + 1} has different data`);
      else if (w.accounts.map((a) => a.pubkey).join() !== g.accounts.map((a) => a.pubkey).join()) out.push(`instruction ${i + 1} has different accounts`);
    });
  }
  if (want.staticKeys.join() !== got.staticKeys.join() && !out.length) out.push("different account list");
  if (want.lookupTableCount !== got.lookupTableCount) out.push("address lookup tables added");
  return out.length ? out.join("; ") : "message bytes differ";
}

export interface VerifiedSigned {
  /** The fee payer's signature, base58: the transaction id. */
  signature: string;
  /** The signed transaction exactly as the wallet returned it, base64, for sendTransaction. */
  base64: string;
  guard: GuardResult;
}

/**
 * `signed` = serialized transaction returned by the wallet; `guardedMessage` = the message bytes that passed the guard
 * and the simulation; `intent` = the same intent the first guard run used. Throws SignedTxMismatch (bytes changed)
 * or TxRejected (guard) or Error (unsigned / unparseable); returns what to broadcast.
 */
export function verifySignedTransaction(signed: Uint8Array, guardedMessage: Uint8Array, intent: Intent): VerifiedSigned {
  return verifySignedBytes(signed, guardedMessage, (b) => assertOnlyExpectedInstructions(b, intent));
}

/** The same checks for any guarded transaction: byte-identical message, one non-empty signature, `guard` re-run. */
export function verifySignedBytes<G>(signed: Uint8Array, guardedMessage: Uint8Array, guard: (signed: Uint8Array) => G): { signature: string; base64: string; guard: G } {
  let tx;
  try {
    tx = parseTransaction(signed);
  } catch (e) {
    throw new SignedTxMismatch(`unreadable signed transaction: ${(e as Error).message}`);
  }
  if (!bytesEqual(tx.message.bytes, guardedMessage)) {
    let detail = "message bytes differ";
    try {
      detail = describeMessageDiff(parseMessage(guardedMessage), tx.message);
    } catch {}
    throw new SignedTxMismatch(detail);
  }
  if (tx.signatures.length !== 1) throw new SignedTxMismatch(`expected exactly one signature, got ${tx.signatures.length}`);
  const sig = tx.signatures[0];
  if (sig.every((b) => b === 0)) throw new Error("The wallet returned the transaction without a signature. Nothing was sent.");
  // Second guard run on the signed transaction itself (same intent as before signing).
  return { signature: b58encode(sig), base64: bytesToB64(signed), guard: guard(signed) };
}
