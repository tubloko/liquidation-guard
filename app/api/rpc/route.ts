// POST /api/rpc — allow-listed, read-only Solana JSON-RPC proxy. The optional SOLANA_RPC_URL (server-side env,
// never NEXT_PUBLIC_) is tried first, then the public endpoint. No logging of URLs or bodies.
import { forward } from "@/lib/rpc/proxy";

export const runtime = "edge";

export async function POST(req: Request): Promise<Response> {
  const raw = await req.text();
  const r = await forward(raw, process.env.SOLANA_RPC_URL);
  return new Response(r.body, { status: r.status, headers: r.headers });
}

export function GET(): Response {
  return new Response(JSON.stringify({ error: "POST a JSON-RPC request" }), { status: 405, headers: { "content-type": "application/json" } });
}
