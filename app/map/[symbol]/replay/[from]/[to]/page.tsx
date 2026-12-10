// /map/<M>/replay/<from>/<to>: the map page opened on a cascade replay (shared from the history bar). Same shell for
// every range (the view loads the history in the browser): rendered on first visit, then cached.
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import MapView from "@/components/map/MapView";
import { BRAND } from "@/lib/brand/name";
import type { MarketSymbol } from "@kroklabs/core/jupiter/constants";
import { ANY_TIME, historyMeta, parseReplayView } from "@/lib/data/historyUrl";
import { waitlistEnv } from "@/lib/waitlist/waitlist";

const SYMBOLS: MarketSymbol[] = ["SOL", "BTC", "ETH"];
type Params = Promise<{ symbol: string; from: string; to: string }>;

export async function generateStaticParams() {
  return [];
}

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { symbol, from, to } = await params;
  const v = parseReplayView(from, to, ANY_TIME);
  if (!v) return {};
  const { title, description } = historyMeta(symbol.toUpperCase(), v);
  return {
    title,
    description,
    openGraph: { title: `${title} · ${BRAND}`, description, type: "website", siteName: BRAND },
    twitter: { card: "summary_large_image", title: `${title} · ${BRAND}`, description },
  };
}

export default async function MapReplayPage({ params }: { params: Params }) {
  const { symbol, from, to } = await params;
  const s = symbol.toUpperCase() as MarketSymbol;
  const v = parseReplayView(from, to, ANY_TIME);
  if (!SYMBOLS.includes(s) || !v) notFound();
  return <MapView symbol={s} initial={v} waitlistEnabled={!!waitlistEnv(process.env)} />;
}
