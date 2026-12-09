// Link card of a shared stored-hour map (/map/<M>/at/<YYYY-MM-DDTHH>): that hour's map, titled with its time.
// Logic and caching: lib/og/historyRoutes.tsx.
import { atCardResponse } from "@/lib/og/historyRoutes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const alt = "Liquidation map at a past time: on-chain positions by liquidation price, against that hour's mark";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default async function Image({ params }: { params: Promise<{ symbol: string; at: string }> }) {
  const { symbol, at } = await params;
  return atCardResponse(symbol, at);
}
