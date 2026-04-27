import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadDocentConfig } from "../src/docent-json.ts";

function withTempDir(fn: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "docent-test-"));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("loadDocentConfig", () => {
  it("returns null apis when no docent.json exists", () => {
    withTempDir((dir) => {
      const result = loadDocentConfig(["a", "b"], dir);
      assert.equal(result.apis, null);
      assert.equal(result.path, null);
      assert.deepEqual(result.unknown, []);
    });
  });

  it("filters in-scope to known slugs", () => {
    withTempDir((dir) => {
      writeFileSync(
        join(dir, "docent.json"),
        JSON.stringify({ apis: ["a", "ghost"] }),
      );
      const result = loadDocentConfig(["a", "b"], dir);
      assert.deepEqual(result.apis, ["a"]);
      assert.deepEqual(result.unknown, ["ghost"]);
    });
  });

  it("rejects malformed JSON", () => {
    withTempDir((dir) => {
      writeFileSync(join(dir, "docent.json"), "{ not json }");
      assert.throws(() => loadDocentConfig(["a"], dir), /Could not parse/);
    });
  });

  it("rejects when apis is not an array", () => {
    withTempDir((dir) => {
      writeFileSync(join(dir, "docent.json"), JSON.stringify({ apis: "a" }));
      assert.throws(() => loadDocentConfig(["a"], dir), /apis.*array/);
    });
  });

  it("rejects when apis contains non-strings", () => {
    withTempDir((dir) => {
      writeFileSync(
        join(dir, "docent.json"),
        JSON.stringify({ apis: ["a", 1] }),
      );
      assert.throws(() => loadDocentConfig(["a"], dir), /must be a string/);
    });
  });
});
