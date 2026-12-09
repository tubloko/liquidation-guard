// Watchlist storage model: a list of watched wallets kept ONLY in this browser (localStorage). Pure functions so
// they are unit-tested; the React binding is lib/hooks/useWatchlist.ts. No hard limit on the number of wallets.
import type { WatchedWallet } from "./types";
import { chainOf, normalizeAddress } from "../address";

export const WATCHLIST_KEY = "lg:watchlist:v1";
/** Chip colours (hex, readable on both themes as a small dot); cycled on add, user-changeable. */
export const WALLET_COLORS = ["#8fb0ff", "#f0b23e", "#c58cff", "#4cc9f0", "#ff8fb1", "#a3d977", "#ff9f5a", "#9aa5b8"] as const;
export const LABEL_MAX = 24;

/** A Solana address, or an EVM (Hyperliquid) account in any letter case; stored normalized (lib/address.ts). */
export const looksLikeAddress = (s: string) => chainOf(s) !== null;

/** Tolerant parse of whatever is in storage: bad entries are dropped, duplicates collapse to the first. */
export function parseWatchlist(raw: string | null | undefined): WatchedWallet[] {
  let v: unknown;
  try {
    v = JSON.parse(raw ?? "null");
  } catch {
    return [];
  }
  if (!Array.isArray(v)) return [];
  const seen = new Set<string>();
  const out: WatchedWallet[] = [];
  for (const x of v) {
    if (!x || typeof x.address !== "string" || !looksLikeAddress(x.address)) continue;
    const address = normalizeAddress(x.address);
    if (seen.has(address)) continue;
    seen.add(address);
    out.push({
      address,
      label: typeof x.label === "string" && x.label.trim() ? x.label.trim().slice(0, LABEL_MAX) : undefined,
      color: typeof x.color === "string" && /^#[0-9a-f]{6}$/i.test(x.color) ? x.color : WALLET_COLORS[out.length % WALLET_COLORS.length],
      group: typeof x.group === "string" && x.group.trim() ? x.group.trim().slice(0, LABEL_MAX) : undefined,
      addedAt: typeof x.addedAt === "number" ? x.addedAt : 0,
    });
  }
  return out;
}

/** Split pasted text (one or many addresses separated by spaces, commas or new lines) into valid / invalid tokens. */
export function splitAddresses(text: string): { valid: string[]; invalid: string[] } {
  const valid: string[] = [], invalid: string[] = [];
  for (const t of text.split(/[\s,;]+/).map((s) => normalizeAddress(s)).filter(Boolean)) {
    if (looksLikeAddress(t)) valid.includes(t) || valid.push(t);
    else invalid.push(t);
  }
  return { valid, invalid };
}

export function addWallets(list: WatchedWallet[], addresses: string[], now = Date.now()): WatchedWallet[] {
  const out = [...list];
  for (const raw of addresses) {
    const a = normalizeAddress(raw);
    if (!looksLikeAddress(a) || out.some((w) => w.address === a)) continue;
    out.push({ address: a, color: WALLET_COLORS[out.length % WALLET_COLORS.length], addedAt: now });
  }
  return out;
}

export const removeWallet = (list: WatchedWallet[], address: string) => list.filter((w) => w.address !== address);

export function updateWallet(list: WatchedWallet[], address: string, patch: Partial<Pick<WatchedWallet, "label" | "color" | "group">>): WatchedWallet[] {
  return list.map((w) => {
    if (w.address !== address) return w;
    const next = { ...w, ...patch };
    next.label = next.label?.trim().slice(0, LABEL_MAX) || undefined;
    next.group = next.group?.trim().slice(0, LABEL_MAX) || undefined;
    return next;
  });
}

/** Case-insensitive search over label, group and address. */
export function filterWallets(list: WatchedWallet[], query: string): WatchedWallet[] {
  const q = query.trim().toLowerCase();
  if (!q) return list;
  return list.filter((w) => w.address.toLowerCase().includes(q) || w.label?.toLowerCase().includes(q) || w.group?.toLowerCase().includes(q));
}

/** Wallets by group, ungrouped first, groups in first-seen order. */
export function groupWallets(list: WatchedWallet[]): { group: string | null; wallets: WatchedWallet[] }[] {
  const by = new Map<string | null, WatchedWallet[]>();
  by.set(null, []);
  for (const w of list) {
    const k = w.group ?? null;
    if (!by.has(k)) by.set(k, []);
    by.get(k)!.push(w);
  }
  return [...by.entries()].filter(([, ws]) => ws.length).map(([group, wallets]) => ({ group, wallets }));
}
