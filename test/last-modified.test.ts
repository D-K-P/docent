import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { extractLastModified } from "../src/last-modified.ts";
import type { ParsedPage } from "../src/page-parser.ts";

function withFrontmatter(fm: Record<string, unknown>): ParsedPage {
  return { frontmatter: fm, body: "", headings: [] };
}

describe("extractLastModified", () => {
  it("returns lastmod when present", () => {
    assert.equal(
      extractLastModified(withFrontmatter({ lastmod: "2026-04-15" })),
      "2026-04-15",
    );
  });

  it("supports multiple key conventions", () => {
    for (const key of [
      "last_modified",
      "lastModified",
      "updated",
      "updatedAt",
      "lastUpdated",
    ]) {
      assert.equal(
        extractLastModified(withFrontmatter({ [key]: "2026-04-15" })),
        "2026-04-15",
        `key ${key}`,
      );
    }
  });

  it("returns the first matching key in declared priority order", () => {
    const parsed = withFrontmatter({
      lastmod: "2026-04-15",
      updated: "2026-01-01",
    });
    assert.equal(extractLastModified(parsed), "2026-04-15");
  });

  it("returns undefined when no key is present", () => {
    assert.equal(extractLastModified(withFrontmatter({ title: "x" })), undefined);
  });

  it("rejects non-string values", () => {
    assert.equal(
      extractLastModified(withFrontmatter({ lastmod: 12345 })),
      undefined,
    );
  });

  it("rejects empty strings", () => {
    assert.equal(extractLastModified(withFrontmatter({ lastmod: "  " })), undefined);
  });

  it("rejects values that don't parse as a Date", () => {
    assert.equal(
      extractLastModified(withFrontmatter({ lastmod: "not a date" })),
      undefined,
    );
  });

  it("trims surrounding whitespace from valid values", () => {
    assert.equal(
      extractLastModified(withFrontmatter({ lastmod: "  2026-04-15  " })),
      "2026-04-15",
    );
  });
});
