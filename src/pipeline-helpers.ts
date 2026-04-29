/**
 * Shared pipeline plumbing used by index-pipeline, sitemap-pipeline, and
 * page-pipeline. Each public tool's pipeline is otherwise just "fetch +
 * scan + parse + cache"; pulling the trust gates here keeps a single
 * place to read.
 */
import type { Registry, RegistryEntry } from "./registry.js";
import { FetchError, type Fetcher } from "./fetcher.js";
import { scanForInjection } from "./injection-scan.js";
import { ToolError } from "./tool-error.js";

export type ResolvedSource = { entry: RegistryEntry };

/**
 * Validates that `slug` is in the project's scope and returns its registry
 * entry. Throws ToolError(out_of_scope) or ToolError(unknown_slug) otherwise.
 */
export function resolveSource(
  slug: string,
  registry: Registry,
  inScope: ReadonlyArray<string>,
): ResolvedSource {
  if (!inScope.includes(slug)) {
    throw new ToolError(
      "out_of_scope",
      `Source "${slug}" is not in scope. Call list_docs to see available sources.`,
    );
  }
  const entry = registry[slug];
  if (!entry) {
    throw new ToolError("unknown_slug", `Unknown source slug: "${slug}".`);
  }
  return { entry };
}

/**
 * Fetches a URL and runs the injection scan. Wraps fetcher errors in
 * ToolError(fetch_failed) and refused-on-injection in
 * ToolError(injection_detected). Returns the body on success.
 */
export async function fetchAndScan(
  url: string,
  fetcher: Fetcher,
): Promise<string> {
  let raw: string;
  try {
    raw = await fetcher(url);
  } catch (err) {
    const msg = err instanceof FetchError ? err.message : (err as Error).message;
    throw new ToolError("fetch_failed", `Could not fetch ${url}: ${msg}`);
  }
  const scan = scanForInjection(raw);
  if (scan.hit) {
    const names = scan.matches.map((m) => m.pattern).join(", ");
    throw new ToolError(
      "injection_detected",
      `Refusing to return ${url} — injection patterns detected (${names}).`,
    );
  }
  return raw;
}
