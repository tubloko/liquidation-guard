// The Ask Krok look is a scoped exception (docs/UI-RULES.md "Ask Krok: the one exception"): gradients, glow and
// decorative motion exist only on [data-ask] surfaces. This guard fails when the exception leaks: a rule in ask.css
// that could match outside [data-ask], an --ai-* token or ask-* animation used anywhere else, an Ask animation that
// does not stop under Reduce motion or in a hidden tab, or Ask text below AA in any theme.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { THEMES } from "@/lib/ui/theme";
import { ASK_PLACEHOLDER, ASK_SEEN_KEY } from "../components/ask/copy";
import { chipsFor } from "../components/ask/AskPanel";

const ROOT = path.resolve(__dirname, "..");
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), "utf8");
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "");
const ask = strip(read("components/ask/ask.css"));
const globals = strip(read("app/globals.css"));

interface Rule { selector: string; body: string; media: string | null }
/** Top-level rules of a stylesheet; rules inside @media are returned with their condition, @keyframes separately. */
function parse(css: string): { rules: Rule[]; keyframes: string[] } {
  const rules: Rule[] = [];
  const keyframes: string[] = [];
  const walk = (src: string, media: string | null) => {
    let i = 0;
    while (i < src.length) {
      const open = src.indexOf("{", i);
      if (open < 0) break;
      let depth = 1;
      let j = open + 1;
      for (; j < src.length && depth; j++) depth += src[j] === "{" ? 1 : src[j] === "}" ? -1 : 0;
      const head = src.slice(i, open).trim();
      const body = src.slice(open + 1, j - 1);
      if (head.startsWith("@keyframes")) keyframes.push(head.replace("@keyframes", "").trim());
      else if (head.startsWith("@media")) walk(body, head);
      else rules.push({ selector: head, body, media });
      i = j;
    }
  };
  walk(css, null);
  return { rules, keyframes };
}
const { rules, keyframes } = parse(ask);
const tokenRules = rules.filter((r) => r.selector.startsWith(":root"));
const styleRules = rules.filter((r) => !r.selector.startsWith(":root"));

function files(dir: string, ext: RegExp): string[] {
  const out: string[] = [];
  for (const name of fs.readdirSync(path.join(ROOT, dir))) {
    const rel = path.join(dir, name);
    if (name === "node_modules" || name.startsWith(".")) continue;
    if (fs.statSync(path.join(ROOT, rel)).isDirectory()) out.push(...files(rel, ext));
    else if (ext.test(rel)) out.push(rel);
  }
  return out;
}

