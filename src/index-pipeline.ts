/**
 * Index-level pipeline: fetch the source's `llms.txt`, scan for injection,
 * parse it, cache the parsed result. Used by both `get_doc_index` and
 * `search_doc_pages` so the order of trust checks is identical and each
 * source is fetched at most once per session.
 *
 * Mirrors the page-pipeline shape so trust gates and caching behaviour
 * stay symmetrical between index-level and page-level reads.
 */
import type { Registry } from "./registry.js";
import { fetchText as defaultFetchText, FetchError, type Fetcher } from "./fetcher.js";
import { parseLlmsTxt, type ParsedIndex } from "./parser.js";
import { scanForInjection } from "./injection-scan.js";
import { ToolError } from "./tool-error.js";

export type IndexCache = Map<string, ParsedIndex>;

export type LoadIndexInput = {
  slug: string;
  registry: Registry;
  inScope: ReadonlyArray<string>;
  cache: IndexCache;
  fetcher?: Fetcher;
};

export type LoadedIndex = {
  slug: string;
  parsed: ParsedIndex;
  source: string;
};

export async function loadIndex({
  slug,
  registry,
  inScope,
  cache,
  fetcher = defaultFetchText,
}: LoadIndexInput): Promise<LoadedIndex> {
  if (!inScope.includes(slug)) {
    throw new ToolError(
      `Source "${slug}" is not in scope. Call list_docs to see available sources.`,
    );
  }
  const entry = registry[slug];
  if (!entry) {
    throw new ToolError(`Unknown source slug: "${slug}".`);
  }
  const llmsTxtUrl = entry.llms_txt_url;
  if (!llmsTxtUrl) {
    throw new ToolError(
      `Source "${slug}" has no llms_txt_url registered. Use search_site_pages instead, or call list_docs to see which sources support llms.txt.`,
    );
  }

  let parsed = cache.get(slug);
  if (!parsed) {
    let raw: string;
    try {
      raw = await fetcher(llmsTxtUrl);
    } catch (err) {
      const msg = err instanceof FetchError ? err.message : (err as Error).message;
      throw new ToolError(`Could not fetch ${llmsTxtUrl}: ${msg}`);
    }

    // The index itself can be hostile; scan before parsing.
    const scan = scanForInjection(raw);
    if (scan.hit) {
      const names = scan.matches.map((m) => m.pattern).join(", ");
      throw new ToolError(
        `Refusing to return ${llmsTxtUrl} — injection patterns detected (${names}). ` +
          `This is being investigated; check the registry health issue tracker.`,
      );
    }

    parsed = parseLlmsTxt(raw);
    cache.set(slug, parsed);
  }

  return {
    slug,
    parsed,
    source: llmsTxtUrl,
  };
}
