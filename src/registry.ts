/**
 * Loads and structurally validates `registry.json`.
 *
 * Strict: every entry must declare name, description, an https `llms_txt_url`,
 * non-empty `approved_domains` (string array), `source_type: "llms-txt"`,
 * `tier: "official"`, and an http(s) homepage. Slugs are
 * lowercase-letters-digits-hyphens only. Anything else throws `RegistryError`
 * at startup so a bad registry can't be silently shipped.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

export type RegistryEntry = {
  name: string;
  description: string;
  llms_txt_url: string;
  approved_domains: string[];
  source_type: "llms-txt";
  tier: "official";
  homepage: string;
};

export type Registry = Record<string, RegistryEntry>;

const REQUIRED_KEYS: ReadonlyArray<keyof RegistryEntry> = [
  "name",
  "description",
  "llms_txt_url",
  "approved_domains",
  "source_type",
  "tier",
  "homepage",
];

export class RegistryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RegistryError";
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validateEntry(slug: string, raw: unknown): RegistryEntry {
  if (!isObject(raw)) {
    throw new RegistryError(`Entry "${slug}" must be an object.`);
  }

  for (const key of REQUIRED_KEYS) {
    if (!(key in raw)) {
      throw new RegistryError(`Entry "${slug}" missing required key: ${key}.`);
    }
  }

  const {
    name,
    description,
    llms_txt_url,
    approved_domains,
    source_type,
    tier,
    homepage,
  } = raw;

  if (typeof name !== "string" || name.length === 0) {
    throw new RegistryError(`Entry "${slug}".name must be a non-empty string.`);
  }
  if (typeof description !== "string" || description.length === 0) {
    throw new RegistryError(`Entry "${slug}".description must be a non-empty string.`);
  }
  if (typeof llms_txt_url !== "string" || !/^https:\/\//.test(llms_txt_url)) {
    throw new RegistryError(`Entry "${slug}".llms_txt_url must be an https URL.`);
  }
  if (
    !Array.isArray(approved_domains) ||
    approved_domains.length === 0 ||
    !approved_domains.every((d) => typeof d === "string" && d.length > 0)
  ) {
    throw new RegistryError(
      `Entry "${slug}".approved_domains must be a non-empty array of host strings.`,
    );
  }
  if (source_type !== "llms-txt") {
    throw new RegistryError(`Entry "${slug}".source_type must be "llms-txt" (v1).`);
  }
  if (tier !== "official") {
    throw new RegistryError(`Entry "${slug}".tier must be "official" (v1).`);
  }
  if (typeof homepage !== "string" || !/^https?:\/\//.test(homepage)) {
    throw new RegistryError(`Entry "${slug}".homepage must be an http(s) URL.`);
  }

  return {
    name,
    description,
    llms_txt_url,
    approved_domains: approved_domains as string[],
    source_type,
    tier,
    homepage,
  };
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
