// Browser EVM wallets for Hyperliquid accounts (docs/hyperliquid-actions.md "Wallet"). No library: EIP-6963 discovery
// (every injected wallet announces itself: MetaMask, Rabby, Phantom, Coinbase, …) with `window.ethereum` (EIP-1193) as
// the fallback, and four requests:
//   eth_requestAccounts   connect: the account address only, nothing signed
//   eth_chainId           the wallet's network (a user-signed Hyperliquid action is signed for it)
//   eth_signTypedData_v4  the one signature the app asks for, after the guard (packages/core/src/hyperliquid/act/guard.ts)
//   accountsChanged       the account switch continues the flow ("Switch to <label> in Rabby")
// One connection per tab, never automatic (like the Solana side: autoConnect off). Accounts are kept lowercase.
// A module store bound to React with useSyncExternalStore (lib/hooks/useEvmWallet.ts).

export interface Eip1193 {
  request(a: { method: string; params?: unknown[] }): Promise<unknown>;
  on?(event: string, cb: (...a: any[]) => void): void;
  removeListener?(event: string, cb: (...a: any[]) => void): void;
}
export interface EvmWalletInfo { id: string; name: string; icon?: string; rdns?: string }
export interface EvmState {
  wallets: EvmWalletInfo[];
  /** The live connection: wallet id, its current account (lowercase) and chain id (hex). */
  active: { id: string; name: string; icon?: string; address: string | null; chainId: string | null } | null;
  connecting: boolean;
  error: string | null;
}

const providers = new Map<string, Eip1193>();
let state: EvmState = { wallets: [], active: null, connecting: false, error: null };
const subs = new Set<() => void>();
const set = (p: Partial<EvmState>) => {
  state = { ...state, ...p };
  subs.forEach((f) => f());
};
export const evmSnapshot = () => state;
export const evmSubscribe = (f: () => void) => (subs.add(f), () => void subs.delete(f));
const onConnectListeners = new Set<(address: string, name: string) => void>();
/** Called with every account the live wallet exposes (connect or switch): "mine" bookkeeping. */
export const onEvmAccount = (f: (address: string, name: string) => void) => (onConnectListeners.add(f), () => void onConnectListeners.delete(f));

const EVM = /^0x[0-9a-fA-F]{40}$/;
const firstAccount = (x: unknown): string | null => (Array.isArray(x) && typeof x[0] === "string" && EVM.test(x[0]) ? x[0].toLowerCase() : null);
const hexChain = (x: unknown): string | null => (typeof x === "string" && /^0x[0-9a-fA-F]+$/.test(x) ? `0x${BigInt(x).toString(16)}` : null);
const ICON = /^data:image\/(svg\+xml|png|webp|jpeg|gif);/;

let discovered = false;
/** Ask injected wallets to announce themselves (EIP-6963); `window.ethereum` joins if nothing else answers. */
export function discoverEvm(win: (Window & { ethereum?: Eip1193 }) | undefined = typeof window === "undefined" ? undefined : window): void {
  if (!win || discovered) return;
  discovered = true;
  win.addEventListener("eip6963:announceProvider", (e: Event) => {
    const d = (e as CustomEvent).detail as { info?: { uuid?: string; name?: string; icon?: string; rdns?: string }; provider?: Eip1193 } | undefined;
    if (!d?.info?.uuid || !d.provider || typeof d.provider.request !== "function" || typeof d.info.name !== "string") return;
    if (providers.has(d.info.uuid)) return;
    providers.set(d.info.uuid, d.provider);
    set({ wallets: [...state.wallets, { id: d.info.uuid, name: d.info.name.slice(0, 40), icon: d.info.icon && ICON.test(d.info.icon) ? d.info.icon : undefined, rdns: d.info.rdns }] });
  });
  win.dispatchEvent(new Event("eip6963:requestProvider"));
  setTimeout(() => {
    if (state.wallets.length || !win.ethereum || typeof win.ethereum.request !== "function") return;
    providers.set("injected", win.ethereum);
    set({ wallets: [{ id: "injected", name: "Browser wallet" }] });
  }, 400);
}

let detach: (() => void) | null = null;

/** Connect a discovered wallet: its account address only. */
export async function connectEvm(id: string): Promise<string | null> {
  const p = providers.get(id);
  const info = state.wallets.find((w) => w.id === id);
  if (!p || !info) return null;
  set({ connecting: true, error: null });
  try {
    const address = firstAccount(await p.request({ method: "eth_requestAccounts" }));
    const chainId = hexChain(await p.request({ method: "eth_chainId" }).catch(() => null));
    detach?.();
    const onAccounts = (a: unknown) => {
      const next = firstAccount(a);
      if (!state.active || state.active.id !== id) return;
      set({ active: { ...state.active, address: next } });
      if (next) onConnectListeners.forEach((f) => f(next, info.name));
    };
    const onChain = (c: unknown) => state.active?.id === id && set({ active: { ...state.active, chainId: hexChain(c) } });
    p.on?.("accountsChanged", onAccounts);
    p.on?.("chainChanged", onChain);
    detach = () => (p.removeListener?.("accountsChanged", onAccounts), p.removeListener?.("chainChanged", onChain));
    set({ active: { id, name: info.name, icon: info.icon, address, chainId }, connecting: false });
    if (address) onConnectListeners.forEach((f) => f(address, info.name));
    return address;
  } catch (e) {
    set({ connecting: false, error: walletError(e) });
    return null;
  }
}

/** Forget the connection in this tab (EIP-1193 has no disconnect; the site permission stays in the wallet). */
export function disconnectEvm(): void {
  detach?.();
  detach = null;
  set({ active: null, error: null });
}

/** The wallet's chain right now (asked fresh: a user-signed action must name the chain the wallet signs for). */
export async function evmChainId(): Promise<string> {
  const p = state.active ? providers.get(state.active.id) : undefined;
  if (!p) throw new Error("No wallet connected");
  const c = hexChain(await p.request({ method: "eth_chainId" }));
  if (!c) throw new Error("The wallet did not report its network");
  if (state.active && state.active.chainId !== c) set({ active: { ...state.active, chainId: c } });
  return c;
}

/** eth_signTypedData_v4 by the connected account. Returns the 65-byte signature hex. */
export async function signTypedDataEvm(address: string, json: string): Promise<string> {
  const p = state.active ? providers.get(state.active.id) : undefined;
  if (!p || state.active?.address !== address) throw new Error("The connected account is not this wallet");
  const sig = await p.request({ method: "eth_signTypedData_v4", params: [address, json] });
  if (typeof sig !== "string") throw new Error("The wallet returned no signature");
  return sig;
}

/** Wallets refuse typed data whose domain chain is not their active network (MetaMask, Rabby): Hyperliquid's L1 domain is 1337. */
export const isChainMismatch = (msg: string) => /chain ?id .*(must match|should be same)|must match the active chain|chainId should be same/i.test(msg);
export const isUserRejection = (e: unknown) => !!e && typeof e === "object" && ((e as { code?: unknown }).code === 4001 || /reject|denied|cancel/i.test(String((e as { message?: unknown }).message ?? "")));

export function walletError(e: unknown): string {
  if (isUserRejection(e)) return "Request declined in the wallet.";
  const m = e && typeof e === "object" && typeof (e as { message?: unknown }).message === "string" ? (e as { message: string }).message : String(e);
  return m.slice(0, 200);
}

/** Tests only. */
export function _resetEvm(): void {
  providers.clear();
  discovered = false;
  detach = null;
  state = { wallets: [], active: null, connecting: false, error: null };
}
