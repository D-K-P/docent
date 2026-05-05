import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { queryFromUrlPath } from "../src/url-derivation.ts";

describe("queryFromUrlPath", () => {
  it("splits the path on /, -, _, .", () => {
    assert.equal(
      queryFromUrlPath("https://docs.example.com/evaluate/temporal-cloud/pricing"),
      "evaluate temporal cloud pricing",
    );
  });

  it("drops structural-noise tokens (docs, api, reference, index)", () => {
    assert.equal(
      queryFromUrlPath("https://docs.example.com/docs/api/reference/foo"),
      "foo",
    );
  });

  it("keeps single-letter and two-letter tokens like v3 (>1 char)", () => {
    assert.equal(
      queryFromUrlPath("https://x.example/v3/foo"),
      "v3 foo",
    );
  });

  it("lowercases regardless of input casing", () => {
    assert.equal(
      queryFromUrlPath("https://x.example/Foo/Bar"),
      "foo bar",
    );
  });

  it("returns empty string for an empty path", () => {
    assert.equal(queryFromUrlPath("https://x.example/"), "");
  });

  it("returns empty string for malformed input", () => {
    assert.equal(queryFromUrlPath("not-a-url"), "");
  });

  it("ignores trailing slashes (no empty tokens)", () => {
    assert.equal(queryFromUrlPath("https://x.example/foo/bar/"), "foo bar");
  });
});
