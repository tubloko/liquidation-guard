// Link card of a shared cascade replay (/map/<M>/replay/<from>/<to>): the move, what the start map had in the way,
// the open-interest change, the passed bars greyed. Logic and caching: lib/og/historyRoutes.tsx.
import { replayCardResponse } from "@/lib/og/historyRoutes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const alt = "Liquidation cascade replay: what a price move liquidated, from the on-chain map at its start";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default async function Image({ params }: { params: Promise<{ symbol: string; from: string; to: string }> }) {
  const { symbol, from, to } = await params;
  return replayCardResponse(symbol, from, to);
}
