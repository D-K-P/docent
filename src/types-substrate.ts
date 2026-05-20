/**
 * Types substrate: turns an npm package's `.d.ts` files into a searchable
 * symbol index. Powers `search_code_blocks` and the `via: "types"` lane
 * of `search_pages`.
 *
 * Pipeline per slug:
 *   1. Resolve `latest` version from `registry.npmjs.org`.
 *   2. Read the package's types entry (`types` / `typings` / `main` field).
 *   3. Fetch entry `.d.ts` from `unpkg.com`, parse with @babel/parser.
 *   4. Walk `export` declarations and `export ... from './...'` re-exports,
 *      one level deep, to flatten the public surface.
 *   5. Cache the resulting symbol index per-session.
 *
 * Hosts are baked in: registry.npmjs.org + unpkg.com. The substrate's
 * fetcher gates on these specifically — they do not flow through the
 * registry entry's `approved_domains`. Same trust story (vendor-published
 * machine-readable artifact via a known CDN), narrower allowlist.
 *
 * No type semantics: signatures are extracted as raw text. `does method
 * X exist with these params` is a string-compare against the captured
 * signature, which is sufficient for v0.2's audit goal. Full type
 * resolution lives behind the v0.4 openapi substrate work, not here.
 */
import { parse } from "@babel/parser";
import type { Statement } from "@babel/types";
import { fetchText, type Fetcher } from "./fetcher.js";
import { scanForInjection } from "./injection-scan.js";
import { ToolError } from "./tool-error.js";
import { LruCache, type CacheLike } from "./lru.js";
import { CACHE_CAPACITY } from "./limits.js";
import type { SourceHealth } from "./source-health.js";

/** Hosts the types substrate is allowed to fetch from. */
const ALLOWED_HOSTS = new Set(["registry.npmjs.org", "unpkg.com"]);

/** Default fetcher: enforces ALLOWED_HOSTS on every redirect hop too,
 *  so a malicious or compromised npm/unpkg response can't bounce us
 *  somewhere else. */
const defaultFetchText: Fetcher = (url: string) =>
  fetchText(url, {
    checkRedirect: (next) => {
      let host: string;
      try {
        host = new URL(next).hostname;
      } catch {
        return { ok: false, reason: `unparseable redirect target ${next}` };
      }
      if (!ALLOWED_HOSTS.has(host)) {
        return {
          ok: false,
          reason: `redirect target host "${host}" not in types-substrate allow-list (${[...ALLOWED_HOSTS].join(", ")})`,
        };
      }
      return { ok: true };
    },
  });

/** Semver-ish: digits.digits.digits with optional pre-release / build
 *  metadata. Tight enough that a "../foo" or "1.0.0; rm -rf" returned
 *  by a compromised npm metadata can't slip into the unpkg URL path. */
const SEMVER_RE = /^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.\-]+)?(?:\+[0-9A-Za-z.\-]+)?$/;

/** Max nested re-export depth. The entry .d.ts plus one hop covers the
 *  flat-barrel pattern most modern SDKs use. Deeper recursion blows up
 *  fetch fan-out without a meaningful coverage win. */
const MAX_REEXPORT_DEPTH = 1;

/** Per-package fetch budget (entry + re-exported leaf files). Keeps a
 *  pathological barrel from triggering hundreds of fetches in one call. */
const MAX_FILES_PER_PACKAGE = 30;

export type TypeSymbolKind =
  | "function"
  | "class"
  | "interface"
  | "type"
  | "enum"
  | "const"
  | "namespace"
  | "reexport-local";

export type TypeSymbol = {
  name: string;
  kind: TypeSymbolKind;
  signature: string;
  jsdoc?: string;
  /** The .d.ts file the symbol was extracted from (relative to the
   *  package root). */
  from_file: string;
  /** Live URL on unpkg pointing to the .d.ts file at the captured
   *  version. Citations resolve here. */
  source_url: string;
};

