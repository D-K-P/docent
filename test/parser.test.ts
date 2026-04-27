import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { parseLlmsTxt } from "../src/parser.ts";

const here = dirname(fileURLToPath(import.meta.url));
const fixture = (name: string) =>
  readFileSync(resolve(here, "fixtures", name), "utf8");

describe("parseLlmsTxt", () => {
  it("parses a canonical llms.txt with H1, summary, sections, and links", () => {
    const result = parseLlmsTxt(fixture("standard.llms.txt"));
    assert.equal(result.title, "Acme API");
    assert.match(result.summary, /Acme API/);
    assert.equal(result.entries.length, 5);

    const docs = result.entries.filter((e) => e.section === "Docs");
    const sdks = result.entries.filter((e) => e.section === "SDKs");
    assert.equal(docs.length, 3);
    assert.equal(sdks.length, 2);

    const quickstart = docs.find((e) => e.title === "Quickstart");
    assert.ok(quickstart, "Quickstart entry should be present");
    assert.equal(quickstart.url, "https://acme.example/docs/quickstart");
    assert.match(quickstart.description, /5 minutes/);
  });

  it("tolerates prose, tables, and inline content between sections", () => {
    const result = parseLlmsTxt(fixture("with-prose.llms.txt"));
    assert.equal(result.title, "Anthropic-style API");
    // Only proper [Title](url) lines become entries; bare list items are ignored.
    assert.equal(result.entries.length, 3);
    const sections = new Set(result.entries.map((e) => e.section));
    assert.ok(sections.has("Docs"));
    assert.ok(sections.has("Guides"));
  });

  it("ignores fenced code blocks", () => {
    const result = parseLlmsTxt(fixture("with-fence.llms.txt"));
    const titles = result.entries.map((e) => e.title);
    assert.deepEqual(titles, ["Real link", "Another real link"]);
    assert.ok(!titles.includes("Fake link"), "Fake link inside fence must not parse");
  });

  it("recovers what it can from a malformed file", () => {
    const result = parseLlmsTxt(fixture("malformed.llms.txt"));
    assert.equal(result.title, "");
    assert.equal(result.entries.length, 1);
    assert.equal(result.entries[0]!.title, "Valid");
    assert.equal(result.entries[0]!.section, "Docs");
  });

  it("returns empty for empty input", () => {
    const result = parseLlmsTxt("");
    assert.equal(result.title, "");
    assert.equal(result.summary, "");
    assert.equal(result.entries.length, 0);
  });
});
