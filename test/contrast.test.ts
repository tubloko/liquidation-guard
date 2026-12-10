// Measured contrast (WCAG 2.x relative luminance) of the colour pairs the Waterline cards introduce, read from the
// tokens in app/globals.css for every theme (dark, light and the extra dark themes). Text pairs must reach AA (4.5:1);
// non-text marks 3:1. The dark-family themes are also checked for colour distance: level, accent and side colours must
// stay apart for normal vision and under simulated protanopia / deuteranopia (see "colour meaning" below).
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
const sel = (name: string) => (name === "dark" ? ":root {" : `:root[data-theme="${name}"] {`);
const light = { ...dark, ...tokens(block(sel("light"))) };
/** Extra dark themes: each block must define every themed token itself (checked below), so nothing is inherited here. */
const EXTRA = ["ember", "graphite"] as const;
const extra = EXTRA.map((n) => [n, tokens(block(sel(n)))] as const);
const names = (b: string) => [...b.matchAll(/^\s*(--[\w-]+):/gm)].map((m) => m[1]);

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

describe.each([["dark", dark], ["light", light], ...extra] as [string, Record<string, string>][])("contrast, %s theme", (name, t) => {
  const c = (k: string) => {
    expect(t[k], `${k} missing in ${name}`).toBeDefined();
    return rgb(t[k]);
  };
  it("new tokens exist in this theme", () => {
    expect(t["--deep"]).toBeDefined();
    expect(block(sel(name))).toContain("--shadow-lift:");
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

// ---- extra dark themes: complete token blocks ----------------------------------------------------------------------
describe.each(EXTRA)("theme block, %s", (name) => {
  it("defines every token the light theme overrides (colours, depth, grid) and is a dark colour scheme", () => {
    const own = names(block(sel(name)));
    for (const k of names(block(sel("light")))) expect(own, `${k} missing in ${name}`).toContain(k);
    expect(block(sel(name))).toContain("color-scheme: dark;");
  });
  it("defines every colour token of the dark theme", () => {
    const own = tokens(block(sel(name)));
    for (const k of Object.keys(dark)) expect(own[k], `${k} missing in ${name}`).toBeDefined();
  });
});

// ---- colour meaning: levels, accent and sides stay apart, also for red-green colour-blind viewers ------------------
// Method: each sRGB colour is linearised, passed through the Machado, Oliveira & Fernandes (2009) matrix for full
// protanopia / deuteranopia (severity 1.0), and the distance of a pair is the Euclidean distance in OKLab × 100.
// Floors come from the dark theme as shipped (its lowest level pair is Safe / Watch under protanopia, 8.4): a new
// theme may not be worse. The accent has one floor against every level and side (15 normal, 10 colour-blind); a floor
// is never lowered to let a theme in. The light theme is not in this check: its tokens predate it (Watch / Danger measure 2.1
// under deuteranopia there; the icon and the text carry the level).
const lin = (v: number) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : Math.pow((v / 255 + 0.055) / 1.055, 2.4));
type M3 = [RGB, RGB, RGB];
const VISION: Record<string, M3> = {
  normal: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
  protanopia: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
  deuteranopia: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.01182, 0.04294, 0.968881]],
};
const seen = (c: RGB, m: M3): RGB => {
  const l = c.map(lin);
  return m.map((row) => Math.min(1, Math.max(0, row[0] * l[0] + row[1] * l[1] + row[2] * l[2]))) as RGB;
};
const oklab = ([r, g, b]: RGB): RGB => {
  const L = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const M = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const S = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * L + 0.793617785 * M - 0.0040720468 * S, 1.9779984951 * L - 2.428592205 * M + 0.4505937099 * S, 0.0259040371 * L + 0.7827717662 * M - 0.808675766 * S];
};
export const distance = (a: RGB, b: RGB, m: M3 = VISION.normal) => {
  const x = oklab(seen(a, m));
  const y = oklab(seen(b, m));
  return 100 * Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
};
// [a, b, floor for normal vision, floor under protanopia and deuteranopia, what the pair separates]
const APART: [string, string, number, number, string][] = [
  ["--safe", "--risk", 19, 8, "Safe / Watch"],
  ["--risk", "--liquidated", 19, 8, "Watch / Danger, Imminent, Liquidated"],
  ["--safe", "--liquidated", 19, 8, "Safe / Danger; PnL up / down"],
  ["--unknown", "--safe", 15, 8, "unknown risk / Safe"],
  ["--unknown", "--risk", 15, 8, "unknown risk / Watch"],
  ["--unknown", "--liquidated", 15, 8, "unknown risk / Danger"],
  ["--accent", "--safe", 15, 10, "accent (buttons, price pill) / Safe"],
  ["--accent", "--risk", 15, 10, "accent / Watch (YOU marker pill)"],
  ["--accent", "--liquidated", 15, 10, "accent / Danger"],
  ["--accent", "--short", 15, 10, "accent / Short walls"],
  ["--accent", "--long", 15, 10, "accent / Long walls"],
  ["--long", "--short", 25, 11, "Long / Short (pills, map walls)"],
  ["--lend-down", "--lend-up", 14, 8, "lending walls, falls / rises"],
  ["--short", "--lend-up", 15, 14, "Short walls / lending-rises walls"],
  ["--long", "--lend-down", 20, 14, "Long walls / lending-falls walls"],
];
// Text pairs measured for the dark-family themes only (the light theme's Long / Short on a tile are below AA today).
const DARK_TEXT: [string, string, string][] = [
  ["--long", "--surface-2", "Long pill, side value in a tile"],
  ["--short", "--surface-2", "Short pill, side value in a tile"],
  ["--accent", "--surface", "link, card icon"],
  ["--accent", "--raised", "link in a sheet or popover"],
  ["--muted", "--raised", "secondary text in a sheet or popover"],
  ["--risk", "--raised", "level text in a sheet"],
  ["--liquidated", "--raised", "level text in a sheet"],
  ["--safe", "--raised", "level text in a sheet"],
];
describe.each([["dark", dark], ...extra] as [string, Record<string, string>][])("colour meaning, %s theme", (_name, t) => {
  const c = (k: string) => rgb(t[k]);
  it.each(APART)("%s and %s stay apart (%i normal, %i colour-blind: %s)", (a, b, normal, cvd) => {
    expect(distance(c(a), c(b))).toBeGreaterThanOrEqual(normal);
    expect(distance(c(a), c(b), VISION.protanopia)).toBeGreaterThanOrEqual(cvd);
    expect(distance(c(a), c(b), VISION.deuteranopia)).toBeGreaterThanOrEqual(cvd);
  });
  it.each(DARK_TEXT)("text %s on %s is AA (%s)", (fg, bg) => {
    expect(contrast(c(fg), c(bg))).toBeGreaterThanOrEqual(4.5);
  });
});
