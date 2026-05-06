import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DeadUrlSet } from "../src/dead-urls.ts";

describe("DeadUrlSet", () => {
  it("records and recalls a URL", () => {
    const dead = new DeadUrlSet();
    dead.add("https://x.example/foo");
    assert.equal(dead.has("https://x.example/foo"), true);
    assert.equal(dead.has("https://x.example/bar"), false);
  });

  it("treats trailing-slash variants as the same URL", () => {
    const dead = new DeadUrlSet();
    dead.add("https://x.example/foo");
    assert.equal(dead.has("https://x.example/foo/"), true);
    dead.add("https://x.example/bar/");
    assert.equal(dead.has("https://x.example/bar"), true);
  });

  it("ignores fragments and query strings on lookup", () => {
    const dead = new DeadUrlSet();
    dead.add("https://x.example/foo?ref=nav#section");
    assert.equal(dead.has("https://x.example/foo"), true);
    assert.equal(dead.has("https://x.example/foo?other=1"), true);
  });

  it("treats host case differences as the same URL", () => {
    const dead = new DeadUrlSet();
    dead.add("https://X.Example.com/foo");
    assert.equal(dead.has("https://x.example.com/foo"), true);
  });

  it("does not collapse different paths", () => {
    const dead = new DeadUrlSet();
    dead.add("https://x.example/foo");
    assert.equal(dead.has("https://x.example/bar"), false);
  });

  it("preserves the root path (does not strip the only slash)", () => {
    const dead = new DeadUrlSet();
    dead.add("https://x.example/");
    assert.equal(dead.has("https://x.example/"), true);
  });

  it("falls back to raw string for malformed URLs", () => {
    const dead = new DeadUrlSet();
    dead.add("not-a-url");
    assert.equal(dead.has("not-a-url"), true);
  });
});