export type TypesIndex = {
  package: string;
  version: string;
  types_entry: string;
  base_url: string;
  symbols: TypeSymbol[];
  /** Packages we saw `export ... from "..."` against but didn't dive
   *  into (non-relative imports — cross-package re-exports). */
  re_exports_unresolved: string[];
  /** Symbol names that were re-exported from a non-relative source
   *  (cross-package). Used by the audit to distinguish "missing" from
   *  "couldn't follow into another package" — the symbol may exist but
   *  we don't know without loading the referenced package. */
  unresolved_exported_names: Set<string>;
};

export type CachedTypes = { index: TypesIndex; fetchedAt: Date };
export type TypesCache = CacheLike<string, CachedTypes>;
export const createTypesCache = (): TypesCache =>
  new LruCache<string, CachedTypes>(CACHE_CAPACITY);

interface NpmMeta {
  version?: unknown;
  main?: unknown;
  types?: unknown;
  typings?: unknown;
}

function ensureAllowedHost(url: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new ToolError(
      "url_refused",
      `Couldn't parse "${url}" as a URL while loading the types substrate. This is an internal bug — call list_docs and pick a different source.`,
    );
  }
  if (parsed.protocol !== "https:") {
    throw new ToolError(
      "url_refused",
      `Refusing to fetch "${url}" for the types substrate — only https is allowed (got ${parsed.protocol}). This is an internal bug.`,
    );
  }
  if (!ALLOWED_HOSTS.has(parsed.hostname)) {
    throw new ToolError(
      "url_refused",
      `Refusing to fetch "${url}" for the types substrate — host "${parsed.hostname}" isn't on the allow-list (${[...ALLOWED_HOSTS].join(", ")}). Use search_pages instead, or call list_docs to pick a different source.`,
    );
  }
}

async function fetchJson(url: string, fetcher: Fetcher): Promise<unknown> {
  ensureAllowedHost(url);
  const text = await fetcher(url);
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new ToolError(
      "fetch_failed",
      `Couldn't parse JSON from ${url} (${(err as Error).message}). npm or unpkg may be having a bad moment — retry, or use search_pages on a source with an llms-txt substrate.`,
    );
  }
}

async function fetchTypesFile(url: string, fetcher: Fetcher): Promise<string> {
  ensureAllowedHost(url);
  const raw = await fetcher(url);
  // Same injection-scan gate as docs pages — npm tarballs are an
  // adversarial channel just like vendor docs hosts can be.
  const scan = scanForInjection(raw);
  if (scan.hit) {
    throw new ToolError(
      "injection_detected",
      `Refusing to return ${url} — injection patterns detected in the .d.ts (${scan.matches.map((m) => m.pattern).join(", ")}). Don't retry; use search_pages on this source instead.`,
    );
  }
  return raw;
}

function trimSignature(raw: string): string {
  return raw
    .replace(/\s*\{\s*[\s\S]*?\s*\}\s*$/, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 240);
}

function extractJsdoc(node: { leadingComments?: ReadonlyArray<{ type: string; value: string }> | null }): string | undefined {
  const comments = node.leadingComments ?? [];
  for (let i = comments.length - 1; i >= 0; i--) {
    const c = comments[i]!;
    if (c.type !== "CommentBlock" || !c.value.startsWith("*")) continue;
    // JSDoc comments come from babel as `*\n * line\n * line\n `. Strip
    // every per-line `*` prefix and the surrounding whitespace, then
    // return the first non-empty content line capped to 200 chars.
    const lines = c.value
      .split("\n")
      .map((line) => line.replace(/^\s*\*+\s?/, "").trimEnd());
    const first = lines.find((l) => l.length > 0);
    if (first) return first.slice(0, 200);
  }
  return undefined;
}

