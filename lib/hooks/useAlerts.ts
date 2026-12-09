"use client";
// Shared state of the in-tab alerts: the setting of each scope ("all" or a wallet address; localStorage
// "lg:alerts:<scope>", unchanged key) and the banners raised for it. The headless runner
// (components/alerts/AlertRunner.tsx) writes banners; the UI (InTabAlerts) reads and edits. One value per tab.
import { useCallback, useSyncExternalStore } from "react";
import { clampThreshold, type AlertEvent } from "@/lib/alerts/crossing";
import { DEFAULT_ALERT_SETTING, type AlertSetting } from "@/lib/alerts/engine";

export type Banner = AlertEvent & { at: number };
const storageKey = (scope: string) => `lg:alerts:${scope}`;
const settings = new Map<string, AlertSetting>();
const banners = new Map<string, Banner[]>();
const NO_BANNERS: Banner[] = [];
const listeners = new Set<() => void>();
let version = 0;
const emit = () => {
  version++;
  listeners.forEach((l) => l());
};
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  const onStorage = (e: StorageEvent) => {
    if (e.key?.startsWith("lg:alerts:")) {
      settings.delete(e.key.slice("lg:alerts:".length));
      emit();
    }
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(fn);
    window.removeEventListener("storage", onStorage);
  };
};

export function getAlertSetting(scope: string): AlertSetting {
  const cached = settings.get(scope);
  if (cached) return cached;
  let v = DEFAULT_ALERT_SETTING;
  try {
    const j = JSON.parse(localStorage.getItem(storageKey(scope)) ?? "null");
    // pct null = each protocol's default line (alerts v2); a stored number is the user's own line and stays.
    if (j && typeof j.on === "boolean" && (typeof j.pct === "number" || j.pct === null)) v = { on: j.on, pct: j.pct === null ? null : clampThreshold(j.pct) };
  } catch {}
  settings.set(scope, v);
  return v;
}

export function setAlertSetting(scope: string, patch: Partial<AlertSetting>) {
  const next = { ...getAlertSetting(scope), ...patch };
  settings.set(scope, next);
  try {
    localStorage.setItem(storageKey(scope), JSON.stringify(next));
  } catch {}
  emit();
}

export function pushBanners(scope: string, events: AlertEvent[], at: number) {
  banners.set(scope, [...events.map((e) => ({ ...e, at })), ...(banners.get(scope) ?? [])].slice(0, 6));
  emit();
}
export function dismissBanner(scope: string, b: Banner) {
  banners.set(scope, (banners.get(scope) ?? []).filter((x) => x !== b));
  emit();
}

/** Changes whenever any setting or banner changes (the runner re-evaluates on it). */
export function useAlertsVersion(): number {
  return useSyncExternalStore(subscribe, () => version, () => 0);
}

export function useAlertSetting(scope: string): [AlertSetting, (patch: Partial<AlertSetting>) => void] {
  const v = useSyncExternalStore(subscribe, () => getAlertSetting(scope), () => DEFAULT_ALERT_SETTING);
  return [v, useCallback((patch: Partial<AlertSetting>) => setAlertSetting(scope, patch), [scope])];
}

export function useBanners(scope: string): Banner[] {
  return useSyncExternalStore(subscribe, () => banners.get(scope) ?? NO_BANNERS, () => NO_BANNERS);
}
