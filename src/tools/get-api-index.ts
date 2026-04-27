/**
 * Tool: fetches an API's `llms.txt`, scans for injection, parses to JSON, and
 * caches the parsed index for the lifetime of the MCP session.
 *
 * Three response modes, decided by inputs:
 *   - default (no `section`, no `query`): table of contents — section names
 *     and entry counts only. Stays small even for indexes with thousands of
 *     entries.
 *   - `section`: full entry list filtered to one section.
 *   - `query`: case-insensitive AND-match over title + section + description,
 *     across all sections (or scoped to `section` if both are passed).
 *
 * Filtered entry lists are capped at MAX_FILTERED_ENTRIES with a `truncated`
 * flag so the model can narrow further. Refuses early on out-of-scope or
 * unknown slugs, and on unknown section names (with the available sections in
 * the error so the model can correct itself).
 */
import type { Registry } from "../registry.js";
import { fetchText as defaultFetchText, FetchError } from "../fetcher.js";
import {
  parseLlmsTxt,
  type IndexEntry,
  type ParsedIndex,
} from "../parser.js";
import { scanForInjection } from "../injection-scan.js";

export class ToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ToolError";
  }
}

export type IndexCache = Map<string, ParsedIndex>;

export type Fetcher = (url: string) => Promise<string>;

export type GetApiIndexInput = {
  slug: string;
  registry: Registry;
  inScope: ReadonlyArray<string>;
  cache: IndexCache;
  section?: string;
  query?: string;
  fetcher?: Fetcher;
};

export type SectionSummary = {
  name: string;
  count: number;
};

export type GetApiIndexResult = {
  api: string;
  source: string;
  title: string;
  summary: string;
  totalEntries: number;
  sections: SectionSummary[];
  entries?: IndexEntry[];
  filter?: { section?: string; query?: string };
  truncated?: true;
};

const MAX_FILTERED_ENTRIES = 100;

function summarizeSections(entries: ReadonlyArray<IndexEntry>): SectionSummary[] {
  const order: string[] = [];
  const counts = new Map<string, number>();
  for (const e of entries) {
    if (!counts.has(e.section)) {
      order.push(e.section);
      counts.set(e.section, 0);
    }
    counts.set(e.section, counts.get(e.section)! + 1);
  }
  return order.map((name) => ({ name, count: counts.get(name)! }));
}

function scoreQuery(
  entry: IndexEntry,
  tokens: ReadonlyArray<string>,
): number {
  // The URL is in the haystack on purpose: many vendors ship llms.txt with
  // bare `- [Title](URL)` lines (no descriptions), and the URL path carries
  // semantic structure the title doesn't (e.g. `/integrations/.../qdrant/`).
  const haystack = `${entry.section} ${entry.title} ${entry.description} ${entry.url}`.toLowerCase();
  let score = 0;
  for (const t of tokens) {
    if (haystack.includes(t)) score++;
  }
  return score;
}

export async function getApiIndex({
  slug,
  registry,
  inScope,
  cache,
  section,
  query,
  fetcher = defaultFetchText,
}: GetApiIndexInput): Promise<GetApiIndexResult> {
  if (!inScope.includes(slug)) {
    throw new ToolError(
      `API "${slug}" is not in scope. Call list_apis to see available APIs.`,
    );
  }
  const entry = registry[slug];
  if (!entry) {
    throw new ToolError(`Unknown API slug: "${slug}".`);
  }

  let parsed = cache.get(slug);
  if (!parsed) {
    let raw: string;
    try {
      raw = await fetcher(entry.llms_txt_url);
    } catch (err) {
      const msg = err instanceof FetchError ? err.message : (err as Error).message;
      throw new ToolError(`Could not fetch ${entry.llms_txt_url}: ${msg}`);
    }

    // The index itself can be hostile; scan before parsing.
    const scan = scanForInjection(raw);
    if (scan.hit) {
      const names = scan.matches.map((m) => m.pattern).join(", ");
      throw new ToolError(
        `Refusing to return ${entry.llms_txt_url} — injection patterns detected (${names}). ` +
          `This is being investigated; check the registry health issue tracker.`,
      );
    }

    parsed = parseLlmsTxt(raw);
    cache.set(slug, parsed);
  }

  const sections = summarizeSections(parsed.entries);
  const totalEntries = parsed.entries.length;

  const base = {
    api: entry.name,
    source: entry.llms_txt_url,
    title: parsed.title,
    summary: parsed.summary,
    totalEntries,
    sections,
  };

  if (!section && !query) {
    return base;
  }

  let resolvedSection: string | undefined;
  if (section) {
    const known = sections.find(
      (s) => s.name.toLowerCase() === section.toLowerCase(),
    );
    if (!known) {
      const sample = sections
        .slice(0, 10)
        .map((s) => `"${s.name}"`)
        .join(", ");
      throw new ToolError(
        `Unknown section "${section}" for ${entry.name}. ` +
          `Known sections include: ${sample}${sections.length > 10 ? ", …" : ""}. ` +
          `Call get_api_index with no section to see all section names.`,
      );
    }
    resolvedSection = known.name;
  }

  let filtered: IndexEntry[] = parsed.entries;
  if (resolvedSection) {
    filtered = filtered.filter((e) => e.section === resolvedSection);
  }
  if (query) {
    const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (tokens.length > 0) {
      const scored = filtered
        .map((entry) => ({ entry, score: scoreQuery(entry, tokens) }))
        .filter((s) => s.score > 0);
      // Stable sort: higher score first; ties keep original index order.
      scored.sort((a, b) => b.score - a.score);
      filtered = scored.map((s) => s.entry);
    }
  }

  const truncated = filtered.length > MAX_FILTERED_ENTRIES;
  const entries = truncated ? filtered.slice(0, MAX_FILTERED_ENTRIES) : filtered;

  const result: GetApiIndexResult = {
    ...base,
    entries,
    filter: {
      ...(resolvedSection ? { section: resolvedSection } : {}),
      ...(query ? { query } : {}),
    },
  };
  if (truncated) {
    result.truncated = true;
  }
  return result;
}
