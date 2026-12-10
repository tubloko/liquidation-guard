// One-time key for L1 actions (docs/hyperliquid-actions.md "Why most wallets cannot sign orders"). OFF: an owner
// decision (2026-12-10), because the app itself would sign the order with a key it generated.
//
// Hyperliquid signs orders and margin changes ("L1 actions") in the EIP-712 domain chainId 1337. MetaMask and Rabby
// refuse to sign typed data whose domain chain is not their active network (MetaMask core signature-controller
// validation.ts; Rabby provider controller signTypedDataVlidation), so they cannot sign L1 actions directly.
// Hyperliquid's own web app solves it with an "API wallet": the user's wallet signs approveAgent (a user-signed action,
// any chain) for a key the app holds, and that key signs L1 actions. The one-time variant here:
//   1. a fresh key in memory; 2. the wallet signs approveAgent for it, named "krok valid_until <now + 10 min>"
//   (a named agent: Hyperliquid's own unnamed agent is untouched; a later approval with the same name replaces it);
//   3. the key signs exactly the guarded action; 4. the key is dropped. An API wallet only signs: it cannot withdraw or
//   send funds to another address (user-signed actions need the account's own signature).
import { randomKey, addressOfKey, recoverAddress, signTyped, splitSignature, typedDataDigest, typedDataJson, userTypedData, type TypedData, type TypedField } from "./sign";
import { verifySigned, type Prepared } from "./guard";
import { nextNonce } from "./build";
import type { SendOutcome } from "./exchange";

/** Owner decision pending: keep false until the owner accepts the app signing with a one-time key. */
export const ONE_TIME_KEY_ENABLED = false;
export const AGENT_NAME = "krok";
export const AGENT_TTL_MS = 10 * 60_000;

export const APPROVE_AGENT_FIELDS: TypedField[] = [
  { name: "hyperliquidChain", type: "string" },
  { name: "agentAddress", type: "address" },
  { name: "agentName", type: "string" },
  { name: "nonce", type: "uint64" },
];
export const APPROVE_AGENT_TYPE = "HyperliquidTransaction:ApproveAgent";

export interface ApproveAgentAction { type: "approveAgent"; signatureChainId: string; hyperliquidChain: "Mainnet" | "Testnet"; agentAddress: string; agentName: string; nonce: number }

export function oneTimeKey(): { key: Uint8Array; address: string } {
  const key = randomKey();
  return { key, address: addressOfKey(key) };
}

export const approveAgent = (agentAddress: string, chainIdHex: string, mainnet: boolean, nonce: number): ApproveAgentAction => ({
  type: "approveAgent",
  signatureChainId: chainIdHex,
  hyperliquidChain: mainnet ? "Mainnet" : "Testnet",
  agentAddress: agentAddress.toLowerCase(),
  agentName: `${AGENT_NAME} valid_until ${nonce + AGENT_TTL_MS}`,
  nonce,
});

export const approveTyped = (a: ApproveAgentAction): TypedData => userTypedData(APPROVE_AGENT_TYPE, APPROVE_AGENT_FIELDS, a as unknown as Record<string, unknown> & { signatureChainId: string });

/** The approval names our fresh key, our name and an expiry within 15 minutes of its nonce. */
export function checkApprove(a: ApproveAgentAction, agentAddress: string, chainIdHex: string, mainnet: boolean): void {
  const keys = Object.keys(a).join();
  if (keys !== "type,signatureChainId,hyperliquidChain,agentAddress,agentName,nonce") throw new Error("approveAgent: unexpected fields");
  if (a.agentAddress !== agentAddress.toLowerCase()) throw new Error("approveAgent: not the one-time key");
  if (a.signatureChainId !== chainIdHex || a.hyperliquidChain !== (mainnet ? "Mainnet" : "Testnet")) throw new Error("approveAgent: wrong chain");
  const m = /^krok valid_until (\d{13})$/.exec(a.agentName);
  if (!m || Number(m[1]) <= a.nonce || Number(m[1]) - a.nonce > 15 * 60_000) throw new Error("approveAgent: expiry missing or too far");
}

/**
 * The one-time key flow for a prepared L1 action: the owner's wallet approves a fresh key (checked: it recovers to the
 * owner), Hyperliquid must accept the approval, then the key signs exactly the shown action and is dropped. Returns
 * the verified body to send, or throws. Not called while ONE_TIME_KEY_ENABLED is false.
 */
export async function bodyViaOneTimeKey(p: Prepared, owner: string, d: { chainId(): Promise<string>; walletSign(json: string): Promise<string>; send(body: string): Promise<SendOutcome> }): Promise<string> {
  if (p.action.type === "usdClassTransfer") throw new Error("A transfer is signed by the wallet itself");
  const chain = await d.chainId();
  let k: { key: Uint8Array; address: string } | null = oneTimeKey();
  try {
    const n = nextNonce();
    const a = approveAgent(k.address, chain, p.mainnet, n);
    checkApprove(a, k.address, chain, p.mainnet);
    const t = approveTyped(a);
    const sig = splitSignature(await d.walletSign(typedDataJson(t)));
    if (recoverAddress(typedDataDigest(t), sig) !== owner) throw new Error("The approval was not signed by the position's owner. Nothing was sent.");
    const ok = await d.send(JSON.stringify({ action: a, nonce: n, signature: sig }));
    if (ok.k !== "accepted") throw new Error(`Hyperliquid did not accept the one-time key (${ok.k === "refused" || ok.k === "unknown" ? ok.reason : ok.k}). Nothing else was sent.`);
    const s = signTyped(p.typed, k.key);
    return verifySigned(p, `${s.r}${s.s.slice(2)}${s.v.toString(16)}`, owner, k.address).body;
  } finally {
    k.key.fill(0);
    k = null;
  }
}
