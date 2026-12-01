"use client";
// Poll an async source while the tab is visible; keep the last good data on error (shown as stale).
import { useEffect, useRef, useState } from "react";

export interface PollState<T> {
  data?: T;
  error?: string;
  loading: boolean;
  updatedAt?: number;
}

export function usePolling<T>(
  key: string | null,
  fn: (signal: AbortSignal) => Promise<T>,
  intervalMs: number,
): PollState<T> & { refresh: () => void } {
  const [state, setState] = useState<PollState<T>>({ loading: !!key });
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const runRef = useRef<() => void>(() => {});

  useEffect(() => {
    if (!key) return;
    let stopped = false;
    let inflight = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let ctrl: AbortController | null = null;
    setState({ loading: true });

    const schedule = () => {
      clearTimeout(timer);
      if (!stopped) timer = setTimeout(run, intervalMs);
    };
    const run = async () => {
      if (stopped || inflight) return;
      if (document.visibilityState === "hidden") return schedule();
      inflight = true;
      ctrl = new AbortController();
      try {
        const data = await fnRef.current(ctrl.signal);
        if (!stopped) setState({ data, loading: false, updatedAt: Date.now() });
      } catch (e) {
        if (!stopped && !ctrl.signal.aborted)
          setState((s) => ({ ...s, loading: false, error: e instanceof Error ? e.message : String(e) }));
      } finally {
        inflight = false;
      }
      schedule();
    };
    runRef.current = () => {
      clearTimeout(timer);
      void run();
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") runRef.current();
    };
    void run();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stopped = true;
      clearTimeout(timer);
      ctrl?.abort();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [key, intervalMs]);

  return { ...state, refresh: () => runRef.current() };
}
