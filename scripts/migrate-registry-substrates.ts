/**
 * One-shot migration: registry.json `source_type` + `llms_txt_url` +
 * `sitemap_url` → `substrates: Substrate[]`. Run once; delete after.
 *
 * trigger-dev gets the types substrate added inline so v0.2's dogfood
 * substrate has a registry home from day 1.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const path = resolve(here, "..", "registry.json");
const raw = JSON.parse(readFileSync(path, "utf8")) as Record<string, Record<string, unknown>>;

const out: Record<string, Record<string, unknown>> = {};

for (const [slug, entry] of Object.entries(raw)) {
  const substrates: Array<Record<string, unknown>> = [];

  if (typeof entry.llms_txt_url === "string") {
    substrates.push({ kind: "llms-txt", url: entry.llms_txt_url });
  }
  if (typeof entry.sitemap_url === "string") {
    substrates.push({ kind: "sitemap", url: entry.sitemap_url });
  }

  if (slug === "trigger-dev") {
    substrates.push({ kind: "types", npm: "@trigger.dev/sdk" });
  }

  if (substrates.length === 0) {
    throw new Error(`no substrates derived for "${slug}"`);
  }

  const migrated: Record<string, unknown> = {
    name: entry.name,
    description: entry.description,
    approved_domains: entry.approved_domains,
    substrates,
    tier: entry.tier,
    homepage: entry.homepage,
  };
  if (entry.path_include) migrated.path_include = entry.path_include;
  if (entry.path_exclude) migrated.path_exclude = entry.path_exclude;

  out[slug] = migrated;
}

writeFileSync(path, JSON.stringify(out, null, 2) + "\n", "utf8");
console.log(`migrated ${Object.keys(out).length} entries`);
