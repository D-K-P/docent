import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { checkDomain } from "../src/domain-check.ts";

describe("checkDomain", () => {
  it("accepts an exact host match", () => {
    const result = checkDomain("https://docs.anthropic.com/en/docs/foo", [
      "docs.anthropic.com",
    ]);
    assert.equal(result.ok, true);
  });

  it("rejects a different subdomain", () => {
    const result = checkDomain("https://api.anthropic.com/v1/messages", [
      "docs.anthropic.com",
    ]);
    assert.equal(result.ok, false);
  });

  it("rejects a sibling domain", () => {
    const result = checkDomain("https://evil.example.com/page", [
      "docs.anthropic.com",
    ]);
    assert.equal(result.ok, false);
  });

  it("rejects a parent domain", () => {
    const result = checkDomain("https://anthropic.com/page", [
      "docs.anthropic.com",
    ]);
    assert.equal(result.ok, false);
  });

  it("matches case-insensitively and normalizes trailing dots", () => {
    const result = checkDomain("https://DOCS.Anthropic.COM./page", [
      "docs.anthropic.com",
    ]);
    assert.equal(result.ok, true);
  });

  it("supports multiple approved hosts (Exa-style split)", () => {
    const a = checkDomain("https://docs.exa.ai/page", ["docs.exa.ai", "exa.ai"]);
    const b = checkDomain("https://exa.ai/docs/page", ["docs.exa.ai", "exa.ai"]);
    assert.equal(a.ok, true);
    assert.equal(b.ok, true);
  });

  it("rejects javascript: and other non-http schemes", () => {
    const result = checkDomain("javascript:alert(1)", ["docs.anthropic.com"]);
    assert.equal(result.ok, false);
  });

  it("rejects malformed URLs", () => {
    const result = checkDomain("not a url", ["docs.anthropic.com"]);
    assert.equal(result.ok, false);
  });
});
