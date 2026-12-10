// /map/<M>/at/<YYYY-MM-DDTHH>: the map page opened on a stored hour (shared from the history bar). The view loads its
// data in the browser, so the page is the same shell for every time: rendered on first visit, then cached.
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import MapView from "@/components/map/MapView";
import { BRAND } from "@/lib/brand/name";
import type { MarketSymbol } from "@kroklabs/core/jupiter/constants";
import { ANY_TIME, historyMeta, parseAtView } from "@/lib/data/historyUrl";
import { waitlistEnv } from "@/lib/waitlist/waitlist";

const SYMBOLS: MarketSymbol[] = ["SOL", "BTC", "ETH"];
type Params = Promise<{ symbol: string; at: string }>;

export async function generateStaticParams() {
  return [];
}

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { symbol, at } = await params;
  const v = parseAtView(at, ANY_TIME);
  if (!v) return {};
  const { title, description } = historyMeta(symbol.toUpperCase(), v);
  return {
    title,
    description,
    openGraph: { title: `${title} · ${BRAND}`, description, type: "website", siteName: BRAND },
    twitter: { card: "summary_large_image", title: `${title} · ${BRAND}`, description },
  };
}

export default async function MapAtPage({ params }: { params: Params }) {
  const { symbol, at } = await params;
  const s = symbol.toUpperCase() as MarketSymbol;
  const v = parseAtView(at, ANY_TIME);
  if (!SYMBOLS.includes(s) || !v) notFound();
  return <MapView symbol={s} initial={v} waitlistEnabled={!!waitlistEnv(process.env)} />;
}
