// One-time key for L1 actions (docs/hyperliquid-actions.md "Signing: why most wallets cannot sign orders"). Enabled
// (ONE_TIME_KEY_ENABLED); it is used only when the wallet refuses to sign the action itself.
//
// Hyperliquid signs orders and margin changes ("L1 actions") in the EIP-712 domain chainId 1337. MetaMask and Rabby
// refuse to sign typed data whose domain chain is not their active network (MetaMask core signature-controller
// validation.ts; Rabby provider controller signTypedDataVlidation), so they cannot sign L1 actions directly.
// Hyperliquid's own web app solves it with an "API wallet": the user's wallet signs approveAgent (a user-signed action,
// any chain) for a key the app holds, and that key signs L1 actions. Hyperliquid's official SDK: "The agent does not
// have permission to transfer or withdraw funds" (hyperliquid-python-sdk examples/basic_agent.py); the docs: "API wallets
// are only used to sign" (nonces-and-api-wallets). It can trade the account while approved.
//
// The one-time variant here (signL1):
//   0. the wallet is first asked to sign the action itself; a wallet that can (accepts chain 1337) never sees a key;
//   1. otherwise a fresh key made when the review was prepared (its approval shown in "What you sign" first);
//   2. the wallet signs approveAgent for it, named "krok valid_until <nonce + 10 min>" (a named agent: Hyperliquid's own
//      unnamed agent is untouched; the next approval with the same name replaces it); it must recover to the owner and
//      Hyperliquid must accept it;
//   3. the key signs exactly the guarded action (verifySigned re-checks it), once;
//   4. the key bytes are zeroed: after use, on any error, and by the sheet on close, edit or a hidden tab.
import { randomKey, addressOfKey, recoverAddress, signTyped, splitSignature, typedDataDigest, typedDataJson, userTypedData, type TypedData, type TypedField } from "./sign.ts";
import { HlRejected, verifySigned, type Prepared } from "./guard.ts";
import type { SendOutcome } from "./outcome.ts";

/** The one-time key path is enabled; with false, a wallet that refuses chain 1337 cannot sign L1 actions. */
export const ONE_TIME_KEY_ENABLED = true;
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
  if (keys !== "type,signatureChainId,hyperliquidChain,agentAddress,agentName,nonce") throw new HlRejected("approveAgent: unexpected fields");
  if (a.agentAddress !== agentAddress.toLowerCase()) throw new HlRejected("approveAgent: not the one-time key");
  if (a.signatureChainId !== chainIdHex || a.hyperliquidChain !== (mainnet ? "Mainnet" : "Testnet")) throw new HlRejected("approveAgent: wrong chain");
  const m = /^krok valid_until (\d{13})$/.exec(a.agentName);
  if (!m || Number(m[1]) <= a.nonce || Number(m[1]) - a.nonce > 15 * 60_000) throw new HlRejected("approveAgent: expiry missing or too far");
}

/**
 * A one-time key and the approval the wallet will be asked to sign for it, made when a review is prepared so that the
 * approval can be shown before the wallet opens. Usable once; `wipe()` zeroes the key and is idempotent.
 */
export class OneTimeKey {
  readonly address: string;
  readonly approve: ApproveAgentAction;
  readonly typed: TypedData;
  readonly json: string;
  private key: Uint8Array;
  private spent = false;
  constructor(chainIdHex: string, mainnet: boolean, nonce: number, key: Uint8Array = randomKey()) {
    this.key = key;
    this.address = addressOfKey(key);
    this.approve = Object.freeze(approveAgent(this.address, chainIdHex, mainnet, nonce));
    checkApprove(this.approve, this.address, chainIdHex, mainnet);
    this.typed = approveTyped(this.approve);
    this.json = typedDataJson(this.typed);
  }
  get wiped(): boolean {
    return this.key.every((b) => b === 0);
  }
  get used(): boolean {
    return this.spent;
  }
  /** Valid until (ms), from the approval's name. */
  get until(): number {
    return this.approve.nonce + AGENT_TTL_MS;
  }
  wipe(): void {
    this.key.fill(0);
  }
  /** Signs `t` once; marks the key spent first, so a second call (or a call after wipe) throws. */
  signOnce(t: TypedData): ReturnType<typeof signTyped> {
    if (this.spent) throw new HlRejected("This one-time key was already used. Review again.");
    this.spent = true;
    if (this.wiped) throw new HlRejected("The one-time key was deleted (sheet closed or tab hidden). Review again.");
    return signTyped(t, this.key);
  }
}

export interface L1Deps {
  /** eth_signTypedData_v4 by the owner's wallet; rejects with the wallet's error. */
  walletSign(json: string): Promise<string>;
  /** The wallet's chain right now (hex). */
  chainId(): Promise<string>;
  send(body: string): Promise<SendOutcome>;
  /** The wallet refused only because of the domain's chain (MetaMask, Rabby on chain 1337). */
  isChainMismatch(e: unknown): boolean;
  /** Skip the direct attempt (this wallet already refused chain 1337 in this tab). */
  skipDirect?: boolean;
}

export type L1Signed = { body: string; via: "wallet" } | { body: string; via: "one-time key"; approved: true };

/**
 * Signs a prepared L1 action: the wallet itself when it can, else the one-time key `k` (approved by the wallet first).
 * The key is wiped before this returns or throws. Throws HlRejected / the wallet's error; nothing is sent then, except
 * the approval itself when Hyperliquid accepted it and a later step failed (harmless: the key is gone, it expires).
 */
export async function signL1(p: Prepared, owner: string, connected: string, k: OneTimeKey | null, d: L1Deps): Promise<L1Signed> {
  if (p.action.type === "usdClassTransfer") throw new HlRejected("A transfer is signed by the wallet itself");
  try {
    if (!d.skipDirect || !k || !ONE_TIME_KEY_ENABLED) {
      try {
        const sig = await d.walletSign(p.typedJson);
        return { body: verifySigned(p, sig, connected).body, via: "wallet" };
      } catch (e) {
        if (!k || !ONE_TIME_KEY_ENABLED || !d.isChainMismatch(e)) throw e;
      }
    }
    if (k.used || k.wiped) throw new HlRejected("This one-time key was already used. Review again.");
    if (connected.toLowerCase() !== owner) throw new HlRejected("the connected wallet does not own this position");
    const chain = await d.chainId();
    if (chain !== k.approve.signatureChainId) throw new HlRejected("Your wallet's network changed. Review again.");
    if (Date.now() > k.until - 60_000) throw new HlRejected("The one-time key is about to expire. Review again.");
    const asig = splitSignature(await d.walletSign(k.json));
    if (recoverAddress(typedDataDigest(k.typed), asig) !== owner) throw new HlRejected("The approval was not signed by the position's owner. Nothing was sent.");
    const ok = await d.send(JSON.stringify({ action: k.approve, nonce: k.approve.nonce, signature: asig }));
    if (ok.k !== "accepted") throw new HlRejected(`Hyperliquid did not accept the one-time key (${ok.k === "refused" || ok.k === "unknown" ? ok.reason : ok.k}). The order was not sent.`);
    const s = k.signOnce(p.typed);
    return { body: verifySigned(p, `${s.r}${s.s.slice(2)}${s.v.toString(16)}`, connected, k.address).body, via: "one-time key", approved: true };
  } finally {
    k?.wipe();
  }
}
