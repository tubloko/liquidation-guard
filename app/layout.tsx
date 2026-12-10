import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import WalletProvider from "@/components/wallet/WalletProvider";
import ConnectButton from "@/components/wallet/ConnectButton";
import ThemeSwitcher, { ThemePicker } from "@/components/ui/ThemeSwitcher";
import { DEFAULT_THEME, THEME_SCRIPT } from "@/lib/ui/theme";
import WalletsLink from "@/components/watchlist/WalletsLink";
import { RpcSettingsButton } from "@/components/settings/RpcSettings";
import MotionToggle from "@/components/ui/MotionToggle";
import RouteTransition, { TLink } from "@/components/ui/RouteTransition";
import MarkTicker from "@/components/ui/MarkTicker";
import { LOGO_PLAY_SCRIPT, MOTION_SCRIPT } from "@/lib/ui/motion";
import { Github, Layers } from "@/components/ui/icons";
import { BrandIcon, BrandLockup, BrandMark } from "@/components/ui/Brand";
import { BRAND, TAGLINE } from "@/lib/brand/name";
import { SITE_URL } from "@/lib/site.mjs";
import SiteAnalytics from "@/components/SiteAnalytics";
import { ButtonLink } from "@/components/ui/Button";
import Feedback from "@/components/feedback/Feedback";
import FeedbackLink from "@/components/feedback/FeedbackLink";
import PulseChip from "@/components/pulse/PulseChip";
import AskEntry from "@/components/ask/AskEntry";
import { askEnv } from "@/lib/ask/config";
import { loginProviders } from "@/lib/auth/config";

const sans = Geist({ subsets: ["latin"], variable: "--font-sans-loaded", display: "swap" });
const mono = Geist_Mono({ subsets: ["latin"], variable: "--font-mono-loaded", display: "swap" });

// Site origin from lib/site.mjs: NEXT_PUBLIC_SITE_URL (https://kroklabs.com at the release), else the legacy Vercel host.
const DESCRIPTION =
  "Every Jupiter Perps and Phoenix position of a wallet on one screen, live on Solana, and Hyperliquid perps for an EVM account: exact liquidation price, distance, carry per hour, and the real on-chain positions that get liquidated before you. No keys or accounts; reads only, except adding collateral, which you sign in your own wallet.";

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: { default: `${BRAND} — ${TAGLINE}`, template: `%s · ${BRAND}` },
  description: DESCRIPTION,
  applicationName: BRAND,
  openGraph: { title: BRAND, description: DESCRIPTION, type: "website", siteName: BRAND },
  twitter: { card: "summary_large_image", title: BRAND, description: DESCRIPTION },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: [{ color: "#07090c" }],
  colorScheme: "dark light",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  // Ask Krok (docs/ask.md): its header entry replaces the header's Feedback link only when Ask is on; off, the header
  // is as before. The floating Feedback button stays either way.
  const ask = !!askEnv(process.env);
  return (
    <html lang="en" data-theme={DEFAULT_THEME} className={`${sans.variable} ${mono.variable}`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: `${THEME_SCRIPT};${MOTION_SCRIPT};${LOGO_PLAY_SCRIPT}` }} />
      </head>
      <body className="min-h-screen">
        <div className="backdrop" aria-hidden />
        <ButtonLink href="#main" variant="primary" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50">
          Skip to content
        </ButtonLink>
        <RouteTransition />
        <WalletProvider>
          <header className="topbar sticky top-0 z-30 bg-[color-mix(in_srgb,var(--bg)_82%,transparent)] backdrop-blur-md">
            <nav className="mx-auto flex h-14 max-w-6xl items-center gap-1 px-4 sm:gap-2" aria-label="Main">
              <TLink href="/" aria-label="Krok Labs, home" className="mr-1 flex items-center rounded-lg p-1 sm:mr-3">
                <BrandMark className="h-7 w-7 min-[480px]:hidden" />
                <BrandLockup className="hidden h-7 w-[107px] min-[480px]:block" />
              </TLink>
              <ButtonLink href="/map/SOL" variant="ghost" size="sm">
                <Layers size={15} className="hidden min-[400px]:block" />
                <span>Map</span>
              </ButtonLink>
              <WalletsLink />
              <div className="ml-auto flex items-center gap-1">
                {/* Ask first in the group (owner 2026-12-10), before the market chip; off, Feedback keeps its place. */}
                {ask && <AskEntry login={loginProviders(process.env)} />}
                <PulseChip place="header" className={ask ? "mx-1" : "mr-1"} />
                {!ask && <FeedbackLink place="header" />}
                <MarkTicker className="mr-1" />
                <RpcSettingsButton header />
                {/* With Ask on, phones below 420 px keep the header switcher's room for Ask; the footer picker stays. */}
                {ask ? (
                  <span className="hidden min-[420px]:contents">
                    <ThemeSwitcher />
                  </span>
                ) : (
                  <ThemeSwitcher />
                )}
                <ConnectButton />
              </div>
            </nav>
          </header>
          <main id="main" className="mx-auto max-w-6xl px-4 py-6 sm:py-8">
            {children}
          </main>
          {/* pb-24: room under the last line for the floating Feedback button */}
          <footer className="mx-auto mt-8 max-w-6xl px-4 pt-6 pb-24 text-[13px] text-muted">
            <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
              <span className="flex items-center gap-2">
                <BrandIcon size={16} /> Krok Labs
              </span>
              <span>
                No keys, no account, no custody. Optional actions (add collateral, Kamino and marginfi repay, Hyperliquid margin), signed in your wallet.{" "}
                <TLink className="underline underline-offset-2" href="/privacy">Privacy</TLink> · <TLink className="underline underline-offset-2" href="/method">Method</TLink> · <TLink className="underline underline-offset-2" href="/liquidations/speed">Liquidation speed</TLink> · <TLink className="underline underline-offset-2" href="/developers">API</TLink> · <FeedbackLink place="footer" />
              </span>
              <span className="flex flex-wrap items-center gap-1 sm:ml-auto">
                <MotionToggle />
                <ButtonLink variant="ghost" size="sm" href="https://github.com/tubloko/liquidation-guard" target="_blank" rel="noreferrer">
                  <Github size={15} /> Open source (MIT)
                </ButtonLink>
                <ThemePicker />
              </span>
            </div>
            <p className="mt-3 max-w-3xl">Data: Solana mainnet · Hyperliquid · Powered by Jupiter · Phoenix. Not financial advice.</p>
          </footer>
          <Feedback />
        </WalletProvider>
        <SiteAnalytics />
      </body>
    </html>
  );
}
