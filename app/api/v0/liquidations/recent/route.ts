// GET /api/v0/liquidations/recent — the latest liquidations across venues, who-agnostic (lib/publicApi/liquidations.ts).
// Query: ?limit=1..200 (50), ?venue=jupiter|kamino|marginfi|jlend|gmtrade, ?market=SOL. Free, documented on
// /developers. CORS *, CDN-cached for 5 min (the feed is collected every ~10 min).
import { loadLiqFeed } from "@/lib/og/snapshot";
import { apiError, apiHeaders } from "@/lib/publicApi/levels";
import { LIQ_CACHE, parseRecentQuery, recentLiquidations } from "@/lib/publicApi/liquidations";
import { limited, preflight } from "@/lib/publicApi/serve";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<Response> {
  const q = parseRecentQuery(new URL(req.url));
  if (typeof q === "string") return apiError(400, q);
  const block = limited(req);
  if (block) return block;
  const feed = await loadLiqFeed().catch(() => null);
  if (!feed) return apiError(503, "liquidations feed unavailable; try again in a few minutes");
  return Response.json(recentLiquidations(feed, q, Date.now()), { headers: apiHeaders(LIQ_CACHE) });
}

export const OPTIONS = preflight;
