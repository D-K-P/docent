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

  it("rejects http:// (downgrade vector — MITM injects content)", () => {
    const result = checkDomain("http://docs.anthropic.com/", ["docs.anthropic.com"]);
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.match(result.reason, /scheme must be https/);
    }
  });

  it("rejects malformed URLs", () => {
    const result = checkDomain("not a url", ["docs.anthropic.com"]);
    assert.equal(result.ok, false);
  });
});

describe("checkDomain — path-scoped entries", () => {
  it("accepts a URL whose host AND path prefix match", () => {
    const result = checkDomain(
      "https://github.com/triggerdotdev/trigger.dev/blob/main/LICENSE",
      [{ host: "github.com", path_prefix: "/triggerdotdev/" }],
    );
    assert.equal(result.ok, true);
  });

  it("rejects a different path on the same host", () => {
    const result = checkDomain(
      "https://github.com/some-other-org/repo/blob/main/LICENSE",
      [{ host: "github.com", path_prefix: "/triggerdotdev/" }],
    );
    assert.equal(result.ok, false);
  });

  it("treats a missing trailing slash on path_prefix as segment-bounded", () => {
    // /inngest should match /inngest and /inngest/foo but NOT /inngestbar
    const allowed = [{ host: "github.com", path_prefix: "/inngest" }];
    assert.equal(checkDomain("https://github.com/inngest", allowed).ok, true);
    assert.equal(checkDomain("https://github.com/inngest/foo", allowed).ok, true);
    assert.equal(checkDomain("https://github.com/inngestbar", allowed).ok, false);
  });

  it("treats a trailing slash on path_prefix consistently", () => {
    const allowed = [{ host: "github.com", path_prefix: "/inngest/" }];
    assert.equal(checkDomain("https://github.com/inngest/foo", allowed).ok, true);
    assert.equal(checkDomain("https://github.com/inngest", allowed).ok, true);
    assert.equal(checkDomain("https://github.com/inngestbar", allowed).ok, false);
  });

  it("mixes string and object entries in one allowlist", () => {
    const allowed = [
      "docs.trigger.dev",
      { host: "github.com", path_prefix: "/triggerdotdev/" },
    ];
    assert.equal(
      checkDomain("https://docs.trigger.dev/anything", allowed).ok,
      true,
    );
    assert.equal(
      checkDomain(
        "https://github.com/triggerdotdev/trigger.dev/LICENSE",
        allowed,
      ).ok,
      true,
    );
    assert.equal(
      checkDomain("https://github.com/some-other-org/repo", allowed).ok,
      false,
    );
  });

  it("does not let a path-scoped entry leak to a different host", () => {
    const allowed = [{ host: "github.com", path_prefix: "/triggerdotdev/" }];
    assert.equal(
      checkDomain("https://example.com/triggerdotdev/anything", allowed).ok,
      false,
    );
  });
});

