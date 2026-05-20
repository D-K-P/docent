/**
 * Loads `./docent.json` from the project working directory if present.
 *
 * Two pieces of state come back:
 *   - the user-declared list of in-scope slugs (filtered against the
 *     active registry by the caller, since the registry might itself
 *     have been extended via `extends`);
 *   - the optional `extends` path pointing at a sibling registry file
 *     (private SDKs, internal docs) to merge in on top of the bundled
 *     one.
 *
 * Absent file = no filter; all registered APIs in scope, no extension.
 */
import { readFileSync, existsSync } from "node:fs";
import { resolve, dirname, relative, isAbsolute, sep } from "node:path";

const CONFIG_FILE = "docent.json";

export type DocentConfig = {
  /** Slug allowlist; null = no filter (every registered source in scope). */
  rawApis: string[] | null;
  /** Resolved absolute path of an extension registry, if declared. */
  extendsPath: string | null;
  /** Path that was read (for diagnostics). */
  path: string | null;
};

export type ScopeResult = {
  apis: string[] | null;
  unknown: string[];
};

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * Reads docent.json (if present) and returns its raw structure. Doesn't
 * load the extension registry — that's the caller's job, since we may
 * need to assemble the merged registry before we can validate the slug
 * allowlist against it.
 */
export function loadDocentConfig(cwd: string = process.cwd()): DocentConfig {
  const path = resolve(cwd, CONFIG_FILE);
  if (!existsSync(path)) {
    return { rawApis: null, extendsPath: null, path: null };
  }

  const raw = readFileSync(path, "utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`Could not parse ${path} as JSON: ${(err as Error).message}`);
  }
  if (!isObject(parsed)) {
    throw new Error(`${path} must contain a JSON object.`);
  }

  let rawApis: string[] | null = null;
  if (parsed.apis !== undefined) {
    if (!Array.isArray(parsed.apis)) {
      throw new Error(`${path}: "apis" must be an array of slug strings.`);
    }
    if (!parsed.apis.every((s) => typeof s === "string")) {
      throw new Error(`${path}: every entry in "apis" must be a string.`);
    }
    rawApis = parsed.apis as string[];
  }

  let extendsPath: string | null = null;
  if (parsed.extends !== undefined) {
    if (typeof parsed.extends !== "string" || parsed.extends.length === 0) {
      throw new Error(
        `${path}: "extends" must be a non-empty string path to a sibling registry JSON.`,
      );
    }
    if (isAbsolute(parsed.extends)) {
      throw new Error(
        `${path}: "extends" must be a relative path inside the project, got absolute "${parsed.extends}".`,
      );
    }
    const projectRoot = dirname(path);
    const resolved = resolve(projectRoot, parsed.extends);
    // The resolved path must stay under the project root. `path.relative`
    // returns a `..`-prefixed string when the target is outside, which is
    // the cheapest portable check.
    const rel = relative(projectRoot, resolved);
    if (rel === "" || rel.startsWith(".." + sep) || rel === "..") {
      throw new Error(
        `${path}: "extends" path "${parsed.extends}" escapes the project root.`,
      );
    }
    if (!existsSync(resolved)) {
      throw new Error(`${path}: extends path "${parsed.extends}" does not exist (looked at ${resolved}).`);
    }
    extendsPath = resolved;
  }

  return { rawApis, extendsPath, path };
}

/**
 * Filters the user's slug allowlist against a known set of registered
 * slugs (typically the union of bundled + extension registries). Returns
 * the kept slugs and any unknowns the caller can warn about.
 */
export function resolveScope(
  rawApis: string[] | null,
  registeredSlugs: ReadonlyArray<string>,
): ScopeResult {
  if (rawApis === null) return { apis: null, unknown: [] };
  const known = new Set(registeredSlugs);
  const apis = rawApis.filter((s) => known.has(s));
  const unknown = rawApis.filter((s) => !known.has(s));
  return { apis, unknown };
}
