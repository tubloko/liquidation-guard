// Theme choice ("lg:theme" in localStorage), applied before first paint by the inline script in app/layout.tsx.
// Kept in a plain module (not "use client"): a server component can only inline a string it can read, and an export
// of a client module is an opaque reference on the server.
export const THEME_KEY = "lg:theme";
/** The dark-family theme to return to when the header toggle leaves light (set only once an extra theme was used). */
export const THEME_DARK_KEY = "lg:theme:dark";
/** Every value <html data-theme> can take; each has a token block in app/globals.css. "dark" is the default. */
export const THEMES = ["dark", "light", "ember", "oxblood", "graphite"] as const;
export type Theme = (typeof THEMES)[number];
export const THEME_LABELS: Record<Theme, string> = { dark: "Dark", light: "Light", ember: "Ember", oxblood: "Oxblood", graphite: "Graphite" };
/** A stored or attribute value → a known theme; anything else is dark. */
export const resolveTheme = (v: string | null | undefined): Theme => ((THEMES as readonly string[]).includes(v ?? "") ? (v as Theme) : "dark");
/** Runs in <head> before first paint (no flash). */
export const THEME_SCRIPT = `try{var t=localStorage.getItem("${THEME_KEY}");document.documentElement.dataset.theme=${JSON.stringify(THEMES)}.indexOf(t)>-1?t:"dark"}catch(e){}`;
