// Mobile: a phone browser (Safari, Chrome) has no wallet extension, so Wallet Standard finds nothing. Phantom and
// Solflare open a page inside their in-app browser (which injects the wallet) through their documented universal
// links: https://phantom.app/ul/browse/<url>?ref=<origin> and https://solflare.com/ul/v1/browse/<url>?ref=<origin>.
// Only the current page URL and our origin go into the link (both public); nothing else is shared.
export interface WalletBrowseLink { name: string; href: string }

export function walletBrowseLinks(pageUrl: string): WalletBrowseLink[] {
  const u = new URL(pageUrl);
  if (u.protocol !== "https:" && u.hostname !== "localhost") return [];
  const url = encodeURIComponent(u.toString());
  const ref = encodeURIComponent(u.origin);
  return [
    { name: "Phantom", href: `https://phantom.app/ul/browse/${url}?ref=${ref}` },
    { name: "Solflare", href: `https://solflare.com/ul/v1/browse/${url}?ref=${ref}` },
  ];
}

/** Phone or tablet browser (no extensions): show the "open in your wallet's browser" helper. */
export function isMobileBrowser(ua: string, maxTouchPoints = 0): boolean {
  return /Android|iPhone|iPad|iPod|Mobile/i.test(ua) || (/Macintosh/.test(ua) && maxTouchPoints > 1);
}
