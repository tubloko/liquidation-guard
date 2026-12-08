"use client";
// M6 in-tab alerts, the UI: on / off and the threshold of one scope ("all" or a wallet address; localStorage
// "lg:alerts:<scope>") and the banners raised for it. The check itself is headless and runs for every scope at once
// (components/alerts/AlertRunner.tsx, lib/alerts/engine.ts), so this panel can be closed, re-scoped or absent
// without stopping or re-firing an alert. Works only while the tab is open AND visible (browsers pause hidden tabs;
// the UI says so); a return to the tab re-checks at once (visibilitychange in useMultiWallet).
import { useEffect, useId, useState } from "react";
import { clampThreshold } from "@/lib/alerts/crossing";
import { dismissBanner, useAlertSetting, useBanners } from "@/lib/hooks/useAlerts";
import { fmtPct } from "@/lib/format";
import { Alert, Bell, CheckCircle, Close } from "@/components/ui/icons";

/**
 * `address` is the scope: a wallet, or "all" for every watched wallet; `scope` is the wording of what is watched
 * ("any position" by default, "any position in any watched wallet" in the combined cockpit).
 */
export default function InTabAlerts({ address, scope = "any position", bare = false, title = "Alert in this tab" }: { address: string; scope?: string; /** Inside a board card: no card chrome of its own. */ bare?: boolean; title?: string }) {
  const [cfg, setCfg] = useAlertSetting(address);
  const banners = useBanners(address);
  const [perm, setPerm] = useState<NotificationPermission | "unsupported">("default");
  const inputId = useId();
  useEffect(() => setPerm(typeof Notification === "undefined" ? "unsupported" : Notification.permission), []);

  const enable = async () => {
    let p = perm;
    if (p === "default" && typeof Notification !== "undefined") {
      try {
        p = await Notification.requestPermission();
      } catch {
        p = "denied";
      }
      setPerm(p);
    }
    setCfg({ on: true });
  };

  return (
    <section aria-label="Alerts" className={bare ? "flex flex-col gap-3 text-sm" : "card flex flex-col gap-3 p-4 text-sm"}>
      <div className="flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-[15px] font-semibold tracking-tight">
          <Bell size={16} className="text-accent" /> {title}
        </h2>
        <span className="badge" data-level={cfg.on ? "safe" : "unknown"}>
          <span className="live-dot" data-live={cfg.on} /> {cfg.on ? "On" : "Off"}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span>Warn me when {scope} is closer than</span>
        <label className="sr-only" htmlFor={inputId}>Alert threshold in percent</label>
        <span className="relative">
          <input
            id={inputId}
            type="number"
            inputMode="decimal"
            min={0.5}
            max={50}
            step={0.5}
            className="field num !min-h-9 w-[5.2rem] pr-7 text-sm"
            value={cfg.pct}
            onChange={(e) => setCfg({ pct: clampThreshold(Number(e.target.value)) })}
          />
          <span className="num pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-muted">%</span>
        </span>
        <span>to liquidation</span>
        {cfg.on ? (
          <button className="btn ml-auto" onClick={() => setCfg({ on: false })}>
            Turn off
          </button>
        ) : (
          <button className="btn btn-primary ml-auto" onClick={enable}>
            Turn on
          </button>
        )}
      </div>
      <p className="text-xs leading-relaxed text-faint">
        <b className="font-medium text-muted">Only while this tab is open and visible:</b> positions are re-read every 20 s while the tab is in
        front; browsers pause hidden tabs, so nothing is checked while you are on another tab or the window is minimised, and closing the tab
        stops it. Coming back to the tab re-checks at once.{" "}
        {perm === "granted"
          ? "Browser notifications allowed."
          : perm === "denied"
            ? "Browser notifications are blocked for this site: alerts appear only as banners here."
            : perm === "unsupported"
              ? "This browser has no notifications: alerts appear only as banners here."
              : "You will be asked to allow browser notifications."}
      </p>
      {banners.length > 0 && (
        <ul aria-live="assertive" className="flex flex-col gap-1.5">
          {banners.map((b) => (
            <li
              key={`${b.id}:${b.at}`}
              data-state={b.kind === "below" ? "risk" : "safe"}
              data-level={b.kind === "below" ? "danger" : "safe"}
              className="rise flex items-start justify-between gap-2 rounded-lg border p-2.5"
              style={{ borderColor: "color-mix(in srgb, var(--lvl) 40%, transparent)", background: "color-mix(in srgb, var(--lvl) 8%, transparent)" }}
            >
              <span className="flex items-start gap-2">
                <span className="lvl-text mt-0.5">{b.kind === "below" ? <Alert size={15} /> : <CheckCircle size={15} />}</span>
                <span>
                  <span className="lvl-text font-semibold">{b.kind === "below" ? "Liquidation risk" : "Recovered"}</span> · {b.label} ·{" "}
                  <span className="num">{b.distance === null ? "at/past liquidation" : b.metric === "buffer" ? `health buffer ${fmtPct(b.distance)}` : `${fmtPct(b.distance)} ${b.metric === "sol" ? "SOL move " : ""}to liquidation`}</span>{" "}
                  <span className="num text-xs text-faint">{new Date(b.at).toLocaleTimeString()}</span>
                </span>
              </span>
              <button aria-label="Dismiss" className="btn btn-ghost btn-icon !min-h-7 !w-7 shrink-0" onClick={() => dismissBanner(address, b)}>
                <Close size={13} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
