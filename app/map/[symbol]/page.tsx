import { notFound } from "next/navigation";
import MapView from "@/components/map/MapView";
import type { MarketSymbol } from "@/lib/jupiter/constants";

const SYMBOLS: MarketSymbol[] = ["SOL", "BTC", "ETH"];

export function generateStaticParams() {
  return SYMBOLS.map((symbol) => ({ symbol }));
}

export async function generateMetadata({ params }: { params: Promise<{ symbol: string }> }) {
  const { symbol } = await params;
  return { title: `${symbol.toUpperCase()} liquidation map — Liquidation Guard` };
}

export default async function MapPage({ params }: { params: Promise<{ symbol: string }> }) {
  const { symbol } = await params;
  const s = symbol.toUpperCase() as MarketSymbol;
  if (!SYMBOLS.includes(s)) notFound();
  return <MapView symbol={s} />;
}
