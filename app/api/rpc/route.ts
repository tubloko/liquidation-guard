// POST /api/rpc — allow-listed Solana JSON-RPC proxy for this site's pages only. Gate (lib/rpc/edgeGuard.ts): Origin /
// Referer must be this site (production, its Vercel previews, localhost), a per-IP token bucket (per Edge instance),
// and a 64 KB body cap read without buffering more. Then the method/params allow-list (packages/core/src/rpc/proxy.ts). The
// optional SOLANA_RPC_URL (server-side env, never NEXT_PUBLIC_) is tried first, then the public endpoint. No logging
// of URLs or bodies; no response header or error reveals the upstream.
import { forward } from "@kroklabs/core/rpc/proxy";
import { gate, TokenBucket } from "@/lib/rpc/edgeGuard";

export const runtime = "edge";

const limiter = new TokenBucket();

export async function POST(req: Request): Promise<Response> {
  const g = await gate(req, process.env, limiter);
  if (!g.ok)
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32000, message: g.message } }), {
      status: g.status,
      headers: { "content-type": "application/json", "cache-control": "no-store", ...g.headers },
    });
  const r = await forward(g.raw, process.env.SOLANA_RPC_URL);
  return new Response(r.body, { status: r.status, headers: r.headers });
}

export function GET(): Response {
  return new Response(JSON.stringify({ error: "POST a JSON-RPC request" }), { status: 405, headers: { "content-type": "application/json" } });
}
