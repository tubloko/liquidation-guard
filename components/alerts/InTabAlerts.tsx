"use client";
// M6 in-tab alerts: browser Notification + an in-page banner when any position's distance drops below the chosen %.
// Threshold and on/off persist in localStorage per wallet. Works only while this tab is open AND visible (browsers pause hidden tabs; the UI says so); a return to the tab re-checks at once (visibilitychange in usePolling / useMultiWallet).
import { useEffect, useId, useRef, useState } from "react";
import { clampThreshold, detectCrossings, type AlertEvent, type Watched } from "@/lib/alerts/crossing";
import { fmtPct } from "@/lib/format";
import { Alert, Bell, CheckCircle, Close } from "@/components/ui/icons";

interface Saved { on: boolean; pct: number }
const key = (a: string) => `lg:alerts:${a}`;
function load(a: string): Saved {
  try {
    const v = JSON.parse(localStorage.getItem(key(a)) ?? "null");
    if (v && typeof v.on === "boolean" && typeof v.pct === "number") return { on: v.on, pct: clampThreshold(v.pct) };
  } catch {}
  return { on: false, pct: 10 };
}
function save(a: string, s: Saved) {
  try {
    localStorage.setItem(key(a), JSON.stringify(s));
  } catch {}
}

/**
 * `address` is the storage key of the setting (a wallet, or e.g. "all" for every watched wallet); `scope` is the
 * wording of what is watched ("any position" by default, "any position in any watched wallet" in the combined cockpit).
 */
export default function InTabAlerts({ address, items, scope = "any position", bare = false }: { address: string; items: Watched[]; scope?: string; /** Inside a board card: no card chrome of its own. */ bare?: boolean }) {
  const [cfg, setCfg] = useState<Saved>({ on: false, pct: 10 });
  const [loaded, setLoaded] = useState(false);
  const [perm, setPerm] = useState<NotificationPermission | "unsupported">("default");
  const [banners, setBanners] = useState<(AlertEvent & { at: number })[]>([]);
  const armed = useRef<Set<string>>(new Set());
  const inputId = useId();

  useEffect(() => {
    setCfg(load(address));
    setLoaded(true);
    setPerm(typeof Notification === "undefined" ? "unsupported" : Notification.permission);
    armed.current = new Set();
  }, [address]);
  useEffect(() => {
    if (loaded) save(address, cfg);
  }, [address, cfg, loaded]);
  // Changing the threshold re-evaluates from scratch (an already-low position alerts once for the new line).
  useEffect(() => {
    armed.current = new Set();
  }, [cfg.pct, cfg.on]);

  useEffect(() => {
    if (!cfg.on || items.length === 0) return;
    const { events, next } = detectCrossings(items, cfg.pct / 100, armed.current);
    armed.current = next;
    if (!events.length) return;
    setBanners((b) => [...events.map((e) => ({ ...e, at: Date.now() })), ...b].slice(0, 6));
    if (perm === "granted") {
      for (const e of events) {
        try {
          new Notification(e.kind === "below" ? `Liquidation risk: ${e.label}` : `Back above ${cfg.pct}%: ${e.label}`, {
            body: e.distance === null ? "At or past its liquidation price." : `Distance to liquidation: ${fmtPct(e.distance)} (alert below ${cfg.pct}%).`,
            tag: `lg:${e.id}:${e.kind}`,
          });
        } catch {}
      }
    }
  }, [items, cfg, perm]);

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
    setCfg((c) => ({ ...c, on: true }));
  };

  return (
    <section aria-label="Alerts" className={bare ? "flex flex-col gap-3 text-sm" : "card flex flex-col gap-3 p-4 text-sm"}>
      <div className="flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-[15px] font-semibold tracking-tight">
          <Bell size={16} className="text-accent" /> Alert in this tab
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
            onChange={(e) => setCfg((c) => ({ ...c, pct: clampThreshold(Number(e.target.value)) }))}
          />
          <span className="num pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-muted">%</span>
        </span>
        <span>to liquidation</span>
        {cfg.on ? (
          <button className="btn ml-auto" onClick={() => setCfg((c) => ({ ...c, on: false }))}>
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
                  <span className="num">{b.distance === null ? "at/past liquidation" : `${fmtPct(b.distance)} to liquidation`}</span>{" "}
                  <span className="num text-xs text-faint">{new Date(b.at).toLocaleTimeString()}</span>
                </span>
              </span>
              <button aria-label="Dismiss" className="btn btn-ghost btn-icon !min-h-7 !w-7 shrink-0" onClick={() => setBanners((x) => x.filter((y) => y !== b))}>
                <Close size={13} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
