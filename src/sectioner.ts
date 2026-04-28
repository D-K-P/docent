/**
 * Builds an addressable section tree from a parsed page. Each section owns
 * the prelude text under its heading — text up to the next heading,
 * regardless of level — so a parent's prelude never includes its children's
 * content. Heading paths (e.g. "AI Agent > Agent type") are the stable
 * address used by the get_page_section tool. Pure; no I/O.
 *
 * Long preludes are split into 1-indexed parts at paragraph boundaries so
 * the model can keep narrowing inside a single section without ever
 * receiving an unbounded blob. Code fences stay atomic across part splits.
 */
import type { HeadingNode, ParsedPage } from "./page-parser.js";

export const ROOT_HEADING_PATH = "_root";
export const HEADING_PATH_SEP = " > ";

const PART_CHAR_BUDGET = 3200; // ~800 tokens at 4 chars/token

export type SectionRef = {
  heading_path: string;
  preview: string;
  tokens: number;
};

export type CodeBlock = {
  language: string;   // empty string when fence has no language tag
  code: string;
};

export type SectionPart = {
  part: number;
  total_parts: number;
  text: string;
  tokens: number;
  code_blocks: CodeBlock[];
};

export type SectionData = {
  heading_path: string;
  level: number;
  parent: SectionRef | null;
  prev_sibling: SectionRef | null;
  next_sibling: SectionRef | null;
  children: SectionRef[];
  parts: SectionPart[];
};

export type SectionTree = Map<string, SectionData>;

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

function preview(text: string): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  return oneLine.length > 120 ? oneLine.slice(0, 117) + "…" : oneLine;
}

/**
 * Splits a section's prelude into atomic blocks: each block is either one
 * paragraph or one complete fenced code block. This keeps `splitIntoParts`
 * from cleaving code mid-statement when a code block contains blank lines.
 */
function splitIntoBlocks(text: string): string[] {
  const lines = text.split(/\r?\n/);
  const blocks: string[] = [];
  let buffer: string[] = [];

  const flushParagraph = () => {
    const para = buffer.join("\n").trim();
    if (para) blocks.push(para);
    buffer = [];
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (/^```/.test(line)) {
      flushParagraph();
      const codeLines = [line];
      i++;
      while (i < lines.length && !/^```/.test(lines[i]!)) {
        codeLines.push(lines[i]!);
        i++;
      }
      if (i < lines.length) {
        codeLines.push(lines[i]!); // closing fence
        i++;
      }
      blocks.push(codeLines.join("\n"));
      continue;
    }
    if (line.trim() === "") {
      flushParagraph();
      i++;
      continue;
    }
    buffer.push(line);
    i++;
  }
  flushParagraph();
  return blocks;
}

const CODE_BLOCK_RE = /```(\w*)\r?\n([\s\S]*?)\r?\n```/g;

function extractCodeBlocks(text: string): CodeBlock[] {
  const out: CodeBlock[] = [];
  CODE_BLOCK_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = CODE_BLOCK_RE.exec(text)) !== null) {
    out.push({ language: m[1] ?? "", code: m[2] ?? "" });
  }
  return out;
}

function makePart(text: string, index: number, total: number): SectionPart {
  return {
    part: index + 1,
    total_parts: total,
    text,
    tokens: estimateTokens(text),
    code_blocks: extractCodeBlocks(text),
  };
}

function splitIntoParts(text: string): SectionPart[] {
  const trimmed = text.trim();
  if (trimmed.length <= PART_CHAR_BUDGET) {
    return [makePart(trimmed, 0, 1)];
  }
  const blocks = splitIntoBlocks(trimmed);
  const buckets: string[] = [];
  let current = "";
  for (const b of blocks) {
    if (current.length + b.length + 2 > PART_CHAR_BUDGET && current.length > 0) {
      buckets.push(current.trim());
      current = "";
    }
    current += (current ? "\n\n" : "") + b;
  }
  if (current.trim()) buckets.push(current.trim());
  return buckets.map((bucket, i) => makePart(bucket, i, buckets.length));
}

function buildPaths(headings: HeadingNode[]): string[] {
  const paths: string[] = [];
  const stack: { level: number; text: string }[] = [];
  for (const h of headings) {
    while (stack.length > 0 && stack[stack.length - 1]!.level >= h.level) {
      stack.pop();
    }
    stack.push({ level: h.level, text: h.text });
    paths.push(stack.map((s) => s.text).join(HEADING_PATH_SEP));
  }
  return paths;
}

function preludeForHeading(
  body: string,
  headings: HeadingNode[],
  index: number,
): string {
  // The parser already sets bodyEnd to the start of the *next* heading line,
  // regardless of level — so this slice is exactly the prelude with no child
  // content bleeding in.
  const me = headings[index]!;
  return body.slice(me.bodyStart, me.bodyEnd);
}

export function buildSectionTree(parsed: ParsedPage): SectionTree {
  const tree: SectionTree = new Map();

  if (parsed.headings.length === 0) {
    tree.set(ROOT_HEADING_PATH, {
      heading_path: ROOT_HEADING_PATH,
      level: 1,
      parent: null,
      prev_sibling: null,
      next_sibling: null,
      children: [],
      parts: splitIntoParts(parsed.body),
    });
    return tree;
  }

  const paths = buildPaths(parsed.headings);
  const previews: string[] = paths.map((_, i) =>
    preview(preludeForHeading(parsed.body, parsed.headings, i)),
  );
  const tokenCounts: number[] = paths.map((_, i) =>
    estimateTokens(preludeForHeading(parsed.body, parsed.headings, i)),
  );

  for (let i = 0; i < parsed.headings.length; i++) {
    const heading = parsed.headings[i]!;
    const path = paths[i]!;

    const parentLevel = heading.level - 1;
    let parent: SectionRef | null = null;
    for (let p = i - 1; p >= 0; p--) {
      if (parsed.headings[p]!.level <= parentLevel) {
        parent = {
          heading_path: paths[p]!,
          preview: previews[p]!,
          tokens: tokenCounts[p]!,
        };
        break;
      }
    }

    let prev_sibling: SectionRef | null = null;
    for (let p = i - 1; p >= 0; p--) {
      const ph = parsed.headings[p]!;
      if (ph.level < heading.level) break;
      if (ph.level === heading.level) {
        prev_sibling = {
          heading_path: paths[p]!,
          preview: previews[p]!,
          tokens: tokenCounts[p]!,
        };
        break;
      }
    }

    let next_sibling: SectionRef | null = null;
    for (let n = i + 1; n < parsed.headings.length; n++) {
      const nh = parsed.headings[n]!;
      if (nh.level < heading.level) break;
      if (nh.level === heading.level) {
        next_sibling = {
          heading_path: paths[n]!,
          preview: previews[n]!,
          tokens: tokenCounts[n]!,
        };
        break;
      }
    }

    const children: SectionRef[] = [];
    for (let n = i + 1; n < parsed.headings.length; n++) {
      const nh = parsed.headings[n]!;
      if (nh.level <= heading.level) break;
      if (nh.level === heading.level + 1) {
        children.push({
          heading_path: paths[n]!,
          preview: previews[n]!,
          tokens: tokenCounts[n]!,
        });
      }
    }

    tree.set(path, {
      heading_path: path,
      level: heading.level,
      parent,
      prev_sibling,
      next_sibling,
      children,
      parts: splitIntoParts(preludeForHeading(parsed.body, parsed.headings, i)),
    });
  }

  return tree;
}
