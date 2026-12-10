// Synthetic public keys for test fixtures, tests and docs: the repo keeps no real user, trader, signer, fee-payer or
// other wallet address (user decision 2026-12-04). Protocol accounts (programs, mints, pools, custodies, reserves,
// banks, oracles) stay real; they are listed in test/known-accounts.json and checked by test/noRealWallets.test.ts.
//
//   syntheticKeypair(label) = Keypair.fromSeed(sha256("liquidation-guard synthetic key v1/" + label))
//
// One fixed label per replaced wallet (e.g. "jupiter/wallet-04", "sp2/wallet-02"), so every file that refers to the
// same wallet uses the same synthetic key. The private keys are public by construction: never fund these addresses.
// Accounts derived from a wallet (Jupiter position PDAs, position-request PDAs, ATAs) are recomputed from the
// synthetic key with the same derivations the app uses, so decoders and PDA checks still hold.
import { createHash } from "node:crypto";
import { Keypair, PublicKey } from "@solana/web3.js";
import { b64ToBytes } from "../src/jupiter/bytes.ts";
import { JLP_POOL, PERPS_PROGRAM_ID } from "../src/jupiter/constants.ts";
import { walletPositionPdas } from "../src/jupiter/pdas.ts";
import { POSITION_OFFSETS, DISC } from "../src/jupiter/layout.ts";

const sha256 = (s: string) => new Uint8Array(createHash("sha256").update(s).digest());

export const syntheticKeypair = (label: string): Keypair => Keypair.fromSeed(sha256(`liquidation-guard synthetic key v1/${label}`));
export const syntheticKey = (label: string): string => syntheticKeypair(label).publicKey.toBase58();
/** 32 bytes that are not a key (e.g. a replacement recent blockhash). */
export const syntheticBytes = (label: string): Uint8Array => sha256(`liquidation-guard synthetic bytes v1/${label}`);

// ---- Jupiter fixtures (test/fixtures/jupiter/wallet-NN.json) ------------------------------------------------------

export interface JupFixtureFile {
  owner: string;
  nowSec: number;
  slot: number;
  /** The owner's 12 position PDAs (walletPositionPdas order) then the 6 custodies; base64 data or null. */
  accounts: Record<string, string | null>;
  api: { positionPubkey: string; [k: string]: string }[];
}

const enc = new TextEncoder();
const bytesToB64 = (b: Uint8Array) => Buffer.from(b).toString("base64");
const BUMP_OFFSET = 209; // Position.bump (u8) right after lockedAmount

/**
 * The same fixture for another owner: position PDAs re-derived, Position.owner and Position.bump rewritten, API
 * position keys mapped. Every other byte (sizes, prices, custodies) is unchanged, so liquidation math is unchanged.
 */
export function rekeyJupiterFixture(fx: JupFixtureFile, owner: string): JupFixtureFile {
  const before = walletPositionPdas(fx.owner);
  const after = walletPositionPdas(owner);
  const keys = Object.keys(fx.accounts);
  before.forEach((p, i) => {
    if (keys[i] !== p.pubkey) throw new Error(`fixture account ${i} is not the owner's position PDA ${i}`);
  });
  const map = new Map(before.map((p, i) => [p.pubkey, after[i]]));
  const ownerBytes = new PublicKey(owner).toBytes();
  const accounts: Record<string, string | null> = {};
  for (const [k, v] of Object.entries(fx.accounts)) {
    const to = map.get(k);
    if (!to) {
      accounts[k] = v; // custody
      continue;
    }
    if (v === null) {
      accounts[to.pubkey] = null;
      continue;
    }
    const b = b64ToBytes(v);
    if (!DISC.Position.every((x, i) => b[i] === x)) throw new Error("position PDA holds a non-Position account");
    const [, bump] = PublicKey.findProgramAddressSync(
      [enc.encode("position"), ownerBytes, new PublicKey(JLP_POOL).toBytes(), b.subarray(POSITION_OFFSETS.custody, POSITION_OFFSETS.custody + 32), b.subarray(POSITION_OFFSETS.collateralCustody, POSITION_OFFSETS.collateralCustody + 32), new Uint8Array([to.side === "long" ? 1 : 2])],
      new PublicKey(PERPS_PROGRAM_ID),
    );
    const out = new Uint8Array(b);
    out.set(ownerBytes, POSITION_OFFSETS.owner);
    out[BUMP_OFFSET] = bump;
    accounts[to.pubkey] = bytesToB64(out);
  }
  const api = fx.api.map((a) => {
    const to = map.get(a.positionPubkey);
    if (!to) throw new Error("API position is not one of the owner's PDAs");
    return { ...a, positionPubkey: to.pubkey };
  });
  return { ...fx, owner, accounts, api };
}
