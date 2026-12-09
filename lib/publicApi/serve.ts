// Request side of the public levels API: the per-network limit and the answers shared by both routes.
// The limit is per serverless instance (instances do not share it) and keyed by sha256(per-instance random salt + IP,
// IPv6 per /64), so not even this instance's memory holds an IP address. Answers the CDN serves from its cache never
// reach it. A 429 is never cached.
import { createHash, randomBytes } from "node:crypto";
import { clientIp, TokenBucket } from "@/lib/rpc/edgeGuard";
import { ipSubject } from "@/lib/waitlist/waitlist";
import { apiError, apiHeaders, RATE_BURST, RATE_PER_S } from "./levels";

const salt = randomBytes(16).toString("hex");
const bucket = new TokenBucket(RATE_BURST, RATE_PER_S);

/** A 429 answer when this network is over the limit, else null. */
export function limited(req: Request, nowMs = Date.now(), b: TokenBucket = bucket): Response | null {
  const key = createHash("sha256").update(`${salt}\n${ipSubject(clientIp(req.headers))}`).digest("hex");
  const wait = b.take(key, 1, nowMs);
  return wait ? apiError(429, "rate limit: about 30 requests a minute per network; answers are cached for minutes, so polling faster returns the same data", { "retry-after": String(wait) }) : null;
}

/** CORS preflight. */
export const preflight = () => new Response(null, { status: 204, headers: apiHeaders("public, max-age=86400") });
