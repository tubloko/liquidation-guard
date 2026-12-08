"use client";
// Headless in-tab alert check. Mounted by the cockpit itself (not by a card), so alerts keep running whatever the
// board shows: the all-wallets scope always, and every wallet's own scope in addition (lib/alerts/engine.ts).
// Raises a browser Notification (when allowed) and a banner in the alert UI of that scope.
import { useEffect, useRef } from "react";
import { AlertEngine, ALL_SCOPE, buildScopes } from "@/lib/alerts/engine";
import type { Watched } from "@/lib/alerts/crossing";
import { getAlertSetting, pushBanners, useAlertsVersion } from "@/lib/hooks/useAlerts";
import { fmtPct } from "@/lib/format";

export type AlertRow = Watched & { owner: string; walletName?: string };

export default function AlertRunner({ rows, wallets }: { rows: AlertRow[]; wallets: string[] }) {
  const engine = useRef<AlertEngine | null>(null);
  if (!engine.current) engine.current = new AlertEngine();
  const version = useAlertsVersion();
  useEffect(() => {
    const out = engine.current!.step(buildScopes(rows, wallets, (r) => r.owner, getAlertSetting));
    if (!out.length) return;
    const now = Date.now();
    const allowed = typeof Notification !== "undefined" && Notification.permission === "granted";
    for (const s of out) {
      // In the all-wallets scope the label says whose position it is.
      const events = s.events.map((e) => {
        const r = rows.find((x) => x.id === e.id);
        return s.key === ALL_SCOPE && r?.walletName ? { ...e, label: `${e.label} · ${r.walletName}` } : e;
      });
      pushBanners(s.key, events, now);
      if (allowed)
        for (const e of events) {
          try {
            new Notification(e.kind === "below" ? `Liquidation risk: ${e.label}` : `Back above ${s.pct}%: ${e.label}`, {
              body: e.distance === null ? "At or past its liquidation price." : `${e.metric === "buffer" ? "Health buffer" : e.metric === "sol" ? "SOL move to liquidation" : "Distance to liquidation"}: ${fmtPct(e.distance)} (alert below ${s.pct}%).`,
              tag: `lg:${s.key}:${e.id}:${e.kind}`,
            });
          } catch {}
        }
    }
    // `version`: a setting was switched on or its threshold changed -> evaluate now, not at the next refresh.
  }, [rows, wallets, version]);
  return null;
}