describe("Ask look: the exception stays inside [data-ask]", () => {
  it("the parser sees the stylesheet (rules, token blocks, keyframes)", () => {
    expect(styleRules.length).toBeGreaterThan(40);
    expect(tokenRules.length).toBe(THEMES.length);
    expect(keyframes.length).toBeGreaterThan(5);
  });
  it("every selector of every rule in ask.css contains [data-ask", () => {
    for (const r of styleRules) for (const sel of r.selector.split(",")) expect(sel.trim(), `selector "${sel.trim()}" can match outside Ask`).toMatch(/\[data-ask/);
  });
  it("the :root blocks of ask.css only define --ai-* tokens, one block per theme", () => {
    for (const r of tokenRules) for (const d of r.body.split(";").map((x) => x.trim()).filter(Boolean)) expect(d, r.selector).toMatch(/^--ai-[\w-]+:/);
    for (const t of THEMES) expect(tokenRules.map((r) => r.selector)).toContain(t === "dark" ? ":root" : `:root[data-theme="${t}"]`);
  });
  it("every animation in ask.css is named ask-*, and only those keyframes are used there", () => {
    for (const k of keyframes) expect(k).toMatch(/^ask-/);
    for (const r of styleRules) for (const m of r.body.matchAll(/animation:\s*([\w-]+)/g)) if (m[1] !== "none") expect(keyframes, r.selector).toContain(m[1]);
  });
  it("app/globals.css has no --ai-* token, no ask-* animation and no [data-ask] selector", () => {
    expect(globals).not.toMatch(/--ai-/);
    expect(globals).not.toMatch(/\bask-[\w-]+/);
    expect(globals).not.toMatch(/\[data-ask/);
  });
  it("ask.css is the only stylesheet besides globals.css", () => {
    expect([...files("app", /\.css$/), ...files("components", /\.css$/)].sort()).toEqual(["app/globals.css", "components/ask/ask.css"]);
  });
  it("no component outside components/ask uses --ai-*, an ask-* animation or a data-ask attribute", () => {
    for (const f of [...files("app", /\.tsx?$/), ...files("components", /\.tsx?$/), ...files("lib", /\.tsx?$/)]) {
      if (f.startsWith(path.join("components", "ask"))) continue;
      const src = read(f).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
      expect(src, f).not.toMatch(/--ai-/);
      expect(src, f).not.toMatch(/\bdata-ask(?:-[\w]+)?=/);
      expect(src, f).not.toMatch(/animate-\[ask-|["'`\s]ask-(?:twinkle|sheen|halo|drift|pulse|shimmer|run|caret|rise)\b/);
    }
  });
  it("Ask components carry no colour, gradient or shadow of their own: the look is in ask.css", () => {
    for (const f of files(path.join("components", "ask"), /\.tsx$/)) {
      const src = read(f);
      expect(src, f).not.toMatch(/#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{3})(?![\w-])|\b(?:rgba?|hsla?)\(/);
      expect(src, f).not.toMatch(/\b(?:bg-gradient|bg-linear|bg-radial|from-\[|via-\[|to-\[|shadow-\[|drop-shadow|animate-)/);
      expect(src, f).not.toMatch(/style=\{\{/);
    }
  });
});

describe("Ask look: motion stops on request and costs nothing while hidden", () => {
  const infinite = styleRules.filter((r) => /animation:[^;]*infinite/.test(r.body));
  it("every looping animation pauses in a hidden tab (--kl-play)", () => {
    expect(infinite.length).toBeGreaterThan(5);
    for (const r of infinite) expect(r.body, r.selector).toContain("animation-play-state: var(--kl-play, running)");
  });
  it("Reduce motion (site switch) and the system setting (no switch) turn every Ask animation off", () => {
    const off = (prefix: string, media: boolean) =>
      rules.find((r) => !!r.media === media && r.selector.split(",").map((x) => x.trim()).join("|") === ["", "::before", "::after", " *", " *::before", " *::after"].map((x) => `${prefix} [data-ask]${x}`).join("|"));
    const a = off('[data-motion="reduce"]', false);
    const b = off("html:not([data-motion])", true);
    expect(a?.body).toMatch(/animation:\s*none\s*!important/);
    expect(b?.body).toMatch(/animation:\s*none\s*!important/);
    expect(b?.media).toMatch(/prefers-reduced-motion:\s*reduce/);
  });
  it("no script animation in Ask components (no canvas, requestAnimationFrame or timer loop)", () => {
    for (const f of files(path.join("components", "ask"), /\.tsx$/)) expect(read(f), f).not.toMatch(/requestAnimationFrame|setInterval|<canvas|getContext\(/);
  });
  it("the first-visit cue is remembered in localStorage inside try / catch", () => {
    const entry = read("components/ask/AskEntry.tsx");
    expect(ASK_SEEN_KEY).toBe("lg:ask:seen");
    for (const call of ["localStorage.getItem(ASK_SEEN_KEY)", 'localStorage.setItem(ASK_SEEN_KEY, "1")']) {
      const i = entry.indexOf(call);
      expect(i, call).toBeGreaterThan(-1);
      expect(entry.slice(entry.lastIndexOf("try {", i), i)).not.toContain("}");
    }
  });
});

// ---- contrast (WCAG 2.x), every theme --------------------------------------------------------------------------------
const rawGlobals = read("app/globals.css");
const rawAsk = read("components/ask/ask.css");
const block = (css: string, start: string) => {
  const i = css.indexOf(start);
  return css.slice(i, css.indexOf("}", i));
};
const tokens = (b: string) => Object.fromEntries([...b.matchAll(/(--[\w-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)].map((m) => [m[1], m[2]]));
const sel = (t: string) => (t === "dark" ? ":root {" : `:root[data-theme="${t}"] {`);
const darkBase = tokens(block(rawGlobals, sel("dark")));
type RGB = [number, number, number];
const rgb = (hex: string): RGB => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as RGB;
const lum = (c: RGB) => {
  const [r, g, b] = c.map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : Math.pow((v / 255 + 0.055) / 1.055, 2.4)));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: RGB, b: RGB) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
const mix = (a: RGB, b: RGB, p: number): RGB => a.map((v, i) => Math.round(v * p + b[i] * (1 - p))) as RGB;

describe.each(THEMES)("Ask look contrast, %s theme", (theme) => {
  const t = { ...darkBase, ...tokens(block(rawGlobals, sel(theme))), ...tokens(block(rawAsk, sel(theme))) };
  const c = (k: string) => {
    expect(t[k], `${k} missing in ${theme}`).toBeDefined();
    return rgb(t[k]);
  };
  it("ink on the gradient is AA at both ends (header pill, Ask button, home line button)", () => {
    for (const end of ["--ai-from", "--ai-to"]) expect(contrast(c("--ai-ink"), c(end)), end).toBeGreaterThanOrEqual(4.5);
  });
  it("gradient text is AA at both ends on the panel, a card and the page (title, ✦ card entry, sign-in link)", () => {
    for (const end of ["--ai-from", "--ai-to"]) for (const bg of ["--surface", "--surface-2", "--bg"]) expect(contrast(c(end), c(bg)), `${end} on ${bg}`).toBeGreaterThanOrEqual(4.5);
  });
  it("the ✦ card entry keeps AA on its own tint (12 % at rest, 18 % on hover, over a card)", () => {
    for (const p of [0.12, 0.18]) for (const end of ["--ai-from", "--ai-to"]) expect(contrast(c(end), mix(c("--ai-to"), c("--surface"), p)), `${end} ${p}`).toBeGreaterThanOrEqual(4.5);
  });
  it("ink text is AA on the tinted chips, source labels and sign-in box; the shimmer's resting colour is --muted", () => {
    for (const p of [0.1, 0.18]) expect(contrast(c("--text"), mix(c("--ai-to"), c("--surface"), p))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(c("--text"), mix(c("--ai-from"), c("--surface-2"), 0.12))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(c("--muted"), mix(c("--ai-to"), c("--surface"), 0.11))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(c("--muted"), c("--surface"))).toBeGreaterThanOrEqual(4.5);
  });
  it("web source chips and action buttons: ink text AA on their tints (rest and hover)", () => {
    for (const p of [0.12, 0.18]) {
      const web = mix(c("--ai-from"), c("--surface-2"), p);
      expect(contrast(c("--text"), web), `web host ${p}`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(c("--text"), mix(c("--ai-to"), c("--surface"), p)), `action ${p}`).toBeGreaterThanOrEqual(4.5);
    }
  });
  it('the "Unchecked number" badge and the flagged number keep the Watch colour and stay readable in the panel', () => {
    expect(contrast(c("--risk"), mix(c("--risk"), c("--surface"), 0.13))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(c("--risk"), c("--surface"))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(c("--text"), c("--surface")), '"From the web" label').toBeGreaterThanOrEqual(7);
  });
  it('the "New" tag is AA (gradient colour on the ink)', () => {
    expect(contrast(c("--ai-from"), mix(c("--ai-ink"), c("--ai-from"), 0.86))).toBeGreaterThanOrEqual(4.5);
  });
});

describe("Ask look: the scope round's components", () => {
  it("web sources show the label, then link chips with the domain first; links open in a new tab without a referrer", () => {
    const src = read("components/ask/AskWebSources.tsx");
    expect(src).toContain("{SOURCE_LABEL.web}");
    expect(src.indexOf('data-ask="web-host"')).toBeLessThan(src.indexOf('data-ask="web-title"'));
    expect(src).toContain('target="_blank" rel="noreferrer nofollow"');
    for (const part of ["web-label", "web-source", "web-host", "web-title", "action"]) expect(ask, part).toContain(`[data-ask="${part}"]`);
  });
  it("action buttons keep their safety line and never act by themselves", () => {
    const src = read("components/ask/AskActions.tsx");
    expect(src).toContain("You review and sign there.");
    expect(src).toContain('data-ask="action"');
    expect(src).not.toMatch(/useEffect|autoFocus/);
    expect(rules.find((r) => r.selector === '[data-ask="web-title"]')?.body).not.toContain("--muted");
  });
});

describe("Ask copy: wider than liquidations", () => {
  it("the placeholder names DeFi, positions and the market, in one short line", () => {
    expect(ASK_PLACEHOLDER).toMatch(/DeFi/);
    expect(ASK_PLACEHOLDER).toMatch(/positions/);
    expect(ASK_PLACEHOLDER).toMatch(/market/);
    expect(ASK_PLACEHOLDER.split(/\s+/).length).toBeLessThanOrEqual(12);
    expect(read("components/ask/AskField.tsx")).toContain("placeholder={ASK_PLACEHOLDER}");
  });
  it("three suggested questions on every page (a wallet without a Kamino loan gets an any-venue question): a position, a protocol, the market; none longer than 12 words", () => {
    const a = { rowId: "w|kamino:a", account: "a", pair: "SOL / USDC" };
    const sets = [chipsFor({ page: "w", wallet: "w", kamino: [a] }, a), chipsFor({ page: "w", wallet: "w", kamino: [] }, undefined), chipsFor({ page: "map", wallet: null, kamino: [] }, undefined), chipsFor({ page: "other", wallet: null, kamino: [] }, undefined)];
    expect(sets[1][0]).toBe("Which of my positions is closest to liquidation?");
    for (const chips of sets) {
      expect(chips).toHaveLength(3);
      expect(new Set(chips).size).toBe(3);
      for (const q of chips) expect(q.split(/\s+/).length, q).toBeLessThanOrEqual(12);
    }
    expect(sets.flat().some((q) => /Kamino|Jupiter|Hyperliquid/.test(q))).toBe(true);
    expect(sets.flat().some((q) => /funding|stablecoin|cascade/.test(q))).toBe(true);
  });
});

describe("Ask line on the home page: a real field that sends through the panel", () => {
  const prompt = read("components/ask/AskPrompt.tsx");
  const panel = read("components/ask/AskPanel.tsx");
  it("one request path: only the panel calls the stream reader; the home line only raises the open event", () => {
    const callers = files(path.join("components"), /\.tsx?$/).filter((f) => /askStream\(|fetch\(["'`]\/api\/ask["'`]/.test(read(f)));
    expect(callers).toEqual([path.join("components", "ask", "AskPanel.tsx")]);
    expect(panel.match(/askStream\(/g)).toHaveLength(1);
    expect(prompt).not.toMatch(/fetch\(|askStream/);
    expect(prompt).toContain("askNow(q)");
    expect(read("components/ask/copy.ts")).toMatch(/CustomEvent<AskOpenNow>\(ASK_OPEN_EVENT, \{ detail: \{ question, send: true \} \}\)/);
  });
  it("the panel sends an arriving question once, with its own send(), and never an empty one", () => {
    expect(read("components/ask/AskShell.tsx")).toContain("autoSend={(request as Partial<AskOpenNow>).send === true}");
    expect(panel).toMatch(/if \(!autoSend \|\| !\(initialQuestion \?\? ""\)\.trim\(\)\) return;\s*const id = setTimeout\(\(\) => void send\(\), 0\);\s*return \(\) => clearTimeout\(id\);/);
  });
  it("same limit and counter as the panel; an empty line is not sent; no wallet is attached there", () => {
    expect(prompt).toContain("maxLength={QUESTION_MAX}");
    expect(prompt).toContain("{value.length} / {QUESTION_MAX}");
    expect(read("components/ask/AskField.tsx")).toContain("{value.length} / {QUESTION_MAX}");
    expect(prompt).toMatch(/if \(!q\) return void input\.current\?\.focus\(\);/);
    expect(prompt).toContain('enterKeyHint="send"');
    expect(prompt.replace(/^\s*\/\/.*$/gm, "")).not.toMatch(/wallet|kamino|consent/i);
    expect(panel).toContain("const [consent, setConsent] = useState(false);");
  });
  it("header: with Ask on, the pill is the first item of the right-side group, before the market chip", () => {
    const layout = read("app/layout.tsx");
    const group = layout.slice(layout.indexOf('<div className="ml-auto flex items-center gap-1">'), layout.indexOf("</nav>"));
    expect(group.indexOf("<AskEntry")).toBeGreaterThan(-1);
    expect(group.indexOf("<AskEntry")).toBeLessThan(group.indexOf("<PulseChip"));
    expect(group.slice(0, group.indexOf("<AskEntry")).replace(/\{\/\*[\s\S]*?\*\/\}/g, "")).not.toMatch(/<[A-Z]/);
    expect(group).toContain('{!ask && <FeedbackLink place="header" />}');
  });
});
