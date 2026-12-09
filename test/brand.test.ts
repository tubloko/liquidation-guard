// Krok Labs brand in the app (components/ui/Brand.tsx, app/globals.css "Krok Labs brand", lib/ui/motion.ts).
import fs from "node:fs";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BrandIcon, BrandLockup, BrandMark } from "@/components/ui/Brand";
import { LOGO_PLAY_SCRIPT, MOTION_SCRIPT } from "@/lib/ui/motion";
import { THEME_SCRIPT } from "@/lib/ui/theme";
import { BRAND, CHAINS_LINE, TAGLINE } from "@/lib/brand/name";

const css = fs.readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
const layout = fs.readFileSync(new URL("../app/layout.tsx", import.meta.url), "utf8");

describe("brand lockup", () => {
  it("animates only the two treads, and only when asked", () => {
    const anim = renderToStaticMarkup(h(BrandLockup));
    expect(anim.match(/kl-m/g)).toHaveLength(2);
    expect(anim).toContain("kl-t1");
    expect(anim).toContain("kl-t2");
    expect(renderToStaticMarkup(h(BrandLockup, { animated: false }))).not.toContain("kl-m");
    expect(renderToStaticMarkup(h(BrandMark)).match(/kl-m/g)).toHaveLength(2);
    expect(renderToStaticMarkup(h(BrandIcon))).not.toContain("kl-m");
  });
  it("is decorative inside a labelled link and takes its colours from the app tokens", () => {
    expect(renderToStaticMarkup(h(BrandLockup))).toContain('aria-hidden="true"');
    expect(layout).toContain('aria-label="Krok Labs, home"');
    expect(css).toMatch(/\.kl-logo \{ --kl-ink: var\(--text\); --kl-accent: var\(--accent\); --kl-muted: var\(--muted\);/);
  });
});

describe("logo motion", () => {
  it("stops under Reduce motion: the in-app switch, and the system setting without the attribute", () => {
    expect(css).toContain('[data-motion="reduce"] .kl-m { animation: none; }');
    const os = css.slice(css.lastIndexOf("@media (prefers-reduced-motion: reduce) {"), css.indexOf("@media (forced-colors: active)"));
    expect(os).toContain("html:not([data-motion]) .kl-m { animation: none; }");
  });
  it("the pause hook comes after the animation shorthand (which resets the play state)", () => {
    const play = css.indexOf(".kl-m { animation-play-state: var(--kl-play, running); }");
    expect(play).toBeGreaterThan(css.indexOf(".kl-t1 { animation:"));
    expect(play).toBeGreaterThan(css.indexOf(".kl-t2 { animation:"));
  });
  it("a hidden tab pauses the loop and a visible one resumes it", () => {
    const props: Record<string, string> = {};
    let listener: (() => void) | null = null;
    const document = {
      hidden: true,
      documentElement: { style: { setProperty: (k: string, v: string) => void (props[k] = v) } },
      addEventListener: (t: string, f: () => void) => void (t === "visibilitychange" && (listener = f)),
    };
    new Function("document", LOGO_PLAY_SCRIPT)(document);
    expect(props["--kl-play"]).toBe("paused");
    document.hidden = false;
    listener!();
    expect(props["--kl-play"]).toBe("running");
  });
  it("runs in <head> with the theme and motion scripts", () => {
    expect(layout).toContain("`${THEME_SCRIPT};${MOTION_SCRIPT};${LOGO_PLAY_SCRIPT}`");
    expect(() => new Function(`${THEME_SCRIPT};${MOTION_SCRIPT};${LOGO_PLAY_SCRIPT}`)).not.toThrow();
  });
});

describe("names", () => {
  it("the site is Krok Labs; the old product name is gone from the shell", () => {
    expect(BRAND).toBe("Krok Labs");
    expect(TAGLINE).toBe("Liquidation risk cockpit for perps and lending");
    expect(TAGLINE).not.toMatch(/solana|hyperliquid/i); // the brand is not tied to one chain (owner 2026-12-09)
    expect(CHAINS_LINE).toBe("Solana · Hyperliquid"); // owner 2026-12-09: "not only Solana, at least Hyperliquid"
    expect(layout).toMatch(/const DESCRIPTION =\s*"[^"]*Solana/); // search still finds Solana
    expect(layout).toContain("siteName: BRAND");
    expect(layout).not.toMatch(/Liquidation Guard/);
  });
});
