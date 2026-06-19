/**
 * Tool: returns slug + name + description + homepage + substrates for
 * each in-scope doc source.
 *
 * No network call. The in-scope set is decided once at server start by the
 * `docent.json` loader; this function just intersects it with the registry.
 */
import type { Registry, SubstrateKind } from "../registry.js";

export type DocSummary = {
  slug: string;
  name: string;
  description: string;
  homepage: string;
  tier: "official" | "community";
  substrates: SubstrateKind[];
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
        tier: entry.tier,
        substrates: entry.substrates.map((s) => s.kind),
      };
    });
}
