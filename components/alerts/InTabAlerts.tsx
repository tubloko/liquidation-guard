"use client";
// M6 in-tab alerts, the UI: on / off and the watch line of one scope ("all" or a wallet address; localStorage
// "lg:alerts:<scope>"; empty = Auto, each protocol's default line, lib/alerts/tiers.ts) and the banners raised for it,
// as ONE row (scope · below [Auto] % · switch). The check itself is headless and runs for every scope at once
// (components/alerts/AlertRunner.tsx, lib/alerts/engine.ts), so this panel can be closed, re-scoped or absent
// without stopping or re-firing an alert. Works only while the tab is open AND visible (browsers pause hidden tabs;
// the UI says so); a return to the tab re-checks at once (visibilitychange in useMultiWallet).
import { useEffect, useId, useState } from "react";
import { clampThreshold } from "@/lib/alerts/crossing";
import { dismissBanner, useAlertSetting, useBanners } from "@/lib/hooks/useAlerts";
import { fmtPct } from "@/lib/format";
import { tierHeading } from "@/lib/alerts/tiers";
import type { RiskLevel } from "@/components/ui/risk";
import { Alert, CheckCircle, Close } from "@/components/ui/icons";
import { WarnLine } from "@/components/ui/InfoPopover";
import { Button } from "@/components/ui/Button";
import { Field, LevelBox } from "@/components/ui/primitives";
import { Surface } from "@/components/ui/Surface";

/** Banner colour: the tier's own risk level (Imminent shares Danger's). */
const bannerLevel = (b: { kind: string; tier: string }): RiskLevel =>
  b.kind !== "below" ? "safe" : b.tier === "watch" ? "watch" : b.tier === "liquidated" ? "liquidated" : "danger";

/** The one line every tab-alert control needs (safety: must be read). */
export const TAB_ALERT_LIMIT = "Tab alerts work only while this tab is open and in front.";

/**
 * `address` is the scope: a wallet, or "all" for every watched wallet; `title` names it in the row ("All wallets",
 * a wallet's name). One row: scope · below [10] % · switch. `caveat` = print the tab-alert limit under the row
 * (once per card: a card with two rows passes false to the second).
 */
export default function InTabAlerts({ address, bare = false, title = "Tab alerts", caveat = true }: { address: string; /** Inside a board card: no card chrome of its own. */ bare?: boolean; title?: string; caveat?: boolean }) {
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
    <Surface as="section" variant="panel" plain={bare} aria-label={`Tab alerts: ${title}`} className={bare ? "flex flex-col gap-2 text-[13px]" : "flex flex-col gap-2 p-4 text-[13px]"} data-testid="tab-alerts">
      <div className="alert-row">
        <span className="min-w-0 truncate font-medium">{title}</span>
        <label className="ml-auto text-muted" htmlFor={inputId}>
          below<span className="sr-only"> this distance to liquidation, in percent; empty for each protocol&apos;s default</span>
        </label>
        <span className="relative">
          <Field
            id={inputId}
            type="number"
            inputMode="decimal"
            min={0.5}
            max={50}
            step={0.5}
            className={`num !min-h-9 w-[5.2rem] text-[13px] ${cfg.pct === null ? "" : "pr-7"}`}
            placeholder="Auto"
            value={cfg.pct ?? ""}
            onChange={(e) => setCfg({ pct: e.target.value === "" ? null : clampThreshold(Number(e.target.value)) })}
          />
          {cfg.pct !== null && <span className="num pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-muted">%</span>}
        </span>
        <button type="button" role="switch" aria-checked={cfg.on} aria-label={`Tab alerts for ${title}`} className="switch-btn" onClick={() => (cfg.on ? setCfg({ on: false }) : void enable())} data-testid="tab-alert-switch">
          <span className="switch" aria-hidden />
        </button>
      </div>
      {caveat && <WarnLine data-testid="tab-alert-limit">{TAB_ALERT_LIMIT}</WarnLine>}
      {cfg.on && perm === "denied" && <WarnLine>Notifications blocked: alerts show only as banners here.</WarnLine>}
      {cfg.on && perm === "unsupported" && <WarnLine>No browser notifications here: alerts show only as banners.</WarnLine>}
      {banners.length > 0 && (
        <ul aria-live="assertive" className="flex flex-col gap-1.5">
          {banners.map((b) => (
            <LevelBox
              as="li"
              key={`${b.id}:${b.at}`}
              data-state={b.kind === "below" ? "risk" : "safe"}
              data-tier={b.kind === "below" ? b.tier : "safe"}
              level={bannerLevel(b)}
              className="rise flex items-start justify-between gap-2 rounded-lg p-2.5"
            >
              <span className="flex items-start gap-2">
                <span className="lvl-text mt-0.5">{b.kind === "below" ? <Alert size={15} /> : <CheckCircle size={15} />}</span>
                <span>
                  <span className="lvl-text font-semibold">{tierHeading(b)}</span> · {b.label} ·{" "}
                  <span className="num">{b.distance === null ? "at/past liquidation" : b.metric === "buffer" ? `health buffer ${fmtPct(b.distance)}` : `${fmtPct(b.distance)} ${b.metric === "sol" ? "SOL move " : ""}to liquidation`}</span>{" "}
                  <span className="num text-[13px] text-faint">{new Date(b.at).toLocaleTimeString()}</span>
                </span>
              </span>
              <Button aria-label="Dismiss" variant="ghost" size="xs" icon className="shrink-0" onClick={() => dismissBanner(address, b)}>
                <Close size={13} />
              </Button>
            </LevelBox>
          ))}
        </ul>
      )}
    </Surface>
  );
}
