import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadDocentConfig, resolveScope } from "../src/docent-json.ts";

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
      const result = loadDocentConfig(dir);
      assert.equal(result.rawApis, null);
      assert.equal(result.path, null);
      assert.equal(result.extendsPath, null);
    });
  });

  it("returns the raw apis list (filtering happens in resolveScope)", () => {
    withTempDir((dir) => {
      writeFileSync(
        join(dir, "docent.json"),
        JSON.stringify({ apis: ["a", "ghost"] }),
      );
      const result = loadDocentConfig(dir);
      assert.deepEqual(result.rawApis, ["a", "ghost"]);
      assert.equal(result.extendsPath, null);
    });
  });

  it("rejects malformed JSON", () => {
    withTempDir((dir) => {
      writeFileSync(join(dir, "docent.json"), "{ not json }");
      assert.throws(() => loadDocentConfig(dir), /Could not parse/);
    });
  });

  it("rejects when apis is not an array", () => {
    withTempDir((dir) => {
      writeFileSync(join(dir, "docent.json"), JSON.stringify({ apis: "a" }));
      assert.throws(() => loadDocentConfig(dir), /apis.*array/);
    });
  });

  it("rejects when apis contains non-strings", () => {
    withTempDir((dir) => {
      writeFileSync(
        join(dir, "docent.json"),
        JSON.stringify({ apis: ["a", 1] }),
      );
      assert.throws(() => loadDocentConfig(dir), /must be a string/);
    });
  });

  it("resolves the extends path relative to docent.json", () => {
    withTempDir((dir) => {
      writeFileSync(join(dir, "local.json"), JSON.stringify({}));
      writeFileSync(
        join(dir, "docent.json"),
        JSON.stringify({ apis: ["a"], extends: "./local.json" }),
      );
      const result = loadDocentConfig(dir);
      assert.equal(result.extendsPath, join(dir, "local.json"));
    });
  });

  it("rejects extends pointing at a missing file", () => {
    withTempDir((dir) => {
      writeFileSync(
        join(dir, "docent.json"),
        JSON.stringify({ extends: "./nope.json" }),
      );
      assert.throws(() => loadDocentConfig(dir), /does not exist/);
    });
  });

  it("rejects non-string extends", () => {
    withTempDir((dir) => {
      writeFileSync(
        join(dir, "docent.json"),
        JSON.stringify({ extends: 42 }),
      );
      assert.throws(() => loadDocentConfig(dir), /must be a non-empty string/);
    });
  });

  it("rejects an extends path that escapes the project root", () => {
    withTempDir((dir) => {
      writeFileSync(
        join(dir, "docent.json"),
        JSON.stringify({ extends: "../../etc/passwd" }),
      );
      assert.throws(
        () => loadDocentConfig(dir),
        /escapes the project root/,
      );
    });
  });

  it("rejects an absolute extends path", () => {
    withTempDir((dir) => {
      writeFileSync(
        join(dir, "docent.json"),
        JSON.stringify({ extends: "/etc/passwd" }),
      );
      assert.throws(
        () => loadDocentConfig(dir),
        /must be a relative path/,
      );
    });
  });
});

describe("resolveScope", () => {
  it("returns null apis when rawApis is null (no filter)", () => {
    const r = resolveScope(null, ["a", "b"]);
    assert.equal(r.apis, null);
    assert.deepEqual(r.unknown, []);
  });

  it("filters known slugs and surfaces unknowns", () => {
    const r = resolveScope(["a", "ghost", "b"], ["a", "b"]);
    assert.deepEqual(r.apis, ["a", "b"]);
    assert.deepEqual(r.unknown, ["ghost"]);
  });
});
