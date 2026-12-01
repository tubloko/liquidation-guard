"use client";
import type { PollState } from "@/lib/hooks/usePolling";
import { fmtAge } from "@/lib/format";

/** One chip per venue: loading / ok / stale (last good data kept) / error. Exposes data-state for the design contract. */
export default function VenueStatus({ name, state, count, extra }: { name: string; state: PollState<unknown>; count?: number; extra?: string }) {
  let status: "loading" | "ok" | "stale" | "error";
  if (state.loading && state.data === undefined) status = "loading";
  else if (state.error && state.data !== undefined) status = "stale";
  else if (state.error) status = "error";
  else status = "ok";
  const age = state.updatedAt ? fmtAge(Date.now() - state.updatedAt) : null;
  const level = status === "ok" ? "safe" : status === "loading" ? "unknown" : status === "stale" ? "watch" : "danger";
  return (
    <p
      className="tile flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 px-3 py-2 text-[13px]"
      data-state={status === "ok" ? "safe" : status === "loading" ? "unknown" : "risk"}
      data-level={level}
    >
      <span className="live-dot" data-live={status === "ok"} aria-hidden />
      <span className="font-medium">{name}</span>
      <span className={status === "error" || status === "stale" ? "lvl-text" : "text-muted"}>
        {status === "loading" && "loading…"}
        {status === "ok" && `${count ?? 0} open position${count === 1 ? "" : "s"}`}
        {status === "stale" && `showing data from ${age} ago · refresh failed: ${state.error}`}
        {status === "error" && `unavailable: ${state.error}`}
      </span>
      {extra && <span className="text-xs text-faint">{extra}</span>}
    </p>
  );
}
