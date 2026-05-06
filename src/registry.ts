/**
 * Loads and structurally validates `registry.json`.
 *
 * Each entry must declare name, description, approved_domains, source_type,
 * tier, homepage, AND at least one of {llms_txt_url, sitemap_url}. Both
 * ingestion URLs are accepted simultaneously when a vendor publishes both.
 * Slugs are lowercase-letters-digits-hyphens only. Anything malformed
 * throws `RegistryError` at startup so a bad registry can't be silently
 * shipped.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

/**
 * Either a bare host (any path under that host is allowed) or a host
 * scoped to a path prefix. The scoped form lets a registry entry pull
 * primary sources off a vendor's GitHub org or trust subdomain without
 * opening that whole host to the source — e.g. `github.com/triggerdotdev/`
 * for LICENSE / CHANGELOG, without granting access to the rest of GitHub.
 */
export type ApprovedDomain = string | { host: string; path_prefix: string };

export type RegistryEntry = {
  name: string;
  description: string;
  llms_txt_url?: string;
  sitemap_url?: string;
  approved_domains: ApprovedDomain[];
  source_type: "llms-txt" | "sitemap";
  tier: "official" | "community";
  homepage: string;
  path_include?: string[];
  path_exclude?: string[];
};

export type Registry = Record<string, RegistryEntry>;

export class RegistryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RegistryError";
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireString(slug: string, e: Record<string, unknown>, key: string): string {
  const v = e[key];
  if (typeof v !== "string" || v.length === 0) {
    throw new RegistryError(`Entry "${slug}".${key} must be a non-empty string.`);
  }
  return v;
}

function optionalHttps(slug: string, e: Record<string, unknown>, key: string): string | undefined {
  const v = e[key];
  if (v === undefined) return undefined;
  if (typeof v !== "string") {
    throw new RegistryError(`Entry "${slug}".${key} must be a string.`);
  }
  if (!/^https:\/\//.test(v)) {
    throw new RegistryError(`Entry "${slug}".${key} must be an https URL.`);
  }
  return v;
}

function optionalStringArray(
  slug: string,
  e: Record<string, unknown>,
  key: string,
): string[] | undefined {
  const v = e[key];
  if (v === undefined) return undefined;
  if (
    !Array.isArray(v) ||
    v.length === 0 ||
    !v.every((x) => typeof x === "string" && x.length > 0)
  ) {
    throw new RegistryError(
      `Entry "${slug}".${key} must be a non-empty array of strings.`,
    );
  }
  return v as string[];
}

function validateEntry(slug: string, raw: unknown): RegistryEntry {
  if (!isObject(raw)) {
    throw new RegistryError(`Entry "${slug}" must be an object.`);
  }

  const name = requireString(slug, raw, "name");
  const description = requireString(slug, raw, "description");
  const homepage = (() => {
    const v = raw.homepage;
    if (typeof v !== "string" || !/^https?:\/\//.test(v)) {
      throw new RegistryError(`Entry "${slug}".homepage must be an http(s) URL.`);
    }
    return v;
  })();

  const llms_txt_url = optionalHttps(slug, raw, "llms_txt_url");
  const sitemap_url = optionalHttps(slug, raw, "sitemap_url");
  if (!llms_txt_url && !sitemap_url) {
    throw new RegistryError(
      `Entry "${slug}" needs at least one of llms_txt_url or sitemap_url.`,
    );
  }

  const approved_domains_raw = raw.approved_domains;
  if (!Array.isArray(approved_domains_raw) || approved_domains_raw.length === 0) {
    throw new RegistryError(
      `Entry "${slug}".approved_domains must be a non-empty array of host strings or { host, path_prefix } objects.`,
    );
  }
  const approved_domains: ApprovedDomain[] = approved_domains_raw.map(
    (d): ApprovedDomain => {
      if (typeof d === "string") {
        if (d.length === 0) {
          throw new RegistryError(
            `Entry "${slug}".approved_domains entries must be non-empty.`,
          );
        }
        return d;
      }
      if (isObject(d)) {
        const host = d.host;
        const path_prefix = d.path_prefix;
        if (typeof host !== "string" || host.length === 0) {
          throw new RegistryError(
            `Entry "${slug}".approved_domains[].host must be a non-empty string.`,
          );
        }
        if (typeof path_prefix !== "string" || !path_prefix.startsWith("/")) {
          throw new RegistryError(
            `Entry "${slug}".approved_domains[].path_prefix must be a string starting with "/".`,
          );
        }
        return { host, path_prefix };
      }
      throw new RegistryError(
        `Entry "${slug}".approved_domains entries must be strings or { host, path_prefix } objects.`,
      );
    },
  );

  const source_type = raw.source_type;
  if (source_type !== "llms-txt" && source_type !== "sitemap") {
    throw new RegistryError(
      `Entry "${slug}".source_type must be "llms-txt" or "sitemap".`,
    );
  }

  const tier = raw.tier;
  if (tier !== "official" && tier !== "community") {
    throw new RegistryError(`Entry "${slug}".tier must be "official" or "community".`);
  }

  const entry: RegistryEntry = {
    name,
    description,
    approved_domains,
    source_type,
    tier,
    homepage,
  };
  if (llms_txt_url) entry.llms_txt_url = llms_txt_url;
  if (sitemap_url) entry.sitemap_url = sitemap_url;
  const path_include = optionalStringArray(slug, raw, "path_include");
  if (path_include) entry.path_include = path_include;
  const path_exclude = optionalStringArray(slug, raw, "path_exclude");
  if (path_exclude) entry.path_exclude = path_exclude;
  return entry;
}

export function validateRegistry(raw: unknown): Registry {
  if (!isObject(raw)) {
    throw new RegistryError("registry.json must contain a JSON object at the top level.");
  }

  const out: Registry = {};
  for (const [slug, value] of Object.entries(raw)) {
    if (!/^[a-z0-9-]+$/.test(slug)) {
      throw new RegistryError(
        `Slug "${slug}" must contain only lowercase letters, digits, and hyphens.`,
      );
    }
    out[slug] = validateEntry(slug, value);
  }
  return out;
}

export function defaultRegistryPath(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return resolve(here, "..", "registry.json");
}

export function loadRegistry(path: string = defaultRegistryPath()): Registry {
  const raw = readFileSync(path, "utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new RegistryError(
      `Could not parse ${path} as JSON: ${(err as Error).message}`,
    );
  }
  return validateRegistry(parsed);
}
