// GET /api/v0/levels/lending/sol — lending debt by the SOL price that liquidates it (Kamino main market, marginfi,
// Jupiter Lend), aggregated (lib/publicApi/levels.ts). Free, documented on /developers. CORS *, CDN-cached for 30 min
// (the lending levels are collected every ~3 h).
import { newest } from "@/lib/og/snapshot";
import { parseLendingMap, type LendingMap } from "@/lib/data/lendingSchema";
import { apiError, apiHeaders, LENDING_CACHE, LENDING_MARKETS, lendingLevels } from "@/lib/publicApi/levels";
import { limited, preflight } from "@/lib/publicApi/serve";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: Promise<{ market: string }> }): Promise<Response> {
  const { market } = await params;
  const m = market.toLowerCase();
  if (!(LENDING_MARKETS as readonly string[]).includes(m)) return apiError(404, `unknown market; use one of: ${LENDING_MARKETS.join(", ")}`);
  const block = limited(req);
  if (block) return block;
  const map = await newest<LendingMap>(`lending-${m.toUpperCase()}.json`, parseLendingMap, fetch).catch(() => null);
  if (!map) return apiError(503, "snapshot unavailable; try again later");
  return Response.json(lendingLevels(map, Date.now()), { headers: apiHeaders(LENDING_CACHE) });
}

export const OPTIONS = preflight;