function symbolsFromDeclaration(
  node: Statement,
  code: string,
  fromFile: string,
  sourceUrl: string,
): TypeSymbol[] {
  if (node.type !== "ExportNamedDeclaration" || !node.declaration) return [];
  const decl = node.declaration;
  const sigStart = decl.start ?? 0;
  const sigEnd = decl.end ?? 0;
  const signature = trimSignature(code.slice(sigStart, sigEnd));
  const jsdoc = extractJsdoc(node);
  const out: TypeSymbol[] = [];

  const push = (name: string, kind: TypeSymbolKind): void => {
    const sym: TypeSymbol = { name, kind, signature, from_file: fromFile, source_url: sourceUrl };
    if (jsdoc) sym.jsdoc = jsdoc;
    out.push(sym);
  };

  if (decl.type === "FunctionDeclaration" && decl.id) push(decl.id.name, "function");
  else if (decl.type === "TSDeclareFunction" && decl.id) push(decl.id.name, "function");
  else if (decl.type === "ClassDeclaration" && decl.id) push(decl.id.name, "class");
  else if (decl.type === "TSInterfaceDeclaration") push(decl.id.name, "interface");
  else if (decl.type === "TSTypeAliasDeclaration") push(decl.id.name, "type");
  else if (decl.type === "TSEnumDeclaration") push(decl.id.name, "enum");
  else if (decl.type === "TSModuleDeclaration" && decl.id.type === "Identifier") {
    push(decl.id.name, "namespace");
  } else if (decl.type === "VariableDeclaration") {
    for (const v of decl.declarations) {
      if (v.id.type === "Identifier") push(v.id.name, "const");
    }
  }
  return out;
}

type ParsedDtsFile = {
  symbols: TypeSymbol[];
  reexports: { source: string; specifiers: string[] | "*" }[];
};

function parseDtsFile(code: string, fromFile: string, sourceUrl: string): ParsedDtsFile {
  const ast = parse(code, {
    sourceType: "module",
    plugins: ["typescript"],
    attachComment: true,
    errorRecovery: true,
  });

  const symbols: TypeSymbol[] = [];
  const reexports: ParsedDtsFile["reexports"] = [];

  for (const node of ast.program.body) {
    if (node.type === "ExportNamedDeclaration") {
      if (node.source) {
        const specs: string[] = [];
        for (const s of node.specifiers) {
          if (s.type === "ExportSpecifier" && s.exported.type === "Identifier") {
            specs.push(s.exported.name);
          } else if (
            s.type === "ExportNamespaceSpecifier" &&
            s.exported.type === "Identifier"
          ) {
            // `export * as name from "..."` — surface the namespace name
            // as a synthetic symbol so audits resolve it. We don't dive
            // into the namespace's exports themselves.
            symbols.push({
              name: s.exported.name,
              kind: "namespace",
              signature: `namespace ${s.exported.name} from "${node.source.value}"`,
              from_file: fromFile,
              source_url: sourceUrl,
            });
          }
        }
        if (specs.length > 0) {
          reexports.push({ source: node.source.value, specifiers: specs });
        }
        continue;
      }
      if (node.declaration) {
        symbols.push(...symbolsFromDeclaration(node, code, fromFile, sourceUrl));
        continue;
      }
      // bare `export { foo }` (no source) — local re-export of an in-scope name
      const jsdoc = extractJsdoc(node);
      for (const spec of node.specifiers) {
        if (spec.type === "ExportSpecifier" && spec.exported.type === "Identifier") {
          const sym: TypeSymbol = {
            name: spec.exported.name,
            kind: "reexport-local",
            signature: "",
            from_file: fromFile,
            source_url: sourceUrl,
          };
          if (jsdoc) sym.jsdoc = jsdoc;
          symbols.push(sym);
        }
      }
    } else if (node.type === "ExportAllDeclaration") {
      // Plain `export * from "..."` — bare re-export. Namespace variant
      // (`export * as name from "..."`) parses as ExportNamedDeclaration
      // with an ExportNamespaceSpecifier, handled above.
      reexports.push({ source: node.source.value, specifiers: "*" });
    }
  }

  return { symbols, reexports };
}

/**
 * `types` / `typings` / `main` come straight from a package's npm
 * metadata. A compromised metadata response (or a malicious package on
 * the substrate list) could include `..` or absolute paths to walk
 * unpkg out of the package's directory and serve a different package's
 * file. Reject anything that isn't a relative path inside the package.
 */
