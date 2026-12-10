// Ask Krok in the browser: POST /api/ask and read its NDJSON stream into AskEvents. A refusal before the stream (403,
// 413, 429, 503 from the route's gates) arrives as JSON and becomes one error event.
import { ERRORS, type AskBody, type AskErrorCode, type AskEvent } from "./shared";

const CODES: AskErrorCode[] = ["invalid", "quota", "off", "busy", "refusal", "error"];

export async function askStream(body: AskBody, onEvent: (e: AskEvent) => void, signal?: AbortSignal, fetchImpl: typeof fetch = fetch): Promise<void> {
  let r: Response;
  try {
    r = await fetchImpl("/api/ask", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal });
  } catch (e) {
    if (signal?.aborted) return;
    onEvent({ t: "error", code: "error", message: "Could not reach Ask Krok. Check the connection and try again." });
    return;
  }
  if (!r.ok || !(r.headers.get("content-type") ?? "").includes("ndjson") || !r.body) {
    const j = (await r.json().catch(() => ({}))) as { code?: string; error?: string };
    const code = (CODES as string[]).includes(j.code ?? "") ? (j.code as AskErrorCode) : r.status === 404 ? "off" : "error";
    onEvent({ t: "error", code, message: ERRORS[code] });
    return;
  }
  const reader = r.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  let ended = false;
  const line = (s: string) => {
    if (!s.trim()) return;
    try {
      const e = JSON.parse(s) as AskEvent;
      if (e.t === "done" || e.t === "error") ended = true;
      onEvent(e);
    } catch {
      // a broken line is skipped; the end check below reports a cut stream
    }
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i: number;
      while ((i = buf.indexOf("\n")) >= 0) {
        line(buf.slice(0, i));
        buf = buf.slice(i + 1);
      }
    }
    line(buf + dec.decode());
  } catch {
    if (signal?.aborted) return;
  }
  if (!ended && !signal?.aborted) onEvent({ t: "error", code: "error", message: ERRORS.error });
}
