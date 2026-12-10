// UI primitives guard (docs/UI-RULES.md "Use the primitives", docs/ui-components.md). Outside components/ui/, TSX
// never writes the classes the primitives own, never adds a stroke utility and never hard-codes a colour, except the
// entries in ALLOW below (each with its reason and an exact count: a ratchet, it may only shrink). Card-level
// surfaces get the pointer spotlight through <Surface> (components/ui/Surface.tsx), so the surface classes (card,
// wcard) are owned by it too.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Surface } from "@/components/ui/Surface";
import { Button, ButtonLink, buttonClass, Fab } from "@/components/ui/Button";
import { Badge, LevelBox, Segmented, TextArea, Tile, ToggleChip } from "@/components/ui/primitives";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Classes owned by a primitive: never written by hand outside components/ui/. */
const OWNED = /^(?:btn(?:-[a-z]+)?|fab|chip(?:-toggle)?|badge|pill(?:-long|-short)?|tile|well|field(?:-area)?|seg|lvl-box|card|wcard|spot)$/;
/** Tailwind stroke utilities with a width (border-0 / ring-0 / outline-none remove a stroke and are fine). */
const STROKE = /^(?:border(?:-[trblxy])?(?:-(?:[1-9]\d*|\[[^\]]+\]))?|ring(?:-(?:[1-9]\d*|inset))?|outline(?:-(?:[1-9]\d*|solid|dashed|dotted|double))?|divide-.+)$/;
/** Hard-coded colours. */
const COLOUR = /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3})(?![\w-])|\b(?:rgba?|hsla?)\(/g;

type Kind = "class" | "stroke" | "colour";
interface Allow { file: string; kind: Kind; token: string; count: number; reason: string }

// Documented exceptions. `token` is the class token (variant prefixes and "!" removed) or, for colours, the literal.
const ALLOW: Allow[] = [
  // strokes UI-RULES allows: table row separators, state outlines
  { file: "components/map/MapView.tsx", kind: "stroke", token: "border-t", count: 1, reason: "row separators of the lending by-protocol table (4+ columns)" },
  { file: "components/whatif/WhatIfPanel.tsx", kind: "stroke", token: "border-b", count: 1, reason: "row separators of the positions-at-this-price table (6 columns)" },
  { file: "components/collateral/AddCollateralSheet.tsx", kind: "stroke", token: "border", count: 1, reason: "state outline: simulation / send error (danger)" },
  { file: "components/collateral/LendingActionSheet.tsx", kind: "stroke", token: "border", count: 1, reason: "state outline: simulation / send error (danger)" },
  { file: "components/collateral/ReduceSheet.tsx", kind: "stroke", token: "border", count: 1, reason: "state outline: simulation / send error (danger)" },
  { file: "components/watchlist/WatchlistPanel.tsx", kind: "stroke", token: "ring-1", count: 3, reason: "state outline: the selected wallet (row, chip link, chip button)" },
  { file: "components/watchlist/WatchlistPanel.tsx", kind: "stroke", token: "ring-2", count: 1, reason: "state outline: the chosen colour in the label editor" },
  // classes
  { file: "components/wallet/ConnectButton.tsx", kind: "class", token: "card", count: 1, reason: "floating wallet menu (a popover, elevation 3): no Surface, no spotlight" },
  // data colours and images rendered without CSS
  { file: "app/layout.tsx", kind: "colour", token: "#07090c", count: 1, reason: "themeColor metadata (browser UI colour; no CSS variables there)" },
  { file: "components/board/BoardStory.tsx", kind: "colour", token: "#8fb0ff", count: 1, reason: "wallet label colour of a synthetic wallet (data, from the wallet palette)" },
  { file: "components/board/BoardStory.tsx", kind: "colour", token: "#10ad9e", count: 1, reason: "wallet label colour of a synthetic wallet (data)" },
  { file: "components/board/BoardStory.tsx", kind: "colour", token: "#e46fc4", count: 1, reason: "wallet label colour of a synthetic wallet (data)" },
  { file: "components/phone/PhoneStory.tsx", kind: "colour", token: "#8fb0ff", count: 1, reason: "wallet label colour of a synthetic wallet (data, from the wallet palette)" },
  { file: "components/cockpit/Cockpit.tsx", kind: "colour", token: "#9aa5b8", count: 1, reason: "fallback wallet label colour (data: last entry of WALLET_COLORS)" },
];
/** Whole files exempt from the colour check: Open Graph images are drawn by Satori, which has no CSS variables. */
const COLOUR_EXEMPT = ["app/opengraph-image.tsx", "app/map/[symbol]/opengraph-image.tsx"];

function files(dir: string): string[] {
  const out: string[] = [];
  for (const name of fs.readdirSync(path.join(ROOT, dir))) {
    const rel = path.join(dir, name);
    if (fs.statSync(path.join(ROOT, rel)).isDirectory()) out.push(...files(rel));
    else if (rel.endsWith(".tsx")) out.push(rel);
  }
  return out;
}
const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

/**
 * Reads a JS expression from `i` (just after an opening "{" or "${") up to its closing "}", collecting every string
 * literal and every static part of a template literal, nested ones included. Returns the index after the "}".
 */
function readExpr(src: string, i: number, out: string[]): number {
  let depth = 1;
  while (i < src.length) {
    const c = src[i];
    if (c === "{") depth++;
    else if (c === "}") {
      if (--depth === 0) return i + 1;
    } else if (c === '"' || c === "'") {
      let k = i + 1;
      while (k < src.length && src[k] !== c) k += src[k] === "\\" ? 2 : 1;
      out.push(src.slice(i + 1, k));
      i = k;
    } else if (c === "`") {
      let k = i + 1, part = "";
      while (k < src.length && src[k] !== "`") {
        if (src[k] === "$" && src[k + 1] === "{") {
          out.push(part);
          part = " ";
          k = readExpr(src, k + 2, out);
        } else part += src[k++];
      }
      out.push(part);
      i = k;
    }
    i++;
  }
  return i;
}

/** The string parts of every className attribute: "…", {`…${x ? "…" : ""}…`}, {a ? "…" : "…"}, {fn({ className: "…" })}. */
export function classStrings(src: string): string[] {
  const out: string[] = [];
  const re = /className=/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    const i = m.index + m[0].length;
    if (src[i] === '"') out.push(src.slice(i + 1, src.indexOf('"', i + 1)));
    else if (src[i] === "{") readExpr(src, i + 1, out);
  }
  return out;
}
const tokens = (s: string) => s.split(/\s+/).filter(Boolean).map((t) => t.split(":").pop()!.replace(/^!/, ""));

