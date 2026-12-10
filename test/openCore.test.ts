// The open core boundary (packages/core = @kroklabs/core, MIT, mirrored to a public repo): it never imports the app,
// makes no network call, reads no environment variable and names none of our infrastructure; every package it imports
// is one of its declared dependencies; the app reaches it only as `@kroklabs/core/<path>`.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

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
});
