"use client";
// Tiny shared localStorage-backed store: one value per key for the whole tab (every hook instance sees the same
// value at once) and synced across tabs through the "storage" event. Reads/writes never throw.
import { useSyncExternalStore } from "react";

export interface LocalStore<T> {
  get: () => T;
  set: (fn: (v: T) => T) => void;
  subscribe: (fn: () => void) => () => void;
  /** False until localStorage was read once on the client. */
  loaded: () => boolean;
}

export function createLocalStore<T>(key: string, parse: (raw: string | null) => T, empty: T): LocalStore<T> {
  let value = empty;
  let loaded = false;
  const listeners = new Set<() => void>();
  const emit = () => listeners.forEach((l) => l());
  const read = () => {
    try {
      value = parse(localStorage.getItem(key));
    } catch {
      value = empty;
    }
    loaded = true;
  };
  return {
    get: () => {
      if (!loaded && typeof window !== "undefined") read();
      return value;
    },
    set: (fn) => {
      if (!loaded) read();
      const next = fn(value);
      if (next === value) return;
      value = next;
      try {
        localStorage.setItem(key, JSON.stringify(next));
      } catch {}
      emit();
    },
    subscribe: (fn) => {
      listeners.add(fn);
      const onStorage = (e: StorageEvent) => {
        if (e.key === key) {
          read();
          emit();
        }
      };
      window.addEventListener("storage", onStorage);
      return () => {
        listeners.delete(fn);
        window.removeEventListener("storage", onStorage);
      };
    },
    loaded: () => loaded,
  };
}

/** Server and first client render see `empty` (no hydration mismatch); the stored value follows right after. */
export function useLocalStore<T>(s: LocalStore<T>, empty: T): T {
  return useSyncExternalStore(s.subscribe, s.get, () => empty);
}
