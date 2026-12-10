// Measured contrast (WCAG 2.x relative luminance) of the colour pairs the Waterline cards introduce, read from the
// tokens in app/globals.css for both themes. Text pairs must reach AA (4.5:1); non-text marks 3:1.
// Translucent backgrounds (badge = 13% of the level colour) are flattened over the surface they sit on first.
import fs from "node:fs";
import { describe, expect, it } from "vitest";

const css = fs.readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
const block = (start: string) => {
  const i = css.indexOf(start);
  return css.slice(i, css.indexOf("}", i));
};
const tokens = (b: string) => Object.fromEntries([...b.matchAll(/(--[\w-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)].map((m) => [m[1], m[2]]));
const dark = tokens(block(":root {"));
const light = { ...dark, ...tokens(block(':root[data-theme="light"] {')) };

type RGB = [number, number, number];
const rgb = (hex: string): RGB => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as RGB;
const lum = (c: RGB) => {
  const [r, g, b] = c.map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : Math.pow((v / 255 + 0.055) / 1.055, 2.4)));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export const contrast = (a: RGB, b: RGB) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
const mix = (a: RGB, b: RGB, p: number): RGB => a.map((v, i) => Math.round(v * p + b[i] * (1 - p))) as RGB;

// [foreground, background, minimum, where it is used]
const TEXT: [string, string, string][] = [
  ["--risk", "--surface", "hero number / odometer in a watch card"],
  ["--liquidated", "--surface", "hero number in a danger card; down tint"],
  ["--safe", "--surface", "hero number in a safe card; up tint"],
  ["--unknown", "--surface", "hero number with unknown risk"],
  ["--muted", "--surface", "provenance footer, venue tag, card state text"],
  ["--muted", "--surface-2", "tile label, header ticker label"],
  ["--text", "--surface-2", "tile value, header ticker value"],
  ["--accent-ink", "--accent", "pill text on the accent (what-if price pill, primary button)"],
  ["--surface", "--risk", "pill text on the risk colour (YOU marker)"],
  ["--bg", "--liquidated", "solid Liquidated badge"],
  ["--lend-down", "--surface-2", "lending tile value (SOL falls)"],
  ["--lend-up", "--surface-2", "lending tile value (SOL rises)"],
  ["--risk", "--surface-2", "level text inside a tile"],
  ["--liquidated", "--surface-2", "level text inside a tile"],
  ["--safe", "--surface-2", "level text inside a tile"],
  ["--muted", "--deep", "axis text at the bottom of a chart well"],
  ["--text", "--deep", "values at the bottom of a chart well"],
];
const NON_TEXT: [string, string, string][] = [
  ["--accent", "--surface-2", "card icon chip, tick ring"],
  ["--risk", "--surface", "risk rail (watch)"],
  ["--liquidated", "--surface", "risk rail (danger)"],
  ["--safe", "--surface", "risk rail (safe)"],
];

describe.each([["dark", dark], ["light", light]] as const)("contrast, %s theme", (name, t) => {
  const c = (k: string) => {
    expect(t[k], `${k} missing in ${name}`).toBeDefined();
    return rgb(t[k]);
  };
  it("new tokens exist in this theme", () => {
    expect(t["--deep"]).toBeDefined();
    expect(block(name === "dark" ? ":root {" : ':root[data-theme="light"] {')).toContain("--shadow-lift:");
  });
  it.each(TEXT)("text %s on %s is AA (%s)", (fg, bg) => {
    expect(contrast(c(fg), c(bg))).toBeGreaterThanOrEqual(4.5);
  });
  it.each(NON_TEXT)("mark %s on %s is 3:1 (%s)", (fg, bg) => {
    expect(contrast(c(fg), c(bg))).toBeGreaterThanOrEqual(3);
  });
  it("the badges the card header adds (stale = watch, planned = unknown) are AA on their own tinted background", () => {
    for (const lvl of ["--risk", "--unknown"]) {
      const bg = mix(c(lvl), c("--surface"), 0.13);
      expect(contrast(c(lvl), bg), `${lvl} badge`).toBeGreaterThanOrEqual(4.5);
    }
  });
  // Not a new pair, measured while here: the existing light-theme Safe badge (--safe on 13% --safe) is 4.23:1,
  // just under AA for its 11 px bold text. Left as is in this step (existing tokens keep their values, SPEC §2.2).
  it("existing level badges are at least 4:1 (Safe in the light theme is the lowest)", () => {
    for (const lvl of ["--safe", "--liquidated"]) expect(contrast(c(lvl), mix(c(lvl), c("--surface"), 0.13)), `${lvl} badge`).toBeGreaterThanOrEqual(4);
  });
  it("the market pulse chip (ChipButton level): ink text AA and the level icon 3:1 on its tint over the header", () => {
    for (const lvl of ["--risk", "--liquidated"]) {
      for (const p of [0.16, 0.24]) {
        const bg = mix(c(lvl), c("--bg"), p);
        expect(contrast(c("--text"), bg), `${lvl} ${p} text`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(c(lvl), bg), `${lvl} ${p} icon`).toBeGreaterThanOrEqual(3);
      }
    }
  });
  it("--faint is decoration only: it is below AA on a card, so card text must not use it", () => {
    expect(contrast(c("--faint"), c("--surface"))).toBeLessThan(4.5);
    const cardCss = css.slice(css.indexOf("/* ---- Waterline: card shell"), css.indexOf("/* ---- reduced motion"));
    expect(cardCss).not.toContain("var(--faint)");
  });
});
