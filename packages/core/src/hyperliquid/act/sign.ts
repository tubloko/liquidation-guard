// Hyperliquid signatures (docs/hyperliquid-actions.md "Signing"), a small port of the official Python SDK's
// hyperliquid/utils/signing.py (MIT, v0.24.1 read 2026-12-10), checked against that SDK's published test vectors
// (test/hyperliquidActions.test.ts).
//
//   L1 actions (order, updateIsolatedMargin)   keccak(msgpack(action) ‖ nonce u64 ‖ vault flag ‖ [0x00 ‖ expiresAfter u64])
//                                             = connectionId of a "phantom agent" {source: "a" mainnet | "b" testnet},
//                                             signed as EIP-712 typed data in the domain "Exchange", chainId 1337.
//   User-signed actions (usdClassTransfer)     the action itself as EIP-712 typed data in "HyperliquidSignTransaction",
//                                             chainId = action.signatureChainId (any chain; we use the wallet's own).
//
// Crypto: @noble/hashes keccak_256 and @noble/curves secp256k1 (both MIT, audited, already in the lockfile through
// @solana/web3.js; pinned as direct dependencies). The EIP-712 encoder covers the flat types these actions use:
// string, bool, uint64/uint256, address, bytes32. This module is loaded only with the action sheet.
import { keccak_256 } from "@noble/hashes/sha3";
import { secp256k1 } from "@noble/curves/secp256k1";
import { pack, type Packable } from "./msgpack.ts";

export type Hex = `0x${string}`;
export interface TypedField { name: string; type: string }
export interface TypedData {
  domain: { name: string; version: string; chainId: number; verifyingContract: Hex };
  types: Record<string, TypedField[]>;
  primaryType: string;
  message: Record<string, unknown>;
}
export interface Signature { r: Hex; s: Hex; v: 27 | 28 }

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000" as const;
const DOMAIN_FIELDS: TypedField[] = [
  { name: "name", type: "string" },
  { name: "version", type: "string" },
  { name: "chainId", type: "uint256" },
  { name: "verifyingContract", type: "address" },
];
export const L1_CHAIN_ID = 1337;

// ---- bytes ------------------------------------------------------------------------------------------------------
const utf8 = new TextEncoder();
export const toHex = (b: Uint8Array): Hex => `0x${Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("")}`;
export function fromHex(h: string): Uint8Array {
  const s = h.startsWith("0x") ? h.slice(2) : h;
  if (s.length % 2 || /[^0-9a-f]/i.test(s)) throw new Error("bad hex");
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(2 * i, 2 * i + 2), 16);
  return out;
}
const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) (out.set(p, o), (o += p.length));
  return out;
};
const u64 = (n: number | bigint) => {
  const v = BigInt(n);
  if (v < 0n || v >= 1n << 64n) throw new Error("u64 out of range");
  const b = new Uint8Array(8);
  for (let i = 0; i < 8; i++) b[7 - i] = Number((v >> BigInt(8 * i)) & 0xffn);
  return b;
};
const word = (v: bigint) => {
  const b = new Uint8Array(32);
  for (let i = 0; i < 32; i++) b[31 - i] = Number((v >> BigInt(8 * i)) & 0xffn);
  return b;
};

// ---- L1 action hash -------------------------------------------------------------------------------------------------
/** keccak(msgpack(action) ‖ nonce ‖ vault ‖ expiresAfter), as the SDK's action_hash. */
export function actionHash(action: Packable, nonce: number, vault: string | null = null, expiresAfter: number | null = null): Uint8Array {
  const parts = [pack(action), u64(nonce), vault ? concat(Uint8Array.of(1), fromHex(vault)) : Uint8Array.of(0)];
  if (expiresAfter !== null) parts.push(Uint8Array.of(0), u64(expiresAfter));
  return keccak_256(concat(...parts));
}

/** The typed data a wallet signs for an L1 action. */
export function l1TypedData(connectionId: Uint8Array, mainnet: boolean): TypedData {
  return {
    domain: { name: "Exchange", version: "1", chainId: L1_CHAIN_ID, verifyingContract: ZERO_ADDRESS },
    types: { Agent: [{ name: "source", type: "string" }, { name: "connectionId", type: "bytes32" }] },
    primaryType: "Agent",
    message: { source: mainnet ? "a" : "b", connectionId: toHex(connectionId) },
  };
}

/** The typed data a wallet signs for a user-signed action (message = the action, extra fields ignored by EIP-712). */
export function userTypedData(primaryType: string, fields: TypedField[], action: Record<string, unknown> & { signatureChainId: string }): TypedData {
  return {
    domain: { name: "HyperliquidSignTransaction", version: "1", chainId: parseInt(action.signatureChainId, 16), verifyingContract: ZERO_ADDRESS },
    types: { [primaryType]: fields },
    primaryType,
    message: action,
  };
}

