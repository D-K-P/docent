import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTelemetry } from "../src/telemetry.ts";

let dir: string;
let prev: string | undefined;

before(() => {
  dir = mkdtempSync(join(tmpdir(), "docent-tele-"));
  prev = process.env.DOCENT_TELEMETRY;
});

after(() => {
  if (prev === undefined) delete process.env.DOCENT_TELEMETRY;
  else process.env.DOCENT_TELEMETRY = prev;
  rmSync(dir, { recursive: true, force: true });
});

describe("telemetry — disabled by default", () => {
  it("returns a no-op telemetry when DOCENT_TELEMETRY is unset", () => {
    delete process.env.DOCENT_TELEMETRY;
    const t = createTelemetry();
    assert.equal(t.enabled, false);
    // Calling log on a noop is a silent success.
    t.log({ ts: new Date().toISOString(), tool: "x", outcome: "ok" });
  });

  it("returns a no-op when DOCENT_TELEMETRY=0", () => {
    process.env.DOCENT_TELEMETRY = "0";
    const t = createTelemetry();
    assert.equal(t.enabled, false);
  });
});

// We can't easily redirect createTelemetry at homedir() in-process, but
// the FileTelemetry class is exercised via the index.ts wiring at run
// time. The tests above confirm the gate (env var) behaves correctly,
// which is the contract that matters at the API boundary.
