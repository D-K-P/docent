import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parsePage } from "../src/page-parser.ts";

describe("parsePage — markdown frontmatter", () => {
  it("extracts title, description, and arbitrary metadata", () => {
    const input =
      "---\n" +
      "title: AI Agent\n" +
      'description: "Build agents that decide which tools to call."\n' +
      "since: 1.82.0\n" +
      "tags: [ai, agent, integration]\n" +
      "---\n" +
      "\n" +
      "# AI Agent\n" +
      "\n" +
      "Body text.\n";
    const parsed = parsePage(input);
    assert.equal(parsed.format, "markdown");
    assert.equal(parsed.frontmatter.title, "AI Agent");
    assert.equal(
      parsed.frontmatter.description,
      "Build agents that decide which tools to call.",
    );
    assert.equal(parsed.frontmatter.since, "1.82.0");
    assert.deepEqual(parsed.frontmatter.tags, ["ai", "agent", "integration"]);
    assert.ok(!parsed.body.includes("---"));
    assert.match(parsed.body, /^# AI Agent/);
  });

  it("handles a page with no frontmatter", () => {
    const parsed = parsePage("# Hello\n\nWorld.\n");
    assert.deepEqual(parsed.frontmatter, {});
    assert.match(parsed.body, /^# Hello/);
  });

  it("handles frontmatter that opens but never closes (treats as body)", () => {
    const input = "---\ntitle: Stuck\n# Heading without closing ---\n";
    const parsed = parsePage(input);
    assert.deepEqual(parsed.frontmatter, {});
    assert.match(parsed.body, /^---/);
  });
});

describe("parsePage — html", () => {
  const html =
    "<!DOCTYPE html>\n" +
    "<html><head>" +
    "<title>AI Agent — n8n Docs</title>" +
    '<meta name="description" content="Build agents." />' +
    "</head><body>" +
    "<nav>skip me</nav>" +
    "<h1>AI Agent</h1><p>Intro paragraph.</p>" +
    "<h2>Agent type</h2><p>Type details.</p>" +
    "<script>console.log('skip')</script>" +
    "</body></html>";

  it("detects HTML format and extracts title + description", () => {
    const parsed = parsePage(html);
    assert.equal(parsed.format, "html");
    assert.equal(parsed.frontmatter.title, "AI Agent — n8n Docs");
    assert.equal(parsed.frontmatter.description, "Build agents.");
  });

  it("converts headings to markdown-style and drops nav/script/style", () => {
    const parsed = parsePage(html);
    assert.match(parsed.body, /^# AI Agent/m);
    assert.match(parsed.body, /^## Agent type/m);
    assert.ok(!parsed.body.includes("skip me"));
    assert.ok(!parsed.body.includes("console.log"));
  });
});

describe("parsePage — heading tree", () => {
  it("walks markdown headings, records body offsets, and ignores fenced code", () => {
    const body =
      "# AI Agent\n" +
      "\n" +
      "Intro.\n" +
      "\n" +
      "```\n" +
      "## fake heading inside code\n" +
      "```\n" +
      "\n" +
      "## Agent type\n" +
      "\n" +
      "Type prelude.\n" +
      "\n" +
      "### Tools Agent\n" +
      "\n" +
      "Tools details.\n" +
      "\n" +
      "## Memory\n" +
      "\n" +
      "Memory prelude.\n";
    const parsed = parsePage(body);
    const titles = parsed.headings.map((h) => `${h.level}:${h.text}`);
    assert.deepEqual(titles, [
      "1:AI Agent",
      "2:Agent type",
      "3:Tools Agent",
      "2:Memory",
    ]);
    const get = (i: number) =>
      parsed.body.slice(parsed.headings[i]!.bodyStart, parsed.headings[i]!.bodyEnd);
    assert.match(get(0), /Intro\./);
    assert.match(get(1), /Type prelude\./);
    assert.match(get(2), /Tools details\./);
    assert.match(get(3), /Memory prelude\./);
    assert.ok(!get(0).includes("## Agent type"));
    assert.ok(!parsed.headings.some((h) => h.text.includes("fake heading")));
  });

  it("returns an empty heading list for a page with no headings", () => {
    const parsed = parsePage("Just a paragraph. Nothing else.\n");
    assert.deepEqual(parsed.headings, []);
  });
});
