/**
 * Loads `./docent.json` from the project working directory if present.
 *
 * Returns the user-declared list of in-scope API slugs, filtered against the
 * known registry. Unknown slugs are surfaced separately so the caller can warn
 * without crashing. Absent file = no filter; all registered APIs in scope.
 */
import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";

export type DocentConfig = {
  apis: string[];
};

export type LoadResult = {
  /** Slugs the user has explicitly opted into; null = no config, all in scope. */
  apis: string[] | null;
  /** Path that was read (for diagnostics). */
  path: string | null;
  /** Slugs in the config file that don't exist in the registry. */
  unknown: string[];
};

const CONFIG_FILE = "docent.json";

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function loadDocentConfig(
  registrySlugs: ReadonlyArray<string>,
  cwd: string = process.cwd(),
): LoadResult {
  const path = resolve(cwd, CONFIG_FILE);
  if (!existsSync(path)) {
    return { apis: null, path: null, unknown: [] };
  }

  const raw = readFileSync(path, "utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(
      `Could not parse ${path} as JSON: ${(err as Error).message}`,
    );
  }
  if (!isObject(parsed)) {
    throw new Error(`${path} must contain a JSON object.`);
  }
  if (!Array.isArray(parsed.apis)) {
    throw new Error(`${path}: "apis" must be an array of slug strings.`);
  }
  if (!parsed.apis.every((s) => typeof s === "string")) {
    throw new Error(`${path}: every entry in "apis" must be a string.`);
  }

  const requested = parsed.apis as string[];
  const known = new Set(registrySlugs);
  const apis = requested.filter((s) => known.has(s));
  const unknown = requested.filter((s) => !known.has(s));

  return { apis, path, unknown };
}
