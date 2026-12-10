// GET /api/pulse — the market pulse shown in the header chip (lib/pulse/model.ts): level, reason line and the numbers
// behind it. Computed from the collector's data files; CDN-cached for 90 s and kept 60 s per instance, so viewers cost
// no extra reads. Aggregates only (no wallet or position). Not part of the documented public API.
import { loadPulse } from "@/lib/pulse/load";
import type { Pulse } from "@/lib/pulse/model";
import { limited } from "@/lib/publicApi/serve";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PULSE_CACHE = "public, max-age=60, s-maxage=90, stale-while-revalidate=300";
const MEMO_MS = 60_000;
let memo: { at: number; p: Promise<Pulse> } | null = null;

export async function GET(req: Request): Promise<Response> {
  const block = limited(req);
  if (block) return block;
  const now = Date.now();
  if (!memo || now - memo.at > MEMO_MS) {
    const p = loadPulse(now);
    memo = { at: now, p };
    p.catch(() => (memo = null));
  }
  try {
    return Response.json(await memo.p, { headers: { "cache-control": PULSE_CACHE } });
  } catch {
    return Response.json({ error: "pulse unavailable" }, { status: 503, headers: { "cache-control": "no-store" } });
  }
}
