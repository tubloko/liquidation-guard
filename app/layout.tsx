import type { Metadata, Viewport } from "next";
import Link from "next/link";
import "./globals.css";
import WalletProvider from "@/components/wallet/WalletProvider";
import ConnectButton from "@/components/wallet/ConnectButton";

export const metadata: Metadata = {
  title: "Liquidation Guard — Solana perps risk cockpit",
  description:
    "Every Jupiter Perps and Phoenix position of a wallet in one screen: exact liquidation price, distance, carry per hour, and where the market's liquidations sit. Read-only, no keys.",
};

export const viewport: Viewport = { width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen">
        <WalletProvider>
          <header className="border-b border-[var(--border)]">
            <nav className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
              <Link href="/" className="font-semibold">
                Liquidation Guard
              </Link>
              <Link href="/map/SOL" className="text-sm text-[var(--muted)] hover:text-[var(--text)]">
                Liquidation map
              </Link>
              <div className="ml-auto">
                <ConnectButton />
              </div>
            </nav>
          </header>
          <main className="mx-auto max-w-6xl px-4 py-6">{children}</main>
          <footer className="mx-auto max-w-6xl px-4 pb-8 text-xs text-[var(--muted)]">
            Read-only. Data from Solana mainnet accounts, perps-api.jup.ag and perp-api.phoenix.trade. Not financial advice.
          </footer>
        </WalletProvider>
      </body>
    </html>
  );
}