function scan(): Map<string, number> {
  const hits = new Map<string, number>();
  const add = (k: string) => hits.set(k, (hits.get(k) ?? 0) + 1);
  for (const f of [...files("components"), ...files("app")]) {
    if (f.startsWith("components/ui/")) continue;
    const src = stripComments(fs.readFileSync(path.join(ROOT, f), "utf8"));
    for (const s of classStrings(src))
      for (const t of tokens(s)) {
        if (OWNED.test(t)) add(`${f}|class|${t}`);
        else if (STROKE.test(t)) add(`${f}|stroke|${t}`);
      }
    if (!COLOUR_EXEMPT.includes(f)) for (const c of src.match(COLOUR) ?? []) add(`${f}|colour|${c.toLowerCase()}`);
  }
  return hits;
}

describe("UI primitives guard (docs/UI-RULES.md \"Use the primitives\")", () => {
  const hits = scan();
  const allowed = new Map(ALLOW.map((a) => [`${a.file}|${a.kind}|${a.token}`, a]));

  it("every allow-list entry has a reason", () => {
    for (const a of ALLOW) expect(a.reason.length, `${a.file} ${a.token}`).toBeGreaterThan(10);
  });

  it("no TSX outside components/ui/ writes a primitive's class, a stroke utility or a hard-coded colour", () => {
    const bad: string[] = [];
    for (const [k, n] of hits) {
      const a = allowed.get(k);
      if (!a) bad.push(`${k} ×${n}`);
      else if (n > a.count) bad.push(`${k} ×${n} (allowed ${a.count}: ${a.reason})`);
    }
    expect(bad, "use the primitive in components/ui/ (Button, Badge, Tile, Surface …) or, for a real exception, add an ALLOW entry with its reason").toEqual([]);
  });

  it("the allow-list is a ratchet: no stale entries", () => {
    const stale = ALLOW.filter((a) => (hits.get(`${a.file}|${a.kind}|${a.token}`) ?? 0) < a.count).map((a) => `${a.file} ${a.kind} ${a.token}: now ${hits.get(`${a.file}|${a.kind}|${a.token}`) ?? 0}, listed ${a.count}`);
    expect(stale, "lower the count (or drop the entry)").toEqual([]);
  });

  it("the scanner sees className strings in all their forms", () => {
    const src = 'a className="btn x" b className={`seg ${y ? "border" : ""}`} c className={f({ className: "ring-2" })} d className={z ? "tile" : "p-2"}';
    const t = classStrings(src).flatMap(tokens);
    expect(t).toEqual(expect.arrayContaining(["btn", "seg", "border", "ring-2", "tile"]));
    expect(STROKE.test("border-0") || STROKE.test("outline-none") || STROKE.test("border-line")).toBe(false);
    expect(["border", "border-t", "border-b-2", "ring", "ring-1", "outline", "divide-y"].every((x) => STROKE.test(x))).toBe(true);
  });
});

