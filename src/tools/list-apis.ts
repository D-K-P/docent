/**
 * Tool: returns slug + name + description + homepage for each in-scope API.
 *
 * No network call. The in-scope set is decided once at server start by the
 * `docent.json` loader; this function just intersects it with the registry.
 */
import type { Registry } from "../registry.js";

export type ApiSummary = {
  slug: string;
  name: string;
  description: string;
  homepage: string;
};

export function listApis(
  registry: Registry,
  inScope: ReadonlyArray<string>,
): ApiSummary[] {
  return inScope
    .filter((slug) => slug in registry)
    .map((slug) => {
      const entry = registry[slug]!;
      return {
        slug,
        name: entry.name,
        description: entry.description,
        homepage: entry.homepage,
      };
    });
}
