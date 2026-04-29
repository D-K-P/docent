import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parsePage } from "../src/page-parser.ts";
import { buildSectionTree, ROOT_HEADING_PATH } from "../src/sectioner.ts";

describe("buildSectionTree", () => {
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
    const tree = buildSectionTree(sample);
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
    const tree = buildSectionTree(noHeadings);
    assert.deepEqual([...tree.keys()], [ROOT_HEADING_PATH]);
    const root = tree.get(ROOT_HEADING_PATH)!;
    assert.match(root.parts[0]!.text, /Just a paragraph\./);
    assert.equal(root.parent, null);
    assert.equal(root.children.length, 0);
  });
});

describe("buildSectionTree — code blocks", () => {
  it("extracts fenced code blocks per part with language tags", () => {
    const parsed = parsePage(
      "# Section\n\n" +
        "Intro paragraph.\n\n" +
        "```ts\nconst x = 1;\n\nconst y = 2;\n```\n\n" +
        "Middle paragraph.\n\n" +
        "```py\nprint('hi')\n```\n\n" +
        "Outro.\n",
    );
    const tree = buildSectionTree(parsed);
    const section = tree.get("Section")!;
    assert.equal(section.parts.length, 1, "single small part");
    const codeBlocks = section.parts[0]!.code_blocks;
    assert.equal(codeBlocks.length, 2);
    assert.equal(codeBlocks[0]!.language, "ts");
    assert.match(codeBlocks[0]!.code, /const x = 1;/);
    // Code block with internal blank line must be preserved intact.
    assert.match(codeBlocks[0]!.code, /const y = 2;/);
    assert.equal(codeBlocks[1]!.language, "py");
  });

  it("does not split a fenced code block across parts", () => {
    const filler = "Padded paragraph for budgeting purposes. ".repeat(10);
    const big = Array.from({ length: 60 }, (_, i) => `${filler}(p${i})`).join(
      "\n\n",
    );
    // Inject a big code block with internal blank lines somewhere in the middle.
    const codeBlock =
      "```ts\n" +
      Array.from({ length: 30 }, (_, i) => `const x${i} = ${i};`).join("\n\n") +
      "\n```";
    const parsed = parsePage(`# Big\n\n${big}\n\n${codeBlock}\n\n${big}\n`);
    const tree = buildSectionTree(parsed);
    const big_section = tree.get("Big")!;
    assert.ok(big_section.parts.length > 1);
    // The code block must appear *whole* inside exactly one part, never split.
    const wholeCount = big_section.parts.filter((p) =>
      p.text.includes("```ts") && p.text.includes("```\n"),
    ).length + big_section.parts.filter((p) =>
      p.text.includes("```ts") && p.text.endsWith("```"),
    ).length;
    // Either case counts: the code block must end with a closing fence in
    // the same part where it opened. Asserting at least one such part.
    const containsFullBlock = big_section.parts.some(
      (p) =>
        p.text.includes("```ts") &&
        /```ts[\s\S]*?```/m.test(p.text),
    );
    assert.ok(
      containsFullBlock,
      "code block must live inside one part, not be split",
    );
    void wholeCount;
  });
});

describe("buildSectionTree — parts", () => {
  it("splits oversized prelude on paragraph boundaries", () => {
    const big = "A paragraph of about eighty chars to simulate real prose. ".repeat(2);
    const paragraphs = Array.from({ length: 60 }, (_, i) => `${big} (p${i})`).join(
      "\n\n",
    );
    const parsed = parsePage(`# Big Section\n\n${paragraphs}\n`);
    const tree = buildSectionTree(parsed);
    const section = tree.get("Big Section")!;
    assert.ok(section.parts.length > 1, "expected >1 parts for oversized section");
    const firstParts = section.parts[0]!;
    assert.equal(firstParts.part, 1);
    assert.equal(firstParts.total_parts, section.parts.length);
    for (const part of section.parts) {
      assert.ok(
        part.text.length <= 3200 + 200,
        `part ${part.part} should respect ~3200 char budget`,
      );
    }
    const recomposed = section.parts.map((p) => p.text).join("\n\n");
    assert.match(recomposed, /\(p0\)/);
    assert.match(recomposed, /\(p59\)/);
  });
});
