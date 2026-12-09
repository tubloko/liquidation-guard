// GET /api/v0/levels/perps/<sol|btc|eth> — Jupiter Perps liquidation levels, aggregated (lib/publicApi/levels.ts).
// Free, documented on /developers. CORS *, CDN-cached for 5 min (the map is collected every ~10 min).
import { loadMarketMap } from "@/lib/og/snapshot";
import { apiError, apiHeaders, PERPS_CACHE, PERPS_MARKETS, perpsLevels } from "@/lib/publicApi/levels";
import { limited, preflight } from "@/lib/publicApi/serve";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: Promise<{ market: string }> }): Promise<Response> {
  const { market } = await params;
  const m = market.toLowerCase();
  if (!(PERPS_MARKETS as readonly string[]).includes(m)) return apiError(404, `unknown market; use one of: ${PERPS_MARKETS.join(", ")}`);
  const block = limited(req);
  if (block) return block;
  const map = await loadMarketMap(m.toUpperCase()).catch(() => null);
  if (!map) return apiError(503, "snapshot unavailable; try again in a few minutes");
  return Response.json(perpsLevels(map, Date.now()), { headers: apiHeaders(PERPS_CACHE) });
}

export const OPTIONS = preflight;
