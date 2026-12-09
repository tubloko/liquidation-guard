// UI copy rules (docs/UI-RULES.md), the checkable part: banned phrases and sentence length in visible text.
// Scans JSX text and string literals in components/ and app/ (not app/api). Long-form pages (Method, Privacy) are exempt
// from the length limit; legal consent text may name its data processor. ALLOWED_LONG is a ratchet: existing long
// sentences that are safety or consent text. Do not add to it to make a new sentence pass; shorten the sentence.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MAX_WORDS = 20;
const LONG_FORM = ["app/method/", "app/privacy/"];
const MAY_NAME_INFRA = ["app/privacy/", "components/waitlist/ProAlertsWaitlist.tsx"];

const BANNED: [RegExp, string][] = [
  [/nothing was guessed/i, "AI tell"],
  [/retries on its own/i, "say \"Retrying.\""],
  [/\bsimply\b/i, "AI tell"],
  [/\bin short\b/i, "AI tell"],
  [/\bseamless(ly)?\b/i, "AI tell"],
  [/\b(github|vercel|qstash|upstash|redis)\b/i, "do not name our infrastructure in the UI"],
  [/\bwiped out\b/i, "use \"Liquidated\""],
  // "burn per hour" is not banned: screen-reader text (sr-only) spells "Burn / h" out on purpose.
  [/\bwallet groups\b/i, "use \"Wallets\""],
];

// Sentence starts that are allowed to stay longer than MAX_WORDS (safety, consent, page metadata).
const ALLOWED_LONG = [
  "SOL is wrapped in your own wSOL account",
  "This browser blocks local storage",
  "Stored: the Telegram username or e-mail",
  "Abuse protection: a salted hash",
  "Every Jupiter Perps and Phoenix position of a wallet on one screen",
  "Where every open Jupiter Perps SOL position",
];

function files(dir: string): string[] {
  const out: string[] = [];
  for (const name of fs.readdirSync(path.join(ROOT, dir))) {
    const rel = path.join(dir, name);
    if (rel.startsWith("app/api")) continue;
    if (fs.statSync(path.join(ROOT, rel)).isDirectory()) out.push(...files(rel));
    else if (rel.endsWith(".tsx")) out.push(rel);
  }
  return out;
}

const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
const stripUrls = (s: string) => s.replace(/https?:\/\/\S+/g, "").replace(/\b[\w-]+\.(app|com|io|xyz|trade|ag)\b\S*/g, "");

/** Visible-text candidates: JSX text nodes and string literals that read like prose. */
function texts(src: string): string[] {
  const code = stripComments(src);
  const jsx = [...code.matchAll(/>([^<>{}]+)</g)].map((m) => m[1]);
  const lits = [...code.matchAll(/(["'`])((?:(?!\1)[^\\\n]|\\.){12,})\1/g)].map((m) => m[2]).filter((t) => /[a-z]{2,} [a-z]{2,} [a-z]{2,}/i.test(t));
  return [...jsx, ...lits].map((t) => t.replace(/\s+/g, " ").trim()).filter((t) => /[a-z]{3}/i.test(t));
}

const words = (s: string) => s.split(/\s+/).filter((w) => /[a-z]/i.test(w)).length;

describe("UI copy rules (docs/UI-RULES.md)", () => {
  const all = [...files("components"), ...files("app")];

  it("finds the UI sources", () => {
    expect(all.length).toBeGreaterThan(30);
  });

  it("uses no banned phrases in visible text", () => {
    const hits: string[] = [];
    for (const f of all) {
      for (const t of texts(fs.readFileSync(path.join(ROOT, f), "utf8"))) {
        const visible = stripUrls(t);
        for (const [re, why] of BANNED) {
          if (re === BANNED[5][0] && MAY_NAME_INFRA.some((p) => f.startsWith(p))) continue;
          if (re.test(visible)) hits.push(`${f}: "${t.slice(0, 80)}" (${why})`);
        }
      }
    }
    expect(hits).toEqual([]);
  });

  it(`keeps UI sentences at ${MAX_WORDS} words or fewer (Method and Privacy pages exempt)`, () => {
    const long: string[] = [];
    for (const f of all) {
      if (LONG_FORM.some((p) => f.startsWith(p))) continue;
      for (const t of texts(fs.readFileSync(path.join(ROOT, f), "utf8"))) {
        for (const s of t.split(/(?<=[.?!])\s+/)) {
          if (words(s) > MAX_WORDS && !ALLOWED_LONG.some((a) => s.startsWith(a))) long.push(`${f} (${words(s)} words): ${s.slice(0, 90)}`);
        }
      }
    }
    expect(long).toEqual([]);
  });
});
