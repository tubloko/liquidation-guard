// Theme choice ("lg:theme" in localStorage), applied before first paint by the inline script in app/layout.tsx.
// Kept in a plain module (not "use client"): a server component can only inline a string it can read, and an export
// of a client module is an opaque reference on the server.
export const THEME_KEY = "lg:theme";
/** Every value <html data-theme> can take, in the order the pickers show them; each has a token block in app/globals.css. */
export const THEMES = ["dark", "light", "ember", "graphite"] as const;
export type Theme = (typeof THEMES)[number];
/** What a visitor with no stored choice gets (unchanged; owner 2026-12-10); also the server-rendered <html data-theme>. */
export const DEFAULT_THEME: Theme = "dark";
export const THEME_LABELS: Record<Theme, string> = { dark: "Dark", light: "Light", ember: "Ember", graphite: "Graphite" };
/** A stored or attribute value → a known theme; anything else is the default. A stored "dark" or "light" stays. */
export const resolveTheme = (v: string | null | undefined): Theme => ((THEMES as readonly string[]).includes(v ?? "") ? (v as Theme) : DEFAULT_THEME);
/** Runs in <head> before first paint (no flash). The system light / dark setting is not read: no stored choice = default. */
export const THEME_SCRIPT = `try{var t=localStorage.getItem("${THEME_KEY}");document.documentElement.dataset.theme=${JSON.stringify(THEMES)}.indexOf(t)>-1?t:"${DEFAULT_THEME}"}catch(e){}`;