describe("primitives render the classes they own", () => {
  it("Button: variants and sizes map to the .btn classes", () => {
    expect(buttonClass()).toBe("btn");
    expect(buttonClass({ variant: "primary", size: "lg" })).toBe("btn btn-primary btn-lg");
    expect(buttonClass({ variant: "ghost", size: "xs", icon: true, className: "shrink-0" })).toBe("btn btn-ghost btn-xs btn-icon shrink-0");
    expect(renderToStaticMarkup(h(Button, { size: "sm", disabled: true }, "Retry"))).toBe('<button class="btn btn-sm" disabled="">Retry</button>');
    expect(renderToStaticMarkup(h(ButtonLink, { href: "https://example.org", variant: "ghost", target: "_blank" }, "x"))).toBe('<a href="https://example.org" class="btn btn-ghost" target="_blank">x</a>');
  });
  it("Fab, ToggleChip, TextArea (Feedback)", () => {
    expect(renderToStaticMarkup(h(Fab, { "aria-label": "Send feedback" }, "Feedback"))).toBe('<button type="button" class="btn btn-primary btn-lg fab" aria-label="Send feedback">Feedback</button>');
    expect(renderToStaticMarkup(h(ToggleChip, { pressed: true }, "Bug"))).toBe('<button type="button" class="chip chip-toggle" aria-pressed="true">Bug</button>');
    expect(renderToStaticMarkup(h(TextArea, { invalid: true, rows: 3 }))).toBe('<textarea class="field field-area" aria-invalid="true" rows="3"></textarea>');
  });
  it("Badge, Tile, LevelBox, Segmented", () => {
    expect(renderToStaticMarkup(h(Badge, { level: "watch" }, "stale"))).toBe('<span class="badge" data-level="watch">stale</span>');
    expect(renderToStaticMarkup(h(Badge, null, "soon"))).toBe('<span class="badge">soon</span>');
    expect(renderToStaticMarkup(h(Tile, { label: "Size", value: "$1", sub: "x" }))).toBe('<div class="tile"><div class="k">Size</div><div class="v num">$1</div><div class="s">x</div></div>');
    expect(renderToStaticMarkup(h(LevelBox, { level: "danger", className: "p-2" }))).toBe('<div class="lvl-box p-2" data-level="danger"></div>');
    const seg = renderToStaticMarkup(h(Segmented<string>, { mode: "tabs", label: "Market", value: "SOL", options: [{ value: "SOL", label: "SOL" }, { value: "BTC", label: "BTC" }] }));
    expect(seg).toBe('<div class="seg" role="tablist" aria-label="Market"><button role="tab" aria-selected="true">SOL</button><button role="tab" aria-selected="false">BTC</button></div>');
  });
});

