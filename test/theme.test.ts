// Theme choice: the head script and the resolver accept every theme with a token block, and nothing else.
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { THEME_KEY, THEME_LABELS, THEME_SCRIPT, THEMES, resolveTheme } from "@/lib/ui/theme";

const css = fs.readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
const layout = fs.readFileSync(new URL("../app/layout.tsx", import.meta.url), "utf8");
/** Runs the inline script against a fake document / localStorage; returns the data-theme it set. */
const run = (stored: string | null | "throws") => {
  const dataset: Record<string, string> = {};
  const localStorage = {
    getItem: (k: string) => {
      if (stored === "throws") throw new Error("blocked");
      return k === THEME_KEY ? stored : null;
    },
  };
  new Function("document", "localStorage", THEME_SCRIPT)({ documentElement: { dataset } }, localStorage);
  return dataset.theme;
};

describe("themes", () => {
  it("dark and light keep their stored values; no stored value, or an unknown one, is dark", () => {
    expect(run("light")).toBe("light");
    expect(run("dark")).toBe("dark");
    expect(run(null)).toBe("dark");
    expect(run("neon")).toBe("dark");
    expect(run("throws")).toBeUndefined(); // the server-rendered data-theme="dark" stays
  });
  it.each(THEMES)("%s: the head script applies it, the resolver knows it, it has a label and a token block", (t) => {
    expect(run(t)).toBe(t);
    expect(resolveTheme(t)).toBe(t);
    expect(THEME_LABELS[t]).toMatch(/^[A-Z][a-z]+$/);
    expect(css).toContain(t === "dark" ? ":root {" : `:root[data-theme="${t}"] {`);
  });
  it("every theme block in the CSS is a known theme", () => {
    const blocks = [...css.matchAll(/:root\[data-theme="([\w-]+)"\] \{/g)].map((m) => m[1]);
    expect([...blocks].sort()).toEqual(THEMES.filter((t) => t !== "dark").sort());
  });
  it("resolveTheme falls back to dark", () => {
    for (const v of [null, undefined, "", "neon", "Light"]) expect(resolveTheme(v)).toBe("dark");
  });
  it("the picker is in the footer, the header keeps the light / dark toggle", () => {
    const header = layout.slice(layout.indexOf("<header"), layout.indexOf("</header>"));
    const footer = layout.slice(layout.indexOf("<footer"), layout.indexOf("</footer>"));
    expect(header).toContain("<ThemeToggle");
    expect(header).not.toContain("<ThemePicker");
    expect(footer).toContain("<ThemePicker");
  });
});
