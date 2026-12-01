import { notFound } from "next/navigation";
import MapView from "@/components/map/MapView";
import type { MarketSymbol } from "@/lib/jupiter/constants";

const SYMBOLS: MarketSymbol[] = ["SOL", "BTC", "ETH"];

export function generateStaticParams() {
  return SYMBOLS.map((symbol) => ({ symbol }));
}

export async function generateMetadata({ params }: { params: Promise<{ symbol: string }> }) {
  const { symbol } = await params;
  return {
    title: `${symbol.toUpperCase()} liquidation map`,
    description: `Where every open Jupiter Perps ${symbol.toUpperCase()} position gets liquidated: real on-chain open interest by liquidation price, against the live mark.`,
  };
}

export default async function MapPage({ params }: { params: Promise<{ symbol: string }> }) {
  const { symbol } = await params;
  const s = symbol.toUpperCase() as MarketSymbol;
  if (!SYMBOLS.includes(s)) notFound();
  return <MapView symbol={s} />;
}
