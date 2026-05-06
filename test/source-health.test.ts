import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { SourceHealth } from "../src/source-health.ts";
import { getPageOutline } from "../src/tools/get-page-outline.ts";
import { searchPages } from "../src/tools/search-pages.ts";
import { FetchError } from "../src/fetcher.ts";
import { ToolError } from "../src/tool-error.ts";
import type { Registry } from "../src/registry.ts";

const registry: Registry = {
  acme: {
    name: "Acme",
    description: "x",
    llms_txt_url: "https://docs.acme.example/llms.txt",
    approved_domains: ["docs.acme.example"],
    source_type: "llms-txt",
    tier: "official",
    homepage: "https://docs.acme.example",
  },
};
const allSlugs = Object.keys(registry);

describe("SourceHealth — counter", () => {
  it("starts clean and reports 0 failures", () => {
    const h = new SourceHealth();
    assert.equal(h.failureCount("acme"), 0);
    assert.equal(h.isUnreachable("acme"), false);
  });

  it("marks a source unreachable after 3 consecutive failures", () => {
    const h = new SourceHealth();
    h.recordFailure("acme");
    h.recordFailure("acme");
    assert.equal(h.isUnreachable("acme"), false);
    h.recordFailure("acme");
    assert.equal(h.isUnreachable("acme"), true);
  });

  it("resets the counter on a recorded success", () => {
    const h = new SourceHealth();
    h.recordFailure("acme");
    h.recordFailure("acme");
    h.recordSuccess("acme");
    assert.equal(h.failureCount("acme"), 0);
    h.recordFailure("acme");
    h.recordFailure("acme");
    assert.equal(h.isUnreachable("acme"), false);
  });

  it("isolates failures per slug", () => {
    const h = new SourceHealth();
    h.recordFailure("a");
    h.recordFailure("a");
    h.recordFailure("a");
    assert.equal(h.isUnreachable("a"), true);
    assert.equal(h.isUnreachable("b"), false);
  });
});

describe("page fetch — vendor_unreachable after 3 5xx failures", () => {
  it("short-circuits the 4th call with vendor_unreachable", async () => {
    const h = new SourceHealth();
    const fetcher = async () => {
      throw new FetchError("GET … failed: HTTP 500", { status: 500 });
    };
    // First 3 calls fail with fetch_failed + record failures.
    for (let i = 0; i < 3; i++) {
      let caught: ToolError | null = null;
      try {
        await getPageOutline({
          slug: "acme",
          url: "https://docs.acme.example/foo",
          registry,
          inScope: allSlugs,
          cache: new Map(),
          health: h,
          fetcher,
        });
      } catch (e) {
        caught = e as ToolError;
      }
      assert.equal(caught!.code, "fetch_failed");
    }
    assert.equal(h.isUnreachable("acme"), true);

    // 4th call short-circuits.
    let caught: ToolError | null = null;
    try {
      await getPageOutline({
        slug: "acme",
        url: "https://docs.acme.example/foo",
        registry,
        inScope: allSlugs,
        cache: new Map(),
        health: h,
        fetcher,
      });
    } catch (e) {
      caught = e as ToolError;
    }
    assert.equal(caught!.code, "vendor_unreachable");
    assert.match(caught!.message, /unreachable/);
  });

  it("does not count 404s against the unreachable threshold", async () => {
    const h = new SourceHealth();
    const fetcher = async () => {
      throw new FetchError("GET … failed: HTTP 404", { status: 404 });
    };
    for (let i = 0; i < 5; i++) {
      try {
        await getPageOutline({
          slug: "acme",
          url: `https://docs.acme.example/foo-${i}`,
          registry,
          inScope: allSlugs,
          cache: new Map(),
          health: h,
          fetcher,
        });
      } catch {
        // expected fetch_failed; ignore.
      }
    }
    // Five 404s, none should count — source still reachable.
    assert.equal(h.isUnreachable("acme"), false);
    assert.equal(h.failureCount("acme"), 0);
  });

  it("counts timeouts toward the threshold", async () => {
    const h = new SourceHealth();
    const fetcher = async () => {
      throw new FetchError("GET … timed out after 10000ms", { timedOut: true });
    };
    for (let i = 0; i < 3; i++) {
      try {
        await searchPages({
          slug: "acme",
          registry,
          inScope: allSlugs,
          health: h,
          fetcher,
          query: "foo",
        });
      } catch {
        // expected fetch_failed.
      }
    }
    assert.equal(h.isUnreachable("acme"), true);
  });

  it("does not count 4xx auth errors (401/403) toward the threshold", async () => {
    const h = new SourceHealth();
    const fetcher = async () => {
      throw new FetchError("GET … failed: HTTP 403", { status: 403 });
    };
    for (let i = 0; i < 5; i++) {
      try {
        await getPageOutline({
          slug: "acme",
          url: `https://docs.acme.example/p-${i}`,
          registry,
          inScope: allSlugs,
          cache: new Map(),
          health: h,
          fetcher,
        });
      } catch {
        // expected fetch_failed.
      }
    }
    assert.equal(h.isUnreachable("acme"), false);
  });
});
