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
import { randomKey, addressOfKey, userTypedData, type TypedData, type TypedField } from "./sign";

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