function safeRelativePath(candidate: string): string | null {
  if (!candidate) return null;
  if (candidate.startsWith("/")) return null;
  const normalised = candidate.replace(/^\.\//, "");
  const segments = normalised.split("/");
  for (const seg of segments) {
    if (seg === ".." || seg === "" || seg === ".") return null;
  }
  return normalised;
}

function resolveTypesEntry(meta: NpmMeta): string {
  const { types, typings, main } = meta;
  if (typeof types === "string") {
    const safe = safeRelativePath(types);
    if (safe) return safe;
  }
  if (typeof typings === "string") {
    const safe = safeRelativePath(typings);
    if (safe) return safe;
  }
  if (typeof main === "string") {
    const safe = safeRelativePath(main.replace(/\.(c?js|mjs)$/, ".d.ts"));
    if (safe) return safe;
  }
  return "index.d.ts";
}

function unpkgUrl(packageName: string, version: string, filePath: string): string {
  const path = filePath.replace(/^\.\//, "");
  return `https://unpkg.com/${packageName}@${version}/${path}`;
}

function unpkgBaseUrl(packageName: string, version: string): string {
  return `https://unpkg.com/${packageName}@${version}/`;
}

function resolveCandidatePaths(baseDir: string, sourceImport: string): string[] {
  const stem = sourceImport.replace(/^\.\//, "").replace(/\.(m?js|cjs)$/, "");
  return [stem + ".d.ts", stem + "/index.d.ts"].map((p) =>
    baseDir ? `${baseDir}/${p}` : p,
  );
}

export type LoadTypesIndexInput = {
  slug: string;
  npmPackage: string;
  cache: TypesCache;
  health?: SourceHealth;
  fetcher?: Fetcher;
};

export async function loadTypesIndex({
  slug,
  npmPackage,
  cache,
  health,
  fetcher = defaultFetchText,
}: LoadTypesIndexInput): Promise<{ index: TypesIndex; fetchedAt: Date }> {
  if (health?.isUnreachable(slug)) {
    throw new ToolError(
      "vendor_unreachable",
      `Source "${slug}" was marked unreachable earlier this session (3+ failures). Try a different source from list_docs, or fall back to search_pages on a source with an llms-txt substrate.`,
    );
  }

  const cached = cache.get(slug);
  if (cached) return cached;

  let metaRaw: unknown;
  try {
    metaRaw = await fetchJson(`https://registry.npmjs.org/${npmPackage}/latest`, fetcher);
  } catch (err) {
    health?.recordFailure(slug);
    throw err;
  }

  if (typeof metaRaw !== "object" || metaRaw === null) {
    throw new ToolError(
      "fetch_failed",
      `Couldn't load types for "${npmPackage}" — npm returned malformed metadata. Try again later, or call list_docs and pick a source with an llms-txt substrate.`,
    );
  }
  const meta = metaRaw as NpmMeta;
  const versionRaw = typeof meta.version === "string" ? meta.version : null;
  if (!versionRaw) {
    throw new ToolError(
      "fetch_failed",
      `Couldn't load types for "${npmPackage}" — npm metadata is missing a version field. Try again later, or call list_docs and pick a source with an llms-txt substrate.`,
    );
  }
  if (!SEMVER_RE.test(versionRaw)) {
    throw new ToolError(
      "fetch_failed",
      `Refusing to load types for "${npmPackage}" — npm metadata returned a non-semver version ("${versionRaw.slice(0, 64)}"). This may be a compromised metadata response. Use search_pages instead.`,
    );
  }
  const version = versionRaw;

  const typesEntry = resolveTypesEntry(meta);
  const entryUrl = unpkgUrl(npmPackage, version, typesEntry);
  const baseUrl = unpkgBaseUrl(npmPackage, version);

  let entryCode: string;
  try {
    entryCode = await fetchTypesFile(entryUrl, fetcher);
  } catch (err) {
    health?.recordFailure(slug);
    throw err;
  }

  const symbols: TypeSymbol[] = [];
  const reexportsUnresolved: string[] = [];
  const unresolvedExportedNames = new Set<string>();
  const visited = new Set<string>();
  visited.add(typesEntry);

  type Frame = { path: string; depth: number };
  const queue: Frame[] = [{ path: typesEntry, depth: 0 }];
  let filesFetched = 0;

  while (queue.length > 0 && filesFetched < MAX_FILES_PER_PACKAGE) {
    const frame = queue.shift()!;
    const code =
      frame.path === typesEntry
        ? entryCode
        : await fetchTypesFile(unpkgUrl(npmPackage, version, frame.path), fetcher).catch(() => null);

    filesFetched++;
    if (!code) continue;

    const fileUrl = unpkgUrl(npmPackage, version, frame.path);
    const parsed = parseDtsFile(code, frame.path, fileUrl);
    symbols.push(...parsed.symbols);

    if (frame.depth >= MAX_REEXPORT_DEPTH) {
      for (const r of parsed.reexports) {
        reexportsUnresolved.push(r.source);
        if (Array.isArray(r.specifiers)) {
          for (const name of r.specifiers) unresolvedExportedNames.add(name);
        }
      }
      continue;
    }

    const baseDir = frame.path.includes("/")
      ? frame.path.slice(0, frame.path.lastIndexOf("/"))
      : "";

    for (const r of parsed.reexports) {
      if (!r.source.startsWith(".")) {
        reexportsUnresolved.push(r.source);
        if (Array.isArray(r.specifiers)) {
          for (const name of r.specifiers) unresolvedExportedNames.add(name);
        }
        continue;
      }
      const candidates = resolveCandidatePaths(baseDir, r.source);
      let resolved: string | null = null;
      for (const c of candidates) {
        if (!visited.has(c)) {
          resolved = c;
          break;
        }
      }
      if (!resolved) continue;
      visited.add(resolved);
      queue.push({ path: resolved, depth: frame.depth + 1 });
    }
  }

  const index: TypesIndex = {
    package: npmPackage,
    version,
    types_entry: typesEntry,
    base_url: baseUrl,
    symbols,
    re_exports_unresolved: reexportsUnresolved,
    unresolved_exported_names: unresolvedExportedNames,
  };

  const fetchedAt = new Date();
  cache.set(slug, { index, fetchedAt });
  health?.recordSuccess(slug);
  return { index, fetchedAt };
}

const QUERY_TOKEN_SEPARATORS = /[\s._\-/]+/;

function tokenise(query: string): string[] {
  return query
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(QUERY_TOKEN_SEPARATORS)
    .filter(Boolean);
}

function scoreSymbol(symbol: TypeSymbol, tokens: ReadonlyArray<string>): number {
  if (tokens.length === 0) return 0;
  const haystack = `${symbol.name} ${symbol.signature} ${symbol.jsdoc ?? ""}`.toLowerCase();
  const nameLower = symbol.name.toLowerCase();
  let score = 0;
  for (const t of tokens) {
    if (nameLower === t) {
      // Exact case-insensitive name match scores high. An exact-case
      // match (e.g. query "task" vs symbol "task" not "Task") gets a
      // small tiebreaker so an identically-spelled function ranks above
      // its companion type/interface when both match.
      score += 4;
      if (symbol.name === t) score += 1;
    } else if (nameLower.includes(t)) {
      score += 3;
    } else if (haystack.includes(t)) {
      score += 1;
    }
  }
  return score;
}

export type SymbolHit = {
  symbol: TypeSymbol;
  score: number;
};

export function searchSymbols(
  index: TypesIndex,
  query: string,
  cap: number,
): SymbolHit[] {
  const tokens = tokenise(query);
  const scored: SymbolHit[] = [];
  for (const symbol of index.symbols) {
    const score = scoreSymbol(symbol, tokens);
    if (score > 0) scored.push({ symbol, score });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, cap);
}
