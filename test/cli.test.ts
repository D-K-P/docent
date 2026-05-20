import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { execAdd, execRemove, execList, execHelp } from "../src/cli.ts";
import type { Registry } from "../src/registry.ts";

const registry: Registry = {
  acme: {
    name: "Acme",
    description: "x",
    llms_txt_url: "https://x.example/llms.txt",
    approved_domains: ["x.example"],
    source_type: "llms-txt",
    tier: "official",
    homepage: "https://x.example",
  },
  beta: {
    name: "Beta",
    description: "y",
    llms_txt_url: "https://y.example/llms.txt",
    approved_domains: ["y.example"],
    source_type: "llms-txt",
    tier: "official",
    homepage: "https://y.example",
  },
};

let cwd: string;

before(() => {
  cwd = mkdtempSync(join(tmpdir(), "docent-cli-"));
});

after(() => {
  rmSync(cwd, { recursive: true, force: true });
});

describe("cli — execAdd", () => {
  it("creates docent.json with the slug when none exists", () => {
    const result = execAdd("acme", registry, cwd);
    assert.equal(result.ok, true);
    const written = JSON.parse(readFileSync(resolve(cwd, "docent.json"), "utf8"));
    assert.deepEqual(written, { apis: ["acme"] });
  });

  it("appends and sorts when adding a second slug", () => {
    execAdd("acme", registry, cwd);
    const result = execAdd("beta", registry, cwd);
    assert.equal(result.ok, true);
    const written = JSON.parse(readFileSync(resolve(cwd, "docent.json"), "utf8"));
    assert.deepEqual(written, { apis: ["acme", "beta"] });
  });

  it("is idempotent on duplicate add", () => {
    execAdd("acme", registry, cwd);
    const result = execAdd("acme", registry, cwd);
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.match(result.stdout, /already in/);
    }
  });

  it("rejects an unknown slug with code 1", () => {
    const result = execAdd("ghost", registry, cwd);
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.code, 1);
      assert.match(result.stderr, /Unknown slug "ghost"/);
    }
  });

  it("rejects prototype-chain keys like 'constructor'", () => {
    // `slug in registry` would return true for inherited keys; we use
    // Object.hasOwn so the check is honest.
    const result = execAdd("constructor", registry, cwd);
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.match(result.stderr, /Unknown slug "constructor"/);
    }
  });

  it("rejects '__proto__' the same way", () => {
    const result = execAdd("__proto__", registry, cwd);
    assert.equal(result.ok, false);
  });
});

describe("cli — execRemove", () => {
  it("removes a slug from an existing config", () => {
    writeFileSync(resolve(cwd, "docent.json"), JSON.stringify({ apis: ["acme", "beta"] }));
    const result = execRemove("acme", cwd);
    assert.equal(result.ok, true);
    const written = JSON.parse(readFileSync(resolve(cwd, "docent.json"), "utf8"));
    assert.deepEqual(written, { apis: ["beta"] });
  });

  it("is a no-op when docent.json doesn't exist", () => {
    rmSync(resolve(cwd, "docent.json"), { force: true });
    const result = execRemove("acme", cwd);
    assert.equal(result.ok, true);
    if (result.ok) assert.match(result.stdout, /nothing to remove/);
  });

  it("is a no-op when slug isn't in the config", () => {
    writeFileSync(resolve(cwd, "docent.json"), JSON.stringify({ apis: ["beta"] }));
    const result = execRemove("acme", cwd);
    assert.equal(result.ok, true);
    if (result.ok) assert.match(result.stdout, /not in/);
  });
});

describe("cli — execList", () => {
  it("marks every slug present when no docent.json exists", () => {
    rmSync(resolve(cwd, "docent.json"), { force: true });
    const result = execList(registry, cwd);
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.match(result.stdout, /every registered source is in scope/);
      assert.match(result.stdout, /acme/);
      assert.match(result.stdout, /beta/);
    }
  });

  it("ticks slugs that appear in docent.json", () => {
    writeFileSync(resolve(cwd, "docent.json"), JSON.stringify({ apis: ["acme"] }));
    const result = execList(registry, cwd);
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.match(result.stdout, /✓ acme/);
      assert.ok(!/✓ beta/.test(result.stdout), "beta should not be ticked");
    }
  });
});

describe("cli — execHelp", () => {
  it("prints usage", () => {
    const result = execHelp();
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.match(result.stdout, /Usage:/);
      assert.match(result.stdout, /docent add <slug>/);
    }
  });
});