// ---- EIP-712 --------------------------------------------------------------------------------------------------------
const typeString = (name: string, fields: TypedField[]) => `${name}(${fields.map((f) => `${f.type} ${f.name}`).join(",")})`;

function encodeValue(type: string, v: unknown): Uint8Array {
  if (type === "string") {
    if (typeof v !== "string") throw new Error("EIP-712: expected a string");
    return keccak_256(utf8.encode(v));
  }
  if (type === "bool") {
    if (typeof v !== "boolean") throw new Error("EIP-712: expected a bool");
    return word(v ? 1n : 0n);
  }
  if (type === "address") {
    if (typeof v !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(v)) throw new Error("EIP-712: bad address");
    return word(BigInt(v));
  }
  if (type === "bytes32") {
    if (typeof v !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(v)) throw new Error("EIP-712: bad bytes32");
    return fromHex(v);
  }
  const m = /^uint(\d+)$/.exec(type);
  if (m) {
    const n = typeof v === "bigint" ? v : typeof v === "number" && Number.isSafeInteger(v) ? BigInt(v) : typeof v === "string" && /^\d+$/.test(v) ? BigInt(v) : null;
    if (n === null || n < 0n || n >= 1n << BigInt(m[1])) throw new Error(`EIP-712: bad ${type}`);
    return word(n);
  }
  throw new Error(`EIP-712: type ${type} not supported`);
}

function structHash(name: string, fields: TypedField[], data: Record<string, unknown>): Uint8Array {
  return keccak_256(concat(keccak_256(utf8.encode(typeString(name, fields))), ...fields.map((f) => encodeValue(f.type, data[f.name]))));
}

/** The EIP-712 digest a wallet signs with eth_signTypedData_v4. */
export function typedDataDigest(t: TypedData): Uint8Array {
  const fields = t.types[t.primaryType];
  if (!fields) throw new Error("EIP-712: primary type missing");
  for (const f of fields) if (t.types[f.type]) throw new Error("EIP-712: nested types not supported");
  const domain = structHash("EIP712Domain", DOMAIN_FIELDS, t.domain as unknown as Record<string, unknown>);
  return keccak_256(concat(Uint8Array.of(0x19, 0x01), domain, structHash(t.primaryType, fields, t.message)));
}

/** JSON for eth_signTypedData_v4 (types include EIP712Domain, as wallets expect). */
export function typedDataJson(t: TypedData): string {
  return JSON.stringify({ ...t, types: { EIP712Domain: DOMAIN_FIELDS, ...t.types } });
}

// ---- signatures -----------------------------------------------------------------------------------------------------
/** Address of an uncompressed (65-byte) public key. */
export function addressOf(publicKey: Uint8Array): Hex {
  if (publicKey.length !== 65) throw new Error("expected an uncompressed public key");
  return toHex(keccak_256(publicKey.slice(1)).slice(12));
}
export const addressOfKey = (privateKey: Uint8Array): Hex => addressOf(secp256k1.getPublicKey(privateKey, false));

/** 65-byte wallet signature (r ‖ s ‖ v) → {r, s, v}. v 0/1 is normalised to 27/28. Rejects anything else. */
export function splitSignature(sig: string): Signature {
  if (!/^0x[0-9a-fA-F]{130}$/.test(sig)) throw new Error("The wallet returned a malformed signature");
  const b = fromHex(sig);
  const v = b[64] < 27 ? b[64] + 27 : b[64];
  if (v !== 27 && v !== 28) throw new Error("The wallet returned a malformed signature (v)");
  return { r: toHex(b.slice(0, 32)), s: toHex(b.slice(32, 64)), v };
}

/** Address that signed `digest`, or null when the signature is invalid. */
export function recoverAddress(digest: Uint8Array, sig: Signature): Hex | null {
  try {
    const rs = concat(fromHex(sig.r.slice(2).padStart(64, "0")), fromHex(sig.s.slice(2).padStart(64, "0")));
    const s = secp256k1.Signature.fromCompact(rs).addRecoveryBit(sig.v - 27);
    return addressOf(s.recoverPublicKey(digest).toBytes(false));
  } catch {
    return null;
  }
}

/** Signs a typed data digest with a raw key: tests, the testnet check and (if enabled) a one-time key. */
export function signDigest(digest: Uint8Array, privateKey: Uint8Array): Signature {
  const s = secp256k1.sign(digest, privateKey, { lowS: true });
  return { r: toHex(word(s.r)), s: toHex(word(s.s)), v: (27 + s.recovery!) as 27 | 28 };
}
export const signTyped = (t: TypedData, privateKey: Uint8Array) => signDigest(typedDataDigest(t), privateKey);
export const randomKey = (): Uint8Array => secp256k1.utils.randomSecretKey();
