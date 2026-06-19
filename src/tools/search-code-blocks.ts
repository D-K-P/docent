/**
 * Tool: find code blocks in one source. v0.2 runs against the source's
 * `types` substrate (each .d.ts export is a structured code block by
 * construction — name, signature, JSDoc). Returns ranked symbol hits
 * with citations to the live unpkg URL at the resolved version.
 *
 * Sources without a `types` substrate are refused with a friendly
 * pointer at `search_pages` — the alternative path (filtering
 * search_pages results to outlines with code_blocks_est > 0) is a
 * fan-out shape and will land alongside an Explicit Batch Fetch
 * carve-out in a later release.
 */
import { findSubstrate, type Registry } from "../registry.js";
import { ToolError } from "../tool-error.js";
import { resolveSource } from "../pipeline-helpers.js";
import { MAX_SEARCH_RESULTS, FOCUSED_SEARCH_RESULTS, DOMINANCE_RATIO } from "../limits.js";
import {
  loadTypesIndex,
  searchSymbols,
  type TypeSymbolKind,
  type TypesCache,
  type SymbolHit,
} from "../types-substrate.js";
import type { Fetcher } from "../fetcher.js";
import type { SourceHealth } from "../source-health.js";
import type { Coverage } from "./search-pages.js";

export type CodeBlockHit = {
  symbol: string;
  kind: TypeSymbolKind;
  signature: string;
  jsdoc?: string;
  from_file: string;
  source_url: string;
  score: number;
};

export type SearchCodeBlocksResult = {
  source: string;
  source_url: string;
  tier: "official" | "community";
  via: "types";
  fetched_at: string;
  package: string;
  version: string;
  query: string;
  total_symbols: number;
  hits: CodeBlockHit[];
  coverage: Coverage;
  coverage_reason: string;
};

export type SearchCodeBlocksInput = {
  slug: string;
  query: string;
  registry: Registry;
  inScope: ReadonlyArray<string>;
  typesCache: TypesCache;
  health?: SourceHealth;
  fetcher?: Fetcher;
};

function classifyCoverage(
  hitCount: number,
  topScore: number,
  totalSymbols: number,
): { coverage: Coverage; reason: string } {
  if (hitCount === 0 || totalSymbols === 0) {
    return {
      coverage: "none",
      reason: "No symbols in the types substrate matched the query.",
    };
  }
  if (topScore >= 4) {
    return {
      coverage: "strong",
      reason: `Top hit matches the query exactly (score ${topScore}) across ${hitCount} candidate(s).`,
    };
  }
  return {
    coverage: "weak",
    reason: `Top hit only matches the query loosely (score ${topScore}). The symbol probably isn't in current types.`,
  };
}

export async function searchCodeBlocks(
  input: SearchCodeBlocksInput,
): Promise<SearchCodeBlocksResult> {
  if (!input.query || input.query.trim().length === 0) {
    throw new ToolError(
      "missing_query",
      "search_code_blocks needs a `query`. Pass the symbol name or keywords from the user's question.",
    );
  }

  const { entry } = resolveSource(input.slug, input.registry, input.inScope);
  const typesSub = findSubstrate(entry, "types");
  if (!typesSub) {
    throw new ToolError(
      "no_types_substrate",
      `Source "${input.slug}" has no types substrate. ` +
        `search_code_blocks runs against published .d.ts files; for sources without one, use search_pages with code-block-relevant queries instead.`,
    );
  }

  const { index, fetchedAt } = await loadTypesIndex({
    slug: input.slug,
    npmPackage: typesSub.npm,
    cache: input.typesCache,
    health: input.health,
    fetcher: input.fetcher,
  });

  const all: SymbolHit[] = searchSymbols(index, input.query, MAX_SEARCH_RESULTS);

  // Auto-narrow when one hit clearly dominates: same dominance rule as
  // search_pages. Keeps "exact symbol" queries from returning padding.
  const top = all[0]?.score ?? 0;
  const runner = all[1]?.score ?? 0;
  const cap =
    top >= runner * DOMINANCE_RATIO ? FOCUSED_SEARCH_RESULTS : MAX_SEARCH_RESULTS;
  const sliced = all.slice(0, cap);

  const hits: CodeBlockHit[] = sliced.map(({ symbol, score }) => {
    const hit: CodeBlockHit = {
      symbol: symbol.name,
      kind: symbol.kind,
      signature: symbol.signature,
      from_file: symbol.from_file,
      source_url: symbol.source_url,
      score,
    };
    if (symbol.jsdoc) hit.jsdoc = symbol.jsdoc;
    return hit;
  });

  const cov = classifyCoverage(hits.length, top, index.symbols.length);

  return {
    source: entry.name,
    source_url: index.base_url,
    tier: entry.tier,
    via: "types",
    fetched_at: fetchedAt.toISOString(),
    package: index.package,
    version: index.version,
    query: input.query,
    total_symbols: index.symbols.length,
    hits,
    coverage: cov.coverage,
    coverage_reason: cov.reason,
  };
}
