// Usage-count beacon in the browser (server side: app/api/m, lib/metrics/metrics.ts). Fire and forget: no cookies,
// no identifiers, no retries, never blocks or breaks the page. Sends nothing when the browser has Do Not Track or
// Global Privacy Control on. What a beacon carries: lib/metrics/shared.ts.
import { MAX_WALLETS, type ActionName, type Beacon, type RouteBucket, type WalletVenue } from "./shared";

export function optedOutInBrowser(): boolean {
  if (typeof navigator === "undefined") return true;
  const n = navigator as Navigator & { globalPrivacyControl?: boolean; msDoNotTrack?: string };
  const w = typeof window === "undefined" ? undefined : (window as Window & { doNotTrack?: string });
  return n.globalPrivacyControl === true || n.doNotTrack === "1" || n.doNotTrack === "yes" || n.msDoNotTrack === "1" || w?.doNotTrack === "1";
}

function send(b: Beacon): void {
  try {
    if (typeof window === "undefined" || optedOutInBrowser()) return;
    void fetch("/api/m", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(b),
      keepalive: true,
      credentials: "omit",
      cache: "no-store",
    }).catch(() => {});
  } catch {}
}

export const trackPage = (r: RouteBucket) => send({ e: "pv", r });
export const trackAction = (n: ActionName) => send({ e: "act", n });

// Wallets already sent from this page load, with the venues sent for each ("" = the wallet itself).
const sent = new Set<string>();
/** Counts the wallets the cockpit shows (and the venues each has positions on); each pair is sent once per page load. */
export function trackWallets(list: { a: string; v: WalletVenue[] }[]): void {
  const fresh = list.filter((x) => !sent.has(`${x.a}|${x.v.join(",")}`));
  for (let i = 0; i < fresh.length; i += MAX_WALLETS) {
    const chunk = fresh.slice(i, i + MAX_WALLETS);
    for (const x of chunk) sent.add(`${x.a}|${x.v.join(",")}`);
    send({ e: "wallets", w: chunk.map((x) => (x.v.length ? { a: x.a, v: x.v } : { a: x.a })) });
  }
}
