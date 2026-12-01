"use client";
import type { PollState } from "@/lib/hooks/usePolling";
import { fmtAge } from "@/lib/format";

/** One line per venue: loading / ok / stale (last good data kept) / error. Exposes data-state for the design pass. */
export default function VenueStatus({ name, state, count, extra }: { name: string; state: PollState<unknown>; count?: number; extra?: string }) {
  let status: "loading" | "ok" | "stale" | "error";
  if (state.loading && state.data === undefined) status = "loading";
  else if (state.error && state.data !== undefined) status = "stale";
  else if (state.error) status = "error";
  else status = "ok";
  const age = state.updatedAt ? fmtAge(Date.now() - state.updatedAt) : null;
  return (
    <p className="flex flex-wrap items-baseline gap-x-2" data-state={status === "ok" ? "safe" : status === "loading" ? "unknown" : "risk"}>
      <span className="state-dot inline-block h-2 w-2 rounded-full" aria-hidden />
      <span className="font-medium">{name}</span>
      <span className="text-[var(--muted)]">
        {status === "loading" && "loading…"}
        {status === "ok" && `${count ?? 0} open position${count === 1 ? "" : "s"}`}
        {status === "stale" && `showing data from ${age} ago — refresh failed: ${state.error}`}
        {status === "error" && `unavailable: ${state.error}`}
      </span>
      {extra && <span className="text-xs text-[var(--muted)]">{extra}</span>}
    </p>
  );
}
