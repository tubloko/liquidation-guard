"use client";
// Theme controls. The choice is stored in localStorage ("lg:theme") and applied before paint by the inline script in
// app/layout.tsx (lib/ui/theme.ts); with nothing stored the page is Dark.
//   ThemeSwitcher (header): a two-tone disc of the current theme; opens a radio group of theme tiles. Pointing at or
//     focusing a tile previews that theme on the page; Enter, Space or a click keeps it; Escape, a click outside or
//     moving focus away puts the previous one back. Arrow keys move between tiles, focus returns to the button.
//   ThemePicker (footer): the same choice as a plain Select (the only control on a phone too narrow for the disc).
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Check } from "./icons";
import { THEME_KEY, THEME_LABELS, THEMES, resolveTheme, type Theme } from "@/lib/ui/theme";
import { Button } from "./Button";
import { Select } from "./primitives";

const root = () => document.documentElement;
/** Show a theme without storing it. Also keeps the browser UI colour (meta theme-color) on the page tone. */
function show(next: Theme) {
  root().dataset.theme = next;
  const bg = getComputedStyle(root()).getPropertyValue("--bg").trim();
  if (bg) document.querySelector('meta[name="theme-color"]')?.setAttribute("content", bg);
}
function keep(next: Theme) {
  show(next);
  try {
    localStorage.setItem(THEME_KEY, next);
  } catch {}
}
/** The theme on the page, kept in step with the other control and other tabs. */
function useTheme(): Theme | null {
  const [theme, setTheme] = useState<Theme | null>(null);
  useEffect(() => {
    const sync = () => setTheme(resolveTheme(root().dataset.theme));
    sync();
    show(resolveTheme(root().dataset.theme));
    const obs = new MutationObserver(sync);
    obs.observe(root(), { attributes: true, attributeFilter: ["data-theme"] });
    const onStorage = (e: StorageEvent) => {
      if (e.key === THEME_KEY) show(resolveTheme(e.newValue));
    };
    window.addEventListener("storage", onStorage);
    return () => {
      obs.disconnect();
      window.removeEventListener("storage", onStorage);
    };
  }, []);
  return theme;
}

export default function ThemeSwitcher({ className = "" }: { className?: string }) {
  const shown = useTheme();
  const [open, setOpen] = useState(false);
  /** The theme to go back to: what was kept when the popover opened, or what was chosen in it. */
  const kept = useRef<Theme | null>(null);
  const [chosen, setChosen] = useState<Theme | null>(null);
  const id = useId();
  const wrap = useRef<HTMLSpanElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const opts = useRef<(HTMLButtonElement | null)[]>([]);

  const close = useCallback((refocus: boolean) => {
    if (kept.current) show(kept.current);
    setOpen(false);
    if (refocus) btn.current?.focus();
  }, []);
  const toggle = () => {
    if (open) return close(false);
    kept.current = resolveTheme(root().dataset.theme);
    setChosen(kept.current);
    setOpen(true);
  };
  const choose = (t: Theme) => {
    kept.current = t;
    setChosen(t);
    keep(t);
    setOpen(false);
    btn.current?.focus();
  };
  useEffect(() => {
    if (!open) return;
    opts.current[Math.max(0, THEMES.indexOf(kept.current ?? THEMES[0]))]?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close(true);
    const onDown = (e: PointerEvent) => !wrap.current?.contains(e.target as Node) && close(false);
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown);
    };
  }, [open, close]);
  const onArrow = (e: React.KeyboardEvent, i: number) => {
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    opts.current[(i + step + THEMES.length) % THEMES.length]?.focus();
  };
  const current = chosen ?? shown;

  return (
    <span
      ref={wrap}
      className={`theme-sw ${className}`}
      data-open={open || undefined}
      onBlur={(e) => open && !e.currentTarget.contains(e.relatedTarget) && e.relatedTarget && close(false)}
    >
      <Button ref={btn} variant="ghost" icon className="theme-sw-btn" onClick={toggle} aria-haspopup="true" aria-expanded={open} aria-controls={open ? id : undefined} aria-label={`Theme: ${shown ? THEME_LABELS[open && chosen ? chosen : shown] : "choose"}`} title="Theme" data-testid="theme-switcher">
        <span className="theme-disc" aria-hidden />
      </Button>
      {open && (
        <div id={id} role="radiogroup" aria-label="Theme" className="theme-pop" data-testid="theme-pop" onPointerLeave={() => kept.current && show(kept.current)}>
          {THEMES.map((t, i) => (
            <button
              key={t}
              ref={(el) => {
                opts.current[i] = el;
              }}
              type="button"
              role="radio"
              aria-checked={t === current}
              tabIndex={t === current ? 0 : -1}
              className="theme-opt"
              onPointerEnter={(e) => e.pointerType === "mouse" && show(t)}
              onFocus={() => show(t)}
              onKeyDown={(e) => onArrow(e, i)}
              onClick={() => choose(t)}
              data-testid={`theme-opt-${t}`}
            >
              <span className="theme-tile theme-scope" data-theme={t} aria-hidden>
                <span className="theme-tile-card">
                  <i />
                  <i />
                  <i />
                  <b />
                </span>
                <span className="theme-tile-btn" />
              </span>
              <span className="theme-opt-name">
                {THEME_LABELS[t]}
                {t === current && <Check size={14} />}
              </span>
            </button>
          ))}
        </div>
      )}
    </span>
  );
}

/** Footer: every theme by name. */
export function ThemePicker({ className = "" }: { className?: string }) {
  const theme = useTheme();
  return (
    <Select aria-label="Theme" title="Theme" className={`theme-picker ${className}`} value={theme ?? ""} onChange={(e) => keep(resolveTheme(e.target.value))} data-testid="theme-picker">
      {THEMES.map((t) => (
        <option key={t} value={t}>
          {THEME_LABELS[t]}
        </option>
      ))}
    </Select>
  );
}
