// /api/auth/* — Ask Krok sign-in (Better Auth, lib/auth/auth.ts): Google and an e-mail code, each only when its
// variables are set (lib/auth/config.ts); 404 while sign-in is off; POSTs only from our own pages. Never logs
// e-mails, codes or tokens.
import { getAuth } from "@/lib/ask/server";
import { handleAuth } from "@/lib/auth/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = (req: Request): Promise<Response> => handleAuth(req, getAuth());
export const POST = GET;
