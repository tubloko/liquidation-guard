"use client";
// M6 in-tab alerts: browser Notification + an in-page banner when any position's distance drops below the chosen %.
// Threshold and on/off persist in localStorage per wallet. Works only while this tab is open (the UI says so).
import { useEffect, useRef, useState } from "react";
import { clampThreshold, detectCrossings, type AlertEvent, type Watched } from "@/lib/alerts/crossing";
import { fmtPct } from "@/lib/format";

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

export default function InTabAlerts({ address, items }: { address: string; items: Watched[] }) {
  const [cfg, setCfg] = useState<Saved>({ on: false, pct: 10 });
  const [loaded, setLoaded] = useState(false);
  const [perm, setPerm] = useState<NotificationPermission | "unsupported">("default");
  const [banners, setBanners] = useState<(AlertEvent & { at: number })[]>([]);
  const armed = useRef<Set<string>>(new Set());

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
    <section aria-label="Alerts" className="flex flex-col gap-2 rounded border border-[var(--border)] p-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">Alert me when any position is closer than</span>
        <label className="sr-only" htmlFor="alert-pct">Alert threshold in percent</label>
        <input
          id="alert-pct"
          type="number"
          min={0.5}
          max={50}
          step={0.5}
          className="num w-20 rounded border border-[var(--border)] bg-[var(--bg)] px-2 py-1"
          value={cfg.pct}
          onChange={(e) => setCfg((c) => ({ ...c, pct: clampThreshold(Number(e.target.value)) }))}
        />
        <span>% to liquidation</span>
        {cfg.on ? (
          <button className="rounded border border-[var(--border)] px-2 py-1 hover:bg-[var(--surface)]" onClick={() => setCfg((c) => ({ ...c, on: false }))}>
            Turn off
          </button>
        ) : (
          <button className="rounded bg-[var(--accent)] px-2 py-1 font-medium text-white" onClick={enable}>
            Turn on
          </button>
        )}
      </div>
      <p className="text-xs text-[var(--muted)]">
        {cfg.on ? "On. " : "Off. "}
        Checked on every refresh (20 s) while this tab is open; closing the tab stops it.{" "}
        {perm === "granted"
          ? "Browser notifications allowed."
          : perm === "denied"
            ? "Browser notifications are blocked for this site: alerts appear only as banners here."
            : perm === "unsupported"
              ? "This browser has no notifications: alerts appear only as banners here."
              : "You will be asked to allow browser notifications."}
      </p>
      {banners.length > 0 && (
        <ul aria-live="assertive" className="flex flex-col gap-1">
          {banners.map((b) => (
            <li key={`${b.id}:${b.at}`} data-state={b.kind === "below" ? "risk" : "safe"} className="flex items-start justify-between gap-2 rounded border border-[var(--border)] p-2">
              <span>
                <span className="state-text font-semibold">{b.kind === "below" ? "Liquidation risk" : "Recovered"}</span> · {b.label} ·{" "}
                {b.distance === null ? "at/past liquidation" : `${fmtPct(b.distance)} to liquidation`}{" "}
                <span className="text-xs text-[var(--muted)]">{new Date(b.at).toLocaleTimeString()}</span>
              </span>
              <button aria-label="Dismiss" className="px-1" onClick={() => setBanners((x) => x.filter((y) => y !== b))}>
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
