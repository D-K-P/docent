/**
 * Parses a fetched docs page (markdown/MDX or HTML) into a normalised shape:
 * frontmatter metadata, heading tree, and body. Pure; no I/O.
 *
 * The heading walk is regex-driven and respects the doc author's structure
 * exactly — chunks are derived from headings, never inferred. Frontmatter
 * uses a deliberately tiny YAML-subset parser (key: value, simple flow
 * arrays, optional quotes) to avoid a dependency; richer YAML degrades to
 * raw strings rather than failing.
 */

export type HeadingNode = {
  level: number;
  text: string;
  bodyStart: number;
  bodyEnd: number;
};

export type ParsedPage = {
  format: "markdown" | "html";
  frontmatter: Record<string, unknown>;
  body: string;
  headings: HeadingNode[];
};

const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;
const HEADING_RE = /^(#{1,6})\s+(.+?)\s*#*\s*$/;
const FENCE_RE = /^```/;

export function parsePage(input: string): ParsedPage {
  if (
    input.trimStart().startsWith("<!DOCTYPE") ||
    /^\s*<html[\s>]/i.test(input)
  ) {
    return parseHtml(input);
  }
  return parseMarkdown(input);
}

function parseMarkdown(input: string): ParsedPage {
  let body = input;
  let frontmatter: Record<string, unknown> = {};

  const fm = body.match(FRONTMATTER_RE);
  if (fm && fm[1] !== undefined) {
    frontmatter = parseFrontmatter(fm[1]);
    body = body.slice(fm[0].length).replace(/^\s*\n/, "");
  }

  const headings = walkMarkdownHeadings(body);
  return { format: "markdown", frontmatter, body, headings };
}

/**
 * Parses a YAML subset: scalar values, flow-style arrays (`[a, b, c]`),
 * optional surrounding quotes. Block-style multi-line strings, nested
 * objects, and YAML anchors silently degrade to raw strings — acceptable
 * for the metadata fields docent surfaces (title, description, tags),
 * documented here so future-me doesn't expect a full YAML parser.
 */
function parseFrontmatter(raw: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const m = line.match(/^([A-Za-z_][A-Za-z0-9_-]*)\s*:\s*(.*)$/);
    if (!m) continue;
    const key = m[1]!;
    const value = m[2]!.trim();
    out[key] = parseFrontmatterValue(value);
  }
  return out;
}

function parseFrontmatterValue(raw: string): unknown {
  if (raw === "") return "";
  if (
    (raw.startsWith('"') && raw.endsWith('"')) ||
    (raw.startsWith("'") && raw.endsWith("'"))
  ) {
    return raw.slice(1, -1);
  }
  if (raw.startsWith("[") && raw.endsWith("]")) {
    const inner = raw.slice(1, -1).trim();
    if (inner === "") return [];
    return inner.split(",").map((p) => parseFrontmatterValue(p.trim()));
  }
  return raw;
}

function walkMarkdownHeadings(body: string): HeadingNode[] {
  const lines = body.split(/\r?\n/);
  const lineOffsets: number[] = new Array(lines.length);
  let cursor = 0;
  for (let i = 0; i < lines.length; i++) {
    lineOffsets[i] = cursor;
    cursor += lines[i]!.length + 1;
  }

  type Marker = { level: number; text: string; line: number };
  const markers: Marker[] = [];
  let inFence = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (FENCE_RE.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const m = line.match(HEADING_RE);
    if (m) {
      markers.push({ level: m[1]!.length, text: m[2]!.trim(), line: i });
    }
  }

  const headings: HeadingNode[] = [];
  for (let idx = 0; idx < markers.length; idx++) {
    const marker = markers[idx]!;
    const headingLineLen = lines[marker.line]!.length + 1;
    const bodyStart = lineOffsets[marker.line]! + headingLineLen;
    const next = markers[idx + 1];
    const bodyEnd = next ? lineOffsets[next.line]! : body.length;
    headings.push({
      level: marker.level,
      text: marker.text,
      bodyStart,
      bodyEnd,
    });
  }
  return headings;
}

function parseHtml(input: string): ParsedPage {
  const frontmatter: Record<string, unknown> = {};

  const titleMatch = input.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (titleMatch && titleMatch[1] !== undefined) {
    frontmatter.title = decodeHtmlEntities(titleMatch[1].trim());
  }

  const descMatch = input.match(
    /<meta\s+[^>]*name=["']description["'][^>]*content=["']([^"']*)["'][^>]*>/i,
  );
  if (descMatch && descMatch[1] !== undefined) {
    frontmatter.description = decodeHtmlEntities(descMatch[1].trim());
  } else {
    const ogDesc = input.match(
      /<meta\s+[^>]*property=["']og:description["'][^>]*content=["']([^"']*)["'][^>]*>/i,
    );
    if (ogDesc && ogDesc[1] !== undefined) {
      frontmatter.description = decodeHtmlEntities(ogDesc[1].trim());
    }
  }

  const stripped = input
    .replace(/<head[\s\S]*?<\/head>/gi, "")
    .replace(
      /<(script|style|nav|footer|aside|noscript)[\s\S]*?<\/\1>/gi,
      "",
    );

  const body = htmlToMarkdown(stripped);
  const headings = walkMarkdownHeadings(body);
  return { format: "html", frontmatter, body, headings };
}

function htmlToMarkdown(input: string): string {
  let out = input
    .replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi, (_m, level, text) => {
      const hashes = "#".repeat(Number(level));
      return `\n\n${hashes} ${stripTags(text).trim()}\n\n`;
    })
    .replace(/<\/(p|div|li|tr|section|article)>/gi, "\n\n")
    .replace(/<br\s*\/?>(?!\n)/gi, "\n");
  out = stripTags(out);
  out = decodeHtmlEntities(out);
  return out.replace(/\n{3,}/g, "\n\n").trim();
}

function stripTags(input: string): string {
  return input.replace(/<[^>]+>/g, "");
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ");
}
