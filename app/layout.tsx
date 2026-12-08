import type { Metadata, Viewport } from "next";
import Link from "next/link";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import WalletProvider from "@/components/wallet/WalletProvider";
import ConnectButton from "@/components/wallet/ConnectButton";
import ThemeToggle from "@/components/ui/ThemeToggle";
import { THEME_SCRIPT } from "@/lib/ui/theme";
import WalletsLink from "@/components/watchlist/WalletsLink";
import { RpcSettingsButton } from "@/components/settings/RpcSettings";
import MotionToggle from "@/components/ui/MotionToggle";
import RouteTransition from "@/components/ui/RouteTransition";
import MarkTicker from "@/components/ui/MarkTicker";
import { MOTION_SCRIPT } from "@/lib/ui/motion";
import { Github, Layers, Logo } from "@/components/ui/icons";
import SiteAnalytics from "@/components/SiteAnalytics";

const sans = Geist({ subsets: ["latin"], variable: "--font-sans-loaded", display: "swap" });
const mono = Geist_Mono({ subsets: ["latin"], variable: "--font-mono-loaded", display: "swap" });

const SITE = process.env.NEXT_PUBLIC_SITE_URL || "https://solana-liquidation-guard.vercel.app";
const DESCRIPTION =
  "Every Jupiter Perps and Phoenix position of a wallet on one screen: exact liquidation price, distance, carry per hour, and the real on-chain positions that get liquidated before you. No keys or accounts; reads only, except adding collateral, which you sign in your own wallet.";

export const metadata: Metadata = {
  metadataBase: new URL(SITE),
  title: { default: "Liquidation Guard — Solana perps liquidation cockpit", template: "%s · Liquidation Guard" },
  description: DESCRIPTION,
  applicationName: "Liquidation Guard",
  openGraph: { title: "Liquidation Guard", description: DESCRIPTION, type: "website", siteName: "Liquidation Guard" },
  twitter: { card: "summary_large_image", title: "Liquidation Guard", description: DESCRIPTION },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: [{ color: "#07090c" }],
  colorScheme: "dark light",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" data-theme="dark" className={`${sans.variable} ${mono.variable}`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: `${THEME_SCRIPT};${MOTION_SCRIPT}` }} />
      </head>
      <body className="min-h-screen">
        <div className="backdrop" aria-hidden />
        <a href="#main" className="btn btn-primary sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50">
          Skip to content
        </a>
        <WalletProvider>
          <header className="topbar sticky top-0 z-30 border-b border-line bg-[color-mix(in_srgb,var(--bg)_82%,transparent)] backdrop-blur-md">
            <nav className="mx-auto flex h-14 max-w-6xl items-center gap-1 px-4 sm:gap-2" aria-label="Main">
              <Link href="/" aria-label="Liquidation Guard, home" className="mr-1 flex items-center gap-2 rounded-lg py-1 pr-2 font-semibold tracking-tight sm:mr-3">
                <Logo size={26} />
                <span className="hidden whitespace-nowrap text-[15px] min-[480px]:inline">
                  Liquidation<span className="text-muted"> Guard</span>
                </span>
              </Link>
              <Link href="/map/SOL" className="btn btn-ghost btn-sm">
                <Layers size={15} className="hidden min-[400px]:block" />
                <span>
                  <span className="hidden sm:inline">Liquidation </span>
                  <span className="sm:lowercase">Map</span>
                </span>
              </Link>
              <WalletsLink />
              <div className="ml-auto flex items-center gap-1">
                <MarkTicker className="mr-1" />
                <MotionToggle className="hidden lg:inline-flex" />
                <MotionToggle compact className="!border-0 !px-1 lg:hidden" />
                <RpcSettingsButton header />
                <ThemeToggle className="hidden sm:inline-flex" />
                <ConnectButton />
              </div>
            </nav>
          </header>
          <main id="main" className="mx-auto max-w-6xl px-4 py-6 sm:py-8">
            <RouteTransition>{children}</RouteTransition>
          </main>
          <footer className="mx-auto mt-8 max-w-6xl border-t border-line px-4 py-6 text-xs text-muted">
            <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
              <span className="flex items-center gap-2">
                <Logo size={18} /> Liquidation Guard
              </span>
              <span>No keys, no accounts, no custody. Reads only, except one action you sign in your own wallet (add collateral on Jupiter Perps). The watchlist and RPC setting are stored only in this browser; the wallet addresses you view are sent to the services that read them (Solana RPC, Jupiter and Phoenix APIs) and a /w/&lt;address&gt; link reaches this site&apos;s request logs. Page views are counted with Vercel Web Analytics: no cookies, and wallet addresses are removed from the page address before it is counted.</span>
              <span className="flex items-center gap-1 sm:ml-auto">
                <a className="btn btn-ghost btn-sm" href="https://github.com/tubloko/liquidation-guard" target="_blank" rel="noreferrer">
                  <Github size={15} /> Open source (MIT)
                </a>
                <ThemeToggle />
              </span>
            </div>
            <p className="mt-3 max-w-3xl text-faint">
              Data: Solana mainnet accounts, perps-api.jup.ag and perp-api.phoenix.trade. Liquidation prices drift as fees accrue. Not financial
              advice.
            </p>
          </footer>
        </WalletProvider>
        <SiteAnalytics />
      </body>
    </html>
  );
}
