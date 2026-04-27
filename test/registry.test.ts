import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { validateRegistry, RegistryError } from "../src/registry.ts";

const here = dirname(fileURLToPath(import.meta.url));

describe("validateRegistry", () => {
  it("accepts the shipped registry.json", () => {
    const raw = JSON.parse(
      readFileSync(resolve(here, "..", "registry.json"), "utf8"),
    );
    const reg = validateRegistry(raw);
    assert.ok(reg.anthropic);
    assert.ok(reg["trigger-dev"]);
    assert.ok(reg["fal-ai"]);
    assert.ok(reg.exa);
    assert.ok(reg.exa.approved_domains.includes("docs.exa.ai"));
  });

  it("rejects a non-object top level", () => {
    assert.throws(() => validateRegistry([1, 2, 3]), RegistryError);
    assert.throws(() => validateRegistry("nope"), RegistryError);
  });

  it("rejects entries with missing fields", () => {
    assert.throws(
      () => validateRegistry({ anthropic: { name: "x" } }),
      /missing required key/,
    );
  });

  it("rejects non-https llms_txt_url", () => {
    assert.throws(
      () =>
        validateRegistry({
          x: {
            name: "x",
            description: "d",
            llms_txt_url: "http://insecure.example/llms.txt",
            approved_domains: ["x.example"],
            source_type: "llms-txt",
            tier: "official",
            homepage: "https://x.example",
          },
        }),
      /https URL/,
    );
  });

  it("rejects empty approved_domains", () => {
    assert.throws(
      () =>
        validateRegistry({
          x: {
            name: "x",
            description: "d",
            llms_txt_url: "https://x.example/llms.txt",
            approved_domains: [],
            source_type: "llms-txt",
            tier: "official",
            homepage: "https://x.example",
          },
        }),
      /approved_domains/,
    );
  });

  it("rejects bad slug shapes", () => {
    assert.throws(
      () =>
        validateRegistry({
          "Has Spaces": {
            name: "x",
            description: "d",
            llms_txt_url: "https://x.example/llms.txt",
            approved_domains: ["x.example"],
            source_type: "llms-txt",
            tier: "official",
            homepage: "https://x.example",
          },
        }),
      /lowercase letters, digits, and hyphens/,
    );
  });
});