describe("modal shells keep focus inside and return it", () => {
  const src = fs.readFileSync(path.join(ROOT, "components/ui/Sheet.tsx"), "utf8");
  it("every shell (Dialog, Sheet, Drawer) uses the focus hook on its panel; Tab wraps, focus goes back to the opener on close", () => {
    expect(src.match(/useFocusContain\(panel\);/g)).toHaveLength(3);
    expect(src.match(/<div ref=\{panel\} role="dialog" aria-modal="true"/g)).toHaveLength(3);
    expect(src).toContain("else if (!e.shiftKey && at === last) (e.preventDefault(), first.focus());");
    expect(src).toContain("else if (e.shiftKey && at === first) (e.preventDefault(), last.focus());");
    expect(src).toContain("opener.focus({ preventScroll: true })");
  });
  it("the RPC dialog and both sheets are built on the shells", () => {
    expect(fs.readFileSync(path.join(ROOT, "components/settings/RpcSettings.tsx"), "utf8")).toContain("<Dialog");
    for (const f of ["components/collateral/AddCollateralSheet.tsx", "components/collateral/LendingActionSheet.tsx"]) expect(fs.readFileSync(path.join(ROOT, f), "utf8")).toContain("<Sheet");
  });
});

describe("card surfaces get the spotlight via the primitive", () => {
  const css = fs.readFileSync(path.join(ROOT, "app/globals.css"), "utf8");
  it("Surface renders the card (.wcard) or panel (.card.spot) surface; plain renders none", () => {
    expect(renderToStaticMarkup(h(Surface, { as: "article", className: "rv" }))).toBe('<article class="wcard rv"></article>');
    expect(renderToStaticMarkup(h(Surface, { variant: "panel" }))).toBe('<div class="card spot"></div>');
    expect(renderToStaticMarkup(h(Surface, { variant: "panel", plain: true, className: "flex" }))).toBe('<div class="flex"></div>');
  });
  it("the glow is opacity-only on hover-capable pointers and off under Reduce motion, for both surfaces", () => {
    expect(css).toMatch(/\.wcard::before,\s*\.card\.spot::before \{/);
    expect(css).toMatch(/@media \(hover: hover\) \{\s*\.wcard:hover::before,\s*\.card\.spot:hover::before \{ opacity: 1; \}/);
    expect(css).toMatch(/\[data-motion="reduce"\] \.wcard::before,\s*\[data-motion="reduce"\] \.card\.spot::before \{ display: none; \}/);
  });
  it("the hook is mouse-only, skips under Reduce motion and does one rect read per animation frame", () => {
    const src = fs.readFileSync(path.join(ROOT, "components/ui/Surface.tsx"), "utf8");
    expect(src).toContain('if (e.pointerType !== "mouse" || isReducedMotion()) return;');
    expect(src).toContain("if (raf.current) return;");
    expect(src.match(/getBoundingClientRect\(\)/g)).toHaveLength(1);
    expect(src.match(/style\.setProperty\(/g)).toHaveLength(2);
  });
  it("every card-level surface of the app is a Surface (board card shell, landing, /map, panels)", () => {
    const uses = (f: string) => (fs.readFileSync(path.join(ROOT, f), "utf8").match(/<Surface\b/g) ?? []).length;
    expect(uses("components/card/Card.tsx")).toBe(1);
    expect(uses("components/home/Landing.tsx")).toBe(10); // hero example card, 7 deck cards, role cards, proof cards
    expect(uses("components/map/MapView.tsx")).toBe(3); // chart card, cluster / lending cards, error card
    expect(uses("components/map/HeroMap.tsx")).toBe(1);
    expect(uses("components/watchlist/WatchlistPanel.tsx")).toBe(1);
  });
});
