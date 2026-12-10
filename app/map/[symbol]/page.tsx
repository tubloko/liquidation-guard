import type { Metadata } from "next";
import { notFound } from "next/navigation";
import MapView from "@/components/map/MapView";
import { BRAND } from "@/lib/brand/name";
import type { MarketSymbol } from "@kroklabs/core/jupiter/constants";
import { waitlistEnv } from "@/lib/waitlist/waitlist";

const SYMBOLS: MarketSymbol[] = ["SOL", "BTC", "ETH"];

export function generateStaticParams() {
  return SYMBOLS.map((symbol) => ({ symbol }));
}

/** Title and description of /map/<symbol>, also used for its link card text (og:/twitter:), not the site's defaults. */
function mapMeta(symbol: string): { title: string; description: string } {
  const s = symbol.toUpperCase();
  return {
    title: `${s} liquidation map`,
    description:
      s === "SOL"
        ? "Where every open Jupiter Perps SOL position, and Kamino / marginfi / Jupiter Lend borrower debt, gets liquidated: real on-chain levels by price, against the live mark."
        : `Where every open Jupiter Perps ${s} position gets liquidated: real on-chain open interest by liquidation price, against the live mark.`,
  };
}

export async function generateMetadata({ params }: { params: Promise<{ symbol: string }> }): Promise<Metadata> {
  const { symbol } = await params;
  const { title, description } = mapMeta(symbol);
  const cardTitle = `${title} · ${BRAND}`;
  return {
    title,
    description,
    // The og:image itself comes from ./opengraph-image.tsx (file metadata wins over these fields).
    openGraph: { title: cardTitle, description, type: "website", siteName: BRAND },
    twitter: { card: "summary_large_image", title: cardTitle, description },
  };
}

export default async function MapPage({ params }: { params: Promise<{ symbol: string }> }) {
  const { symbol } = await params;
  const s = symbol.toUpperCase() as MarketSymbol;
  if (!SYMBOLS.includes(s)) notFound();
  // The waitlist form is shown only when its storage is configured (read on the server; never sent to the browser).
  return <MapView symbol={s} waitlistEnabled={!!waitlistEnv(process.env)} />;
}
