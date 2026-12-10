// /liquidations/speed (lib/speed/data.ts, components/speed/SpeedParts.tsx): data integrity, the page's own copy rules
// (lib/ is outside test/uiCopy.test.ts), privacy of the published measurements, and the page render.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { COULD_NOT_VERIFY, HEADLINES, MEASUREMENTS, NOT_MEASURED, SPEED_AS_OF, VENUES } from "@/lib/speed/data";
import { LIQ_VENUES } from "@/lib/liqHistory/types";
import LiquidationSpeedPage, { metadata } from "@/app/liquidations/speed/page";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), "utf8");
const SOURCES = ["lib/speed/data.ts", "components/speed/SpeedParts.tsx", "app/liquidations/speed/page.tsx"];

/** Every visible string of the data file. */
function strings(): string[] {
  const out: string[] = [NOT_MEASURED, ...COULD_NOT_VERIFY];
  for (const v of VENUES) {
    out.push(v.name, v.meta, ...(v.lead ? [v.lead] : []));
    if (v.split) out.push(v.split.of, v.split.after);
    for (const s of v.stats) out.push(s.label, s.value, s.sub);
  }
  for (const x of HEADLINES) out.push(x.name, x.value, x.sub);
  for (const m of MEASUREMENTS) out.push(m.title, m.window, m.sample, ...m.method);
  return out;
}

describe("liquidation speed data", () => {
  const ids = new Set(MEASUREMENTS.map((m) => m.id));
  const used = [...HEADLINES.map((x) => x.m), ...VENUES.flatMap((v) => [...(v.split ? [v.split.m] : []), ...(v.leadM ? [v.leadM] : []), ...v.stats.map((s) => s.m)]), "slot"];

  it("every number names a measurement, and every measurement is used", () => {
    expect(ids.size).toBe(MEASUREMENTS.length);
    for (const m of used) expect(ids.has(m as never), m).toBe(true);
    for (const m of ids) expect(used, m).toContain(m);
    for (const v of VENUES) if (v.lead) expect(v.leadM, `${v.id} lead`).toBeDefined();
  });

  it("shows only venues the site covers", () => {
    const covered = new Set<string>(LIQ_VENUES.map((v) => (v === "jupiter" ? "jupiter-perps" : v)));
    for (const v of VENUES) expect(covered.has(v.id), v.id).toBe(true);
    for (const x of HEADLINES) expect(covered.has(x.venue), x.venue).toBe(true);
  });

  it("measurement dates are real days on or before the page date", () => {
    for (const m of MEASUREMENTS) {
      expect(m.measured).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(new Date(`${m.measured}T00:00:00Z`).toISOString().slice(0, 10)).toBe(m.measured);
      expect(m.measured <= SPEED_AS_OF, m.id).toBe(true);
      expect(m.method.length).toBeGreaterThan(0);
    }
  });

  it("splits sum to the whole and are ordered fastest first", () => {
    const order = ["same", "one", "more", "na"];
    for (const v of VENUES) {
      if (!v.split) continue;
      const sum = v.split.parts.reduce((s, p) => s + p.share, 0);
      expect(Math.abs(sum - 1), v.id).toBeLessThanOrEqual(0.0005);
      expect(v.split.parts.map((p) => order.indexOf(p.cls))).toEqual([...v.split.parts.map((p) => order.indexOf(p.cls))].sort());
    }
  });

  it("each headline is the same-slot part of its venue's split", () => {
    for (const x of HEADLINES) {
      const v = VENUES.find((y) => y.id === x.venue)!;
      const same = v.split!.parts.find((p) => p.cls === "same")!;
      expect(x.value).toBe(`${(same.share * 100).toFixed(1)}%`);
      expect(x.m).toBe(v.split!.m);
    }
  });

  it("says a number once per venue: the lead repeats no stat or split figure", () => {
    const nums = (s: string) => s.match(/\d[\d.,]*%?/g) ?? [];
    for (const v of VENUES) {
      if (!v.lead) continue;
      const shown = new Set([...v.stats.flatMap((s) => nums(s.value)), ...(v.split?.parts.map((p) => `${(p.share * 100).toFixed(1)}%`) ?? [])]);
      for (const n of nums(v.lead)) expect(shown.has(n), `${v.id}: ${n}`).toBe(false);
    }
  });

  it("keeps sentences at 20 words or fewer outside the method list, and no AI tells", () => {
    const words = (s: string) => s.split(/\s+/).filter((w) => /[a-z]/i.test(w)).length;
    const method = new Set(MEASUREMENTS.flatMap((m) => [m.sample, ...m.method]));
    for (const t of strings()) {
      expect(t).not.toMatch(/\b(simply|in short|seamless(ly)?|just|nothing was guessed)\b/i);
      if (method.has(t)) continue;
      for (const s of t.split(/(?<=[.?!])\s+/)) expect(words(s), s).toBeLessThanOrEqual(20);
    }
  });

  it("publishes observations only: no address, signature, tool or infrastructure name", () => {
    const BANNED = /\b(keeper|our bot|our (?:own )?(?:wallet|attempt|tr(?:y|ies)|send)|we (?:ran|sent|tried|lost)|helius|orbitflare|yellowstone|quicknode|jetstream|krok-vps|vps|grpc|geyser|shredstream)\b/i;
    const BASE58 = /[1-9A-HJ-NP-Za-km-z]{32,}/;
    for (const t of strings()) {
      expect(t, t).not.toMatch(BANNED);
      expect(t, t).not.toMatch(BASE58);
    }
    for (const f of SOURCES) {
      const src = read(f);
      expect(src, f).not.toMatch(BANNED);
      expect(src, f).not.toMatch(BASE58);
    }
  });
});

describe("liquidation speed page", () => {
  const html = renderToStaticMarkup(h(LiquidationSpeedPage));

  it("renders every venue, figure and measurement", () => {
    for (const v of VENUES) {
      expect(html).toContain(`id="${v.id}"`);
      for (const s of v.stats) expect(html).toContain(s.value.replace("&", "&amp;"));
    }
    for (const m of MEASUREMENTS) expect(html).toContain(`id="m-${m.id}"`);
    expect(html.match(/data-testid="speed-headline"/g)).toHaveLength(HEADLINES.length);
    expect(html.match(/data-testid="speed-split"/g)).toHaveLength(VENUES.filter((v) => v.split).length);
  });

  it("has canonical-ready metadata and is linked from Method and the footer", () => {
    expect(metadata.alternates?.canonical).toBe("/liquidations/speed");
    expect(String(metadata.title)).toBe("How fast liquidations happen");
    expect((metadata.description ?? "").length).toBeLessThanOrEqual(160);
    expect(read("app/method/page.tsx")).toContain('href="/liquidations/speed"');
    expect(read("app/layout.tsx")).toContain('href="/liquidations/speed"');
  });
});
