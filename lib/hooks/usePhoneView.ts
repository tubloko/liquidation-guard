"use client";
// Phone view switch (lib/layout/phone.ts): is this a phone, and did this device choose the full board instead.
// Both are false / "phone" on the server and during hydration; the real values follow right after.
import { useCallback, useSyncExternalStore } from "react";
import { createLocalStore, useLocalStore } from "./localStore";
import { parseView, PHONE_VIEW_QUERY, VIEW_KEY, type ViewChoice } from "@/lib/layout/phone";

/** The per-device choice (exported for tests). */
export const viewStore = createLocalStore<ViewChoice>(VIEW_KEY, parseView, "phone");
const subscribe = (fn: () => void) => {
  const mq = window.matchMedia?.(PHONE_VIEW_QUERY);
  mq?.addEventListener?.("change", fn);
  return () => mq?.removeEventListener?.("change", fn);
};

export function usePhoneView(): { phone: boolean; choice: ViewChoice; setChoice: (c: ViewChoice) => void } {
  const phone = useSyncExternalStore(subscribe, () => !!window.matchMedia?.(PHONE_VIEW_QUERY).matches, () => false);
  const choice = useLocalStore(viewStore, "phone");
  const setChoice = useCallback((c: ViewChoice) => viewStore.set(() => c), []);
  return { phone, choice, setChoice };
}
