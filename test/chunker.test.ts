import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parsePage } from "../src/page-parser.ts";
import { buildChunkTree, ROOT_HEADING_PATH } from "../src/chunker.ts";

describe("buildChunkTree", () => {
  const sample = parsePage(
    "# AI Agent\n\n" +
      "Intro.\n\n" +
      "## Agent type\n\n" +
      "Type prelude.\n\n" +
      "### Tools Agent\n\n" +
      "Tools details.\n\n" +
      "### Conversational\n\n" +
      "(deprecated)\n\n" +
      "## Memory\n\n" +
      "Memory prelude.\n",
  );

  it("builds heading_path keys with parent/sibling/child references", () => {
    const tree = buildChunkTree(sample);
    const paths = [...tree.keys()];
    assert.deepEqual(paths, [
      "AI Agent",
      "AI Agent > Agent type",
      "AI Agent > Agent type > Tools Agent",
      "AI Agent > Agent type > Conversational",
      "AI Agent > Memory",
    ]);

    const agentType = tree.get("AI Agent > Agent type")!;
    assert.equal(agentType.parent?.heading_path, "AI Agent");
    assert.equal(agentType.next_sibling?.heading_path, "AI Agent > Memory");
    assert.equal(agentType.prev_sibling, null);
    assert.deepEqual(
      agentType.children.map((c) => c.heading_path),
      [
        "AI Agent > Agent type > Tools Agent",
        "AI Agent > Agent type > Conversational",
      ],
    );

    const tools = tree.get("AI Agent > Agent type > Tools Agent")!;
    assert.equal(
      tools.next_sibling?.heading_path,
      "AI Agent > Agent type > Conversational",
    );

    assert.match(agentType.parts[0]!.text, /Type prelude\./);
    assert.ok(!agentType.parts[0]!.text.includes("### Tools Agent"));
  });

  it("returns a single _root chunk for a page with no headings", () => {
    const noHeadings = parsePage("Just a paragraph.\n");
    const tree = buildChunkTree(noHeadings);
    assert.deepEqual([...tree.keys()], [ROOT_HEADING_PATH]);
    const root = tree.get(ROOT_HEADING_PATH)!;
    assert.match(root.parts[0]!.text, /Just a paragraph\./);
    assert.equal(root.parent, null);
    assert.equal(root.children.length, 0);
  });
});

describe("buildChunkTree — parts", () => {
  it("splits oversized prelude on paragraph boundaries", () => {
    const big = "A paragraph of about eighty chars to simulate real prose. ".repeat(2);
    const paragraphs = Array.from({ length: 60 }, (_, i) => `${big} (p${i})`).join(
      "\n\n",
    );
    const parsed = parsePage(`# Big Section\n\n${paragraphs}\n`);
    const tree = buildChunkTree(parsed);
    const chunk = tree.get("Big Section")!;
    assert.ok(chunk.parts.length > 1, "expected >1 parts for oversized section");
    const firstParts = chunk.parts[0]!;
    assert.equal(firstParts.part, 1);
    assert.equal(firstParts.total_parts, chunk.parts.length);
    for (const part of chunk.parts) {
      assert.ok(
        part.text.length <= 3200 + 200,
        `part ${part.part} should respect ~3200 char budget`,
      );
    }
    const recomposed = chunk.parts.map((p) => p.text).join("\n\n");
    assert.match(recomposed, /\(p0\)/);
    assert.match(recomposed, /\(p59\)/);
  });
});
