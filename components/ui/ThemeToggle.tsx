"use client";
// Dark by default; the choice is stored in localStorage ("lg:theme") and applied before paint by the inline
// script in app/layout.tsx (lib/ui/theme.ts). ThemeToggle (header) flips light ↔ dark; with one of the extra dark
// themes chosen in ThemePicker (footer) it flips light ↔ that theme.
import { useEffect, useState } from "react";
import { Moon, Sun } from "./icons";
import { THEME_DARK_KEY, THEME_KEY, THEME_LABELS, THEMES, resolveTheme, type Theme } from "@/lib/ui/theme";
import { Button } from "./Button";
import { Select } from "./primitives";

const read = (key: string) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
function apply(next: Theme) {
  document.documentElement.dataset.theme = next;
  try {
    localStorage.setItem(THEME_KEY, next);
    if (next !== "light") localStorage.setItem(THEME_DARK_KEY, next);
  } catch {}
}
/** The current theme, kept in step with the other control (header toggle, footer picker) and other tabs. */
function useTheme(): Theme {
  const [theme, setTheme] = useState<Theme>("dark");
  useEffect(() => {
    const root = document.documentElement;
    const sync = () => setTheme(resolveTheme(root.dataset.theme));
    sync();
    const obs = new MutationObserver(sync);
    obs.observe(root, { attributes: true, attributeFilter: ["data-theme"] });
    const onStorage = (e: StorageEvent) => {
      if (e.key === THEME_KEY) root.dataset.theme = resolveTheme(e.newValue);
    };
    window.addEventListener("storage", onStorage);
    return () => {
      obs.disconnect();
      window.removeEventListener("storage", onStorage);
    };
  }, []);
  return theme;
}

export default function ThemeToggle({ className = "" }: { className?: string }) {
  const theme = useTheme();
  const flip = () => {
    const back = resolveTheme(read(THEME_DARK_KEY));
    apply(theme === "light" ? (back === "light" ? "dark" : back) : "light");
  };
  return (
    <Button variant="ghost" icon className={className} onClick={flip} aria-label={`Switch to ${theme === "light" ? "dark" : "light"} theme`} title="Theme">
      {theme === "light" ? <Moon size={17} /> : <Sun size={17} />}
    </Button>
  );
}

/** Footer: every theme by name. */
export function ThemePicker({ className = "" }: { className?: string }) {
  const theme = useTheme();
  return (
    <Select aria-label="Theme" title="Theme" className={`theme-picker ${className}`} value={theme} onChange={(e) => apply(resolveTheme(e.target.value))} data-testid="theme-picker">
      {THEMES.map((t) => (
        <option key={t} value={t}>
          {THEME_LABELS[t]}
        </option>
      ))}
    </Select>
  );
}
