/**
 * Tool: returns slug + name + description + homepage for each in-scope
 * doc source.
 *
 * No network call. The in-scope set is decided once at server start by the
 * `docent.json` loader; this function just intersects it with the registry.
 */
import type { Registry } from "../registry.js";

export type DocSummary = {
  slug: string;
  name: string;
  description: string;
  homepage: string;
};

export function listDocs(
  registry: Registry,
  inScope: ReadonlyArray<string>,
): DocSummary[] {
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
