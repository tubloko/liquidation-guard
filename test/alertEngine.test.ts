// In-tab alerts are checked for every scope at once, headless (review 2026-12-08, blocker): the all-wallets alert
// keeps running while one wallet is selected, changing the selection never re-fires, and no card is needed.
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { AlertEngine, ALL_SCOPE, buildScopes, type AlertSetting } from "@/lib/alerts/engine";
import { syntheticKey } from "./synthetic";

const A = syntheticKey("jupiter/wallet-04");
const B = syntheticKey("jupiter/wallet-01");
type R = { id: string; label: string; distance: number | null; owner: string };
const row = (owner: string, n: string, distance: number | null): R => ({ id: `${owner}|${n}`, label: n, distance, owner });
const ON: AlertSetting = { on: true, pct: 10 };
const OFF: AlertSetting = { on: false, pct: 10 };
const scopes = (rows: R[], settings: Record<string, AlertSetting>) => buildScopes(rows, [A, B], (r) => r.owner, (k) => settings[k] ?? OFF);
const fired = (out: ReturnType<AlertEngine["step"]>) => out.flatMap((s) => s.events.map((e) => `${s.key === ALL_SCOPE ? "all" : s.key === A ? "A" : "B"}:${e.kind}:${e.label}`));

describe("alert engine", () => {
  it("builds the all-wallets scope and one scope per wallet from the same rows", () => {
    const s = scopes([row(A, "a1", 0.3), row(B, "b1", 0.3), row(B, "b2", 0.2)], { [ALL_SCOPE]: ON });
    expect(s.map((x) => [x.key, x.items.length, x.setting.on])).toEqual([[ALL_SCOPE, 3, true], [A, 1, false], [B, 2, false]]);
  });

  it("wallet A is selected, wallet B crosses: the all-wallets alert still fires", () => {
    // The selection is not an input of the engine at all: the cockpit passes every wallet's rows on every refresh.
    const e = new AlertEngine();
    const settings = { [ALL_SCOPE]: ON, [A]: ON };
    expect(fired(e.step(scopes([row(A, "a1", 0.3), row(B, "b1", 0.3)], settings)))).toEqual([]);
    expect(fired(e.step(scopes([row(A, "a1", 0.3), row(B, "b1", 0.08)], settings)))).toEqual(["all:below:b1"]);
    // and B's own alert fires too when it is on, in addition
    const e2 = new AlertEngine();
    const both = { [ALL_SCOPE]: ON, [B]: { on: true, pct: 15 } };
    e2.step(scopes([row(A, "a1", 0.3), row(B, "b1", 0.3)], both));
    expect(fired(e2.step(scopes([row(A, "a1", 0.3), row(B, "b1", 0.12)], both)))).toEqual(["B:below:b1"]);
    expect(fired(e2.step(scopes([row(A, "a1", 0.3), row(B, "b1", 0.08)], both)))).toEqual(["all:below:b1"]);
  });

  it("all -> A -> all does not alert again for positions that were already below", () => {
    const e = new AlertEngine();
    const settings = { [ALL_SCOPE]: ON };
    const rows = [row(A, "a1", 0.07), row(B, "b1", 0.06)];
    expect(fired(e.step(scopes(rows, settings)))).toEqual(["all:below:a1", "all:below:b1"]);
    // the user selects wallet A, looks around, selects all again: many refreshes, same rows, no new event
    for (let i = 0; i < 5; i++) expect(fired(e.step(scopes(rows, settings)))).toEqual([]);
    expect(e.below(ALL_SCOPE).sort()).toEqual(rows.map((r) => r.id).sort());
    // switching wallet A's own alert on later alerts once for A's position, and never touches the all scope's memory
    const withA = { [ALL_SCOPE]: ON, [A]: ON };
    expect(fired(e.step(scopes(rows, withA)))).toEqual(["A:below:a1"]);
    expect(fired(e.step(scopes(rows, withA)))).toEqual([]);
    expect(fired(e.step(scopes(rows, settings)))).toEqual([]); // A off again
  });

  it("a refresh with no rows (wallets loading, failed read) keeps the memory: no re-alert when rows come back", () => {
    let clock = 0;
    const e = new AlertEngine(() => clock);
    const settings = { [ALL_SCOPE]: ON };
    const rows = [row(A, "a1", 0.07)];
    expect(fired(e.step(scopes(rows, settings)))).toEqual(["all:below:a1"]);
    expect(fired(e.step(scopes([], settings)))).toEqual([]);
    expect(fired(e.step(scopes(rows, settings)))).toEqual([]);
    // unknown distance keeps the state too; a real recovery re-arms
    expect(fired(e.step(scopes([row(A, "a1", null)], settings)))).toEqual([]);
    expect(fired(e.step(scopes([row(A, "a1", 0.2)], settings)))).toEqual(["all:recovered:a1"]);
    // the same tier again waits for the 30-min cool-down after the last alert (tiers.ts), then fires
    expect(fired(e.step(scopes([row(A, "a1", 0.06)], settings)))).toEqual([]);
    clock += 31 * 60_000;
    expect(fired(e.step(scopes([row(A, "a1", 0.06)], settings)))).toEqual(["all:below:a1"]);
  });

  it("a new threshold re-evaluates that scope from scratch; switching off forgets it", () => {
    const e = new AlertEngine();
    const rows = [row(A, "a1", 0.12)];
    expect(fired(e.step(scopes(rows, { [ALL_SCOPE]: ON })))).toEqual([]);
    expect(fired(e.step(scopes(rows, { [ALL_SCOPE]: { on: true, pct: 15 } })))).toEqual(["all:below:a1"]);
    expect(fired(e.step(scopes(rows, { [ALL_SCOPE]: { on: true, pct: 15 } })))).toEqual([]);
    e.step(scopes(rows, {}));
    expect(e.below(ALL_SCOPE)).toEqual([]);
    expect(fired(e.step(scopes(rows, { [ALL_SCOPE]: { on: true, pct: 15 } })))).toEqual(["all:below:a1"]);
  });
});

describe("alert wiring", () => {
  const read = (f: string) => fs.readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
  it("the check lives in the cockpit, outside the board; cards are only UI", () => {
    const cockpit = read("components/cockpit/Cockpit.tsx");
    // outside the board and outside the phone view switch: tab alerts run in both views
    expect(cockpit).toMatch(/<AlertRunner rows=\{alertRows\} wallets=\{addresses\} \/>\s*\{!showPhone && \(\s*<>\s*<BoardProvider/);
    // every wallet's rows, not the selected wallet's
    expect(cockpit).toMatch(/const alertRows = useMemo<AlertRow\[\]>\(\s*\(\) => \[\s*\.\.\.all\.rows\.map/);
    // and every wallet's borrow positions (lib/lending/rows.ts lendingWatched), not the selected wallet's
    expect(cockpit).toMatch(/\.\.\.lendAll\.map\(\(r\) => \(\{ \.\.\.lendingWatched\(r\)/);
    for (const f of ["components/cards/AlertsCard.tsx", "components/cards/WalletsCard.tsx", "components/alerts/InTabAlerts.tsx"]) expect(read(f)).not.toMatch(/detectCrossings|AlertEngine|new Notification/);
    expect(read("components/alerts/AlertRunner.tsx")).toMatch(/buildScopes\(rows, wallets/);
  });
  it("the Alerts card always shows the all-wallets alert", () => {
    expect(read("components/cards/AlertsCard.tsx")).toMatch(/<InTabAlerts bare address=\{ALL_SCOPE\}/);
  });
});
