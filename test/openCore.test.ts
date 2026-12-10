// The open core boundary (packages/core = @kroklabs/core, MIT, mirrored to a public repo): it never imports the app,
// makes no network call, reads no environment variable and names none of our infrastructure; every package it imports
// is one of its declared dependencies; the app reaches it only as `@kroklabs/core/<path>`. Nothing in it points at the
// private app repository, our private notes or our decisions, it has no Cyrillic, its `docs/` pointers resolve to its
// own public docs, and the site links the core repository (CORE_REPO_URL), never the app repository.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CORE_REPO_URL, coreDocUrl } from "@/lib/brand/name";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CORE = path.join(ROOT, "packages/core");
const pkg = JSON.parse(fs.readFileSync(path.join(CORE, "package.json"), "utf8")) as {
  name: string; license: string; dependencies: Record<string, string>; devDependencies: Record<string, string>; files: string[];
};

function walk(dir: string, keep: (f: string) => boolean): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name !== "node_modules" && e.name !== "dist") out.push(...walk(p, keep));
    } else if (keep(p)) out.push(p);
  }
  return out;
}
// `from "x"`, `import("x")`, `import "x"`; not `Buffer.from("x")`.
const SPEC = /(?<![.\w])(?:from\s*|import\s*\(\s*|import\s+)["']([^"'\n]+)["']/g;
const specs = (f: string) => [...fs.readFileSync(f, "utf8").matchAll(SPEC)].map((m) => m[1]);
const code = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
const src = walk(path.join(CORE, "src"), (f) => f.endsWith(".ts"));
const tests = walk(path.join(CORE, "test"), (f) => f.endsWith(".ts"));
const rel = (f: string) => path.relative(ROOT, f);

describe("open core boundary", () => {
  it("is the MIT package @kroklabs/core with its own LICENSE and README", () => {
    expect(pkg.name).toBe("@kroklabs/core");
    expect(pkg.license).toBe("MIT");
    expect(fs.readFileSync(path.join(CORE, "LICENSE"), "utf8")).toBe(fs.readFileSync(path.join(ROOT, "LICENSE"), "utf8"));
    expect(pkg.files).toEqual(expect.arrayContaining(["dist", "LICENSE", "README.md"]));
    expect(src.length).toBeGreaterThan(50);
  });

  it("imports only itself (relative, .ts) and its declared dependencies", () => {
    const deps = new Set(Object.keys(pkg.dependencies));
    const testOnly = new Set(["vitest"]);
    const bad: string[] = [];
    for (const f of [...src, ...tests]) {
      for (const s of specs(f)) {
        if (s.startsWith(".")) {
          const target = path.resolve(path.dirname(f), s);
          if (!target.startsWith(CORE + path.sep)) bad.push(`${rel(f)}: ${s} leaves the package`);
          else if (!/\.(ts|json)$/.test(s)) bad.push(`${rel(f)}: ${s} needs its .ts extension (Node ESM after the build)`);
        } else if (s.startsWith("node:")) {
          if (src.includes(f)) bad.push(`${rel(f)}: ${s} (the core runs in browsers too)`);
        } else {
          const name = s.startsWith("@") ? s.split("/").slice(0, 2).join("/") : s.split("/")[0];
          if (!deps.has(name) && !(tests.includes(f) && testOnly.has(name))) bad.push(`${rel(f)}: ${s} is not a dependency`);
        }
      }
    }
    expect(bad).toEqual([]);
  });

  it("makes no network call, reads no environment and names none of our infrastructure", () => {
    const bad: string[] = [];
    for (const f of src) {
      const c = code(fs.readFileSync(f, "utf8"));
      for (const [re, why] of [
        [/\bfetch\s*\(/, "network call"],
        [/\bWebSocket\b/, "network call"],
        [/process\.env/, "environment"],
        [/\b(redis|upstash|qstash|telegram|vercel)\b/i, "our infrastructure"],
        [/kroklabs\.com|liquidation-guard|raw\.githubusercontent/i, "our hosts"],
        [/localStorage|sessionStorage|\bwindow\./, "browser state"],
      ] as const)
        if (re.test(c)) bad.push(`${rel(f)}: ${why}`);
    }
    expect(bad).toEqual([]);
  });

  it("the app reaches the core only through @kroklabs/core/<path>", () => {
    const bad: string[] = [];
    for (const dir of ["app", "components", "lib", "scripts", "test"])
      for (const f of walk(path.join(ROOT, dir), (p) => /\.(ts|tsx|mjs)$/.test(p) && !p.includes(`${path.sep}fixtures${path.sep}`)))
        for (const s of specs(f)) {
          if (s.startsWith("@kroklabs/core") && !/^@kroklabs\/core\/[a-z-]+(\/[A-Za-z0-9-]+)+$/.test(s)) bad.push(`${rel(f)}: ${s}`);
          if (/packages\/core\/src/.test(s)) bad.push(`${rel(f)}: ${s} (import @kroklabs/core/<path>)`);
          const target = s.startsWith(".") ? path.resolve(path.dirname(f), s) : null;
          if (target?.startsWith(path.join(CORE, "src"))) bad.push(`${rel(f)}: ${s} (import @kroklabs/core/<path>)`);
          if (s.startsWith("@kroklabs/core/")) {
            const file = path.join(CORE, "src", s.slice("@kroklabs/core/".length) + ".ts");
            if (!fs.existsSync(file)) bad.push(`${rel(f)}: ${s} has no packages/core/src file`);
          }
        }
    expect(bad).toEqual([]);
  });

  // The app repository becomes private at the release (docs/release-checklist.md stage 6); only the core is public.
  // APP_REPO_LINK: a page of the app repository (github.com/<owner>/liquidation-guard...). APP_REPO also catches any
  // other path of it (raw files, the data branch).
  const APP_REPO_LINK = /github\.com\/[\w.-]+\/liquidation-guard\b/i;
  const APP_REPO = /github\.com\/[\w.-]+\/liquidation-guard\b|tubloko\/liquidation-guard\b/i;

  it("never points at the private app repository or our private notes (every file, comments included)", () => {
    const all = walk(CORE, (f) => /\.(ts|json|md|ya?ml|txt)$/.test(f) || /(^|[\\/])(LICENSE|\.gitignore)$/.test(f));
    const bad: string[] = [];
    for (const f of all) {
      const t = fs.readFileSync(f, "utf8");
      for (const [re, why] of [
        [APP_REPO, "the private app repository"],
        [/\bresearch\/|krok-labs docs|liq-radar\/|keeper-solana/i, "private notes"],
      ] as const)
        if (re.test(t)) bad.push(`${rel(f)}: ${why}`);
    }
    expect(all.length).toBeGreaterThan(80);
    expect(bad).toEqual([]);
  });

  // Comments describe behaviour, not our internal decisions; the public repo is English only.
  it("has no Cyrillic text and no owner / user decision notes (every file, comments included)", () => {
    const all = walk(CORE, (f) => /\.(ts|json|md|ya?ml|txt)$/.test(f));
    const bad: string[] = [];
    for (const f of all) {
      const lines = fs.readFileSync(f, "utf8").split("\n");
      lines.forEach((l, i) => {
        if (/\p{Script=Cyrillic}/u.test(l)) bad.push(`${rel(f)}:${i + 1}: Cyrillic`);
        if (/\b(owner|user)('s)? decisions?\b|«|»/i.test(l)) bad.push(`${rel(f)}:${i + 1}: decision note`);
      });
    }
    expect(bad).toEqual([]);
  });

  it("every docs/<file>.md the core or the site points to is one of the core's public docs", () => {
    const docs = new Set(fs.readdirSync(path.join(CORE, "docs")));
    expect(docs.size).toBeGreaterThan(0);
    const bad: string[] = [];
    for (const f of walk(CORE, (p) => /\.(ts|md)$/.test(p)))
      for (const m of fs.readFileSync(f, "utf8").matchAll(/(?<![\w-])docs\/([\w-]+\.md)\b/g))
        if (!docs.has(m[1])) bad.push(`${rel(f)}: docs/${m[1]}`);
    for (const dir of ["app", "components", "lib"])
      for (const f of walk(path.join(ROOT, dir), (p) => /\.(ts|tsx)$/.test(p)))
        for (const m of fs.readFileSync(f, "utf8").matchAll(/coreDocUrl\(\s*["']([^"']+)["']\s*\)/g))
          if (!docs.has(m[1])) bad.push(`${rel(f)}: coreDocUrl("${m[1]}")`);
    expect(bad).toEqual([]);
  });

  // Links only: the map's data fallback (lib/data/fetchMap.ts, raw.githubusercontent.com/<owner>/liquidation-guard/data)
  // is a fetch, replaced by NEXT_PUBLIC_DATA_BASE_URL in runbook stage 5.
  it("the site links the public core repository, never the app repository", () => {
    expect(CORE_REPO_URL).toMatch(/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/);
    expect(CORE_REPO_URL).not.toMatch(APP_REPO);
    expect(coreDocUrl("gmtrade.md")).toBe(`${CORE_REPO_URL}/blob/main/docs/gmtrade.md`);
    const bad: string[] = [];
    for (const dir of ["app", "components", "lib"])
      for (const f of walk(path.join(ROOT, dir), (p) => /\.(ts|tsx|mjs)$/.test(p)))
        if (APP_REPO_LINK.test(fs.readFileSync(f, "utf8"))) bad.push(rel(f));
    expect(bad).toEqual([]);
  });
});
