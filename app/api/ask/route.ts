// POST /api/ask — Ask Krok (docs/ask.md). Off (404, and no model call at all) unless ASK_ENABLED is on, an Anthropic
// key is set and the shared Redis store is configured (lib/ask/config.ts). Gates before anything reaches the store or
// the model (plan §3 step 1): same-site Origin/Referer, a per-network and a per-instance token bucket, the identities
// that already used today's questions and a short hold after the store said "off" / "busy" (all in memory: a flood
// costs no store command), a 4 KB body cap. Then lib/ask/engine.ts streams NDJSON events (lib/ask/shared.ts AskEvent).
// Never logs questions, IPs, wallets or keys.
import { allowedOrigins, clientIp, isAllowedOrigin, readCapped, requestOrigin } from "@/lib/rpc/edgeGuard";
import { askEnv } from "@/lib/ask/config";
import { BODY_MAX, parseAskBody } from "@/lib/ask/body";
import { anthropicClient, anthropicStream, runAsk } from "@/lib/ask/engine";
import { anonIdentity, networkOf, userIdentity } from "@/lib/ask/identity";
import { AskMemory } from "@/lib/ask/quota";
import { askRpc } from "@/lib/ask/rpc";
import { ERRORS, type AskErrorCode, type AskEvent } from "@/lib/ask/shared";
import { askStoreFor, getAuth } from "@/lib/ask/server";
import { verifiedEmail } from "@/lib/auth/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const NO_STORE = { "cache-control": "no-store", "x-robots-tag": "noindex" };
const memory = new AskMemory();
let client: ReturnType<typeof anthropicClient> | null = null;

const refuse = (status: number, code: AskErrorCode, extra: Record<string, string> = {}) =>
  Response.json({ ok: false, code, error: ERRORS[code] }, { status, headers: { ...NO_STORE, ...extra } });

export async function POST(req: Request): Promise<Response> {
  const env = askEnv(process.env);
  if (!env) return Response.json({ ok: false, error: "not found" }, { status: 404, headers: NO_STORE });
  const origin = requestOrigin(req.headers);
  if (!origin || !isAllowedOrigin(origin, allowedOrigins(process.env))) return Response.json({ ok: false, error: "origin not allowed" }, { status: 403, headers: NO_STORE });
  const now = Date.now();
  const ip = clientIp(req.headers);
  // Signed in (a verified e-mail in the encrypted session cookie, no store command): 5 a day per account; else 1 per network.
  const auth = getAuth();
  const email = auth ? await verifiedEmail(auth, req.headers) : null;
  const id = email ? userIdentity(email, env.salt, now) : anonIdentity(ip, env.salt, now);
  const gate = memory.check(networkOf(ip), id, now);
  if (gate === "flood") return refuse(429, "busy", { "retry-after": "60" });
  if (gate) return refuse(gate === "quota" ? 429 : 503, gate);
  const raw = await readCapped(req, BODY_MAX);
  if (raw === null) return Response.json({ ok: false, error: "request too large" }, { status: 413, headers: NO_STORE });
  const input = parseAskBody(raw);
  if (!input) return refuse(400, "invalid");

  client ??= anthropicClient();
  const deps = {
    store: askStoreFor(env),
    stream: anthropicStream(client),
    rpc: askRpc(),
    config: env.config,
    memory,
  };
  const enc = new TextEncoder();
  const abort = new AbortController();
  req.signal?.addEventListener("abort", () => abort.abort());
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const emit = (e: AskEvent) => {
        try {
          controller.enqueue(enc.encode(JSON.stringify(e) + "\n"));
        } catch {
          // the reader went away
        }
      };
      runAsk(input, id, deps, emit, abort.signal)
        .catch(() => emit({ t: "error", code: "error", message: ERRORS.error }))
        .finally(() => {
          try {
            controller.close();
          } catch {}
        });
    },
    cancel() {
      abort.abort();
    },
  });
  return new Response(body, { headers: { ...NO_STORE, "content-type": "application/x-ndjson; charset=utf-8", "x-accel-buffering": "no" } });
}
