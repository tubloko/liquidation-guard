// The public data repo's workflow (ops/kroklabs-data/, copied there at the release) must stay the same job as this
// repo's snapshot.yml, never run a fork's code with secrets, and this repo's copies must switch off once it is private.
import fs from "node:fs";
import { describe, expect, it } from "vitest";

const read = (f: string) => fs.readFileSync(f, "utf8");
const tpl = read("ops/kroklabs-data/.github/workflows/snapshot.yml");
const app = read(".github/workflows/snapshot.yml");

describe("data repo workflow template", () => {
  it("runs the same collectors and the same address check as this repo's snapshot.yml", () => {
    for (const s of ["scripts/snapshot.ts", "scripts/lending-snapshot.ts", "--if-older-than 170", "[1-9A-HJ-NP-Za-km-z]{32,}", "group: snapshot"]) {
      expect(app, s).toContain(s);
      expect(tpl, s).toContain(s);
    }
  });
  it("is dispatch-only (no fork PR code with secrets) and never keeps the deploy key in the checkout", () => {
    const on = tpl.slice(tpl.indexOf("\non:\n"), tpl.indexOf("\npermissions:"));
    expect(on).toContain("workflow_dispatch:");
    expect(on).not.toMatch(/pull_request|issue_comment|workflow_run|push:/);
    expect(tpl).toMatch(/ssh-key: \$\{\{ secrets\.APP_DEPLOY_KEY \}\}\n\s+persist-credentials: false/);
  });
  it("this repo's snapshot, lending and alerts jobs are skipped once the repo is private", () => {
    for (const f of ["snapshot.yml", "lending.yml", "alerts.yml"]) expect(read(`.github/workflows/${f}`), f).toContain("github.event.repository.private != true");
  });
});
