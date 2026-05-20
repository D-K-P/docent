/**
 * Loads and structurally validates `registry.json`.
 *
 * Each entry declares: name, description, approved_domains, substrates,
 * tier, homepage. The `substrates` array is the per-slug substrate list
 * (multi-substrate per source) — `llms-txt`, `sitemap`, `types`, and
 * future kinds. At least one substrate is required. Slugs are lowercase
 * letters / digits / hyphens. Anything malformed throws `RegistryError`
 * at startup so a bad registry can't be silently shipped.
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

/**
 * A substrate is one shape of vendor-published evidence. Multiple
 * substrates per slug are supported and merged at search time. Each
 * substrate kind has its own host allowlist baked into the substrate
 * impl (e.g. `types` always fetches from npm + unpkg) — that's
 * additive to `approved_domains` on the registry entry.
 */
export type Substrate =
  | { kind: "llms-txt"; url: string }
  | { kind: "sitemap"; url: string }
  | { kind: "types"; npm: string };

export type SubstrateKind = Substrate["kind"];

export type RegistryEntry = {
  name: string;
  description: string;
  approved_domains: ApprovedDomain[];
  substrates: Substrate[];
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

function requireHttps(slug: string, where: string, raw: unknown): string {
  if (typeof raw !== "string" || !/^https:\/\//.test(raw)) {
    throw new RegistryError(`Entry "${slug}" ${where}: expected an https URL.`);
  }
  return raw;
}

/**
 * Reject hosts that would point a fetch at the operator's own machine
 * or cloud-provider metadata services. Real vendor docs use DNS
 * hostnames; an IP literal or `localhost` in approved_domains is almost
 * always a registry-PR mistake (or a malicious one) and the SSRF blast
 * radius is large enough that we'd rather refuse loudly at validation
 * than discover the issue at runtime.
 *
 * Catches:
 *   - Any IPv4 literal (real vendor hosts use DNS, so blanket-rejecting
 *     IPv4 has no false positives).
 *   - Any IPv6 literal (DNS hostnames cannot contain `:`).
 *   - `localhost` and any subdomain of it.
 */
function isUnsafeHost(host: string): boolean {
  const lower = host.toLowerCase().replace(/\.$/, "");
  if (lower === "localhost" || lower.endsWith(".localhost")) return true;
  if (/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(lower)) return true;
  if (lower.includes(":")) return true;
  return false;
}

function requireNpmName(slug: string, where: string, raw: unknown): string {
  if (typeof raw !== "string" || raw.length === 0) {
    throw new RegistryError(`Entry "${slug}" ${where}: expected a non-empty npm package name.`);
  }
  if (!/^(?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/i.test(raw)) {
    throw new RegistryError(`Entry "${slug}" ${where}: invalid npm package name "${raw}".`);
  }
  return raw;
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

function validateSubstrate(slug: string, idx: number, raw: unknown): Substrate {
  if (!isObject(raw)) {
    throw new RegistryError(`Entry "${slug}".substrates[${idx}] must be an object.`);
  }
  const kind = raw.kind;
  if (kind === "llms-txt") {
    return { kind, url: requireHttps(slug, `substrates[${idx}].url`, raw.url) };
  }
  if (kind === "sitemap") {
    return { kind, url: requireHttps(slug, `substrates[${idx}].url`, raw.url) };
  }
  if (kind === "types") {
    return { kind, npm: requireNpmName(slug, `substrates[${idx}].npm`, raw.npm) };
  }
  throw new RegistryError(
    `Entry "${slug}".substrates[${idx}].kind must be one of "llms-txt", "sitemap", "types".`,
  );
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

  const substrates_raw = raw.substrates;
  if (!Array.isArray(substrates_raw) || substrates_raw.length === 0) {
    throw new RegistryError(
      `Entry "${slug}".substrates must be a non-empty array of substrate objects.`,
    );
  }
  const substrates = substrates_raw.map((s, i) => validateSubstrate(slug, i, s));

  const seenKinds = new Set<SubstrateKind>();
  for (const s of substrates) {
    if (seenKinds.has(s.kind)) {
      throw new RegistryError(
        `Entry "${slug}" declares "${s.kind}" substrate more than once.`,
      );
    }
    seenKinds.add(s.kind);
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
        if (isUnsafeHost(d)) {
          throw new RegistryError(
            `Entry "${slug}".approved_domains: refusing host "${d}" — IP literals, loopback, and localhost are not allowed.`,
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
        if (isUnsafeHost(host)) {
          throw new RegistryError(
            `Entry "${slug}".approved_domains[].host: refusing "${host}" — IP literals, loopback, and localhost are not allowed.`,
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

  const tier = raw.tier;
  if (tier !== "official" && tier !== "community") {
    throw new RegistryError(`Entry "${slug}".tier must be "official" or "community".`);
  }

  const entry: RegistryEntry = {
    name,
    description,
    approved_domains,
    substrates,
    tier,
    homepage,
  };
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

/**
 * Convenience: find a substrate of a given kind on an entry, or undefined.
 */
export function findSubstrate<K extends SubstrateKind>(
  entry: RegistryEntry,
  kind: K,
): Extract<Substrate, { kind: K }> | undefined {
  return entry.substrates.find(
    (s): s is Extract<Substrate, { kind: K }> => s.kind === kind,
  );
}
