/**
 * Parses an llms.txt index file (https://llmstxt.org).
 *
 * Returns the H1 title, the leading blockquote summary, and a flat list of
 * link entries grouped by their preceding H2 section. Lines outside that
 * shape — prose, tables, fenced code blocks — are ignored. Pure; no I/O.
 */

export type IndexEntry = {
  section: string;
  title: string;
  url: string;
  description: string;
};

export type ParsedIndex = {
  title: string;
  summary: string;
  entries: IndexEntry[];
};

const H1_RE = /^#\s+(.+?)\s*$/;
const H2_RE = /^##\s+(.+?)\s*$/;
const BLOCKQUOTE_RE = /^>\s+(.+?)\s*$/;
const LINK_LINE_RE = /^[-*+]\s+\[([^\]]+)\]\(([^)\s]+)\)\s*(?::\s*(.*))?$/;
const FENCE_RE = /^```/;

export function parseLlmsTxt(input: string): ParsedIndex {
  const lines = input.replace(/\r\n/g, "\n").split("\n");

  let title = "";
  let summary = "";
  let currentSection = "";
  const entries: IndexEntry[] = [];

  let inFence = false;

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();

    if (FENCE_RE.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;

    const h1 = line.match(H1_RE);
    if (h1 && !title) {
      title = h1[1]!.trim();
      continue;
    }

    const summaryMatch = line.match(BLOCKQUOTE_RE);
    if (summaryMatch && !summary) {
      summary = summaryMatch[1]!.trim();
      continue;
    }

    const h2 = line.match(H2_RE);
    if (h2) {
      currentSection = h2[1]!.trim();
      continue;
    }

    const link = line.match(LINK_LINE_RE);
    if (link) {
      const [, linkTitle, url, description] = link;
      entries.push({
        section: currentSection || "Docs",
        title: (linkTitle ?? "").trim(),
        url: (url ?? "").trim(),
        description: (description ?? "").trim(),
      });
    }
  }

  return { title, summary, entries };
}
