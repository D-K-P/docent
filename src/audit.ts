/**
 * `docent audit <path>` — walks TypeScript/JavaScript files, extracts
 * imports from packages with a registered types substrate, and flags
 * symbols that don't exist in the vendor's current published types.
 *
 * Output is a markdown report: per-file pass/fail with citation URLs
 * to the live .d.ts on unpkg at the resolved version. Designed for the
 * dogfood loop (trigger.dev/examples) and reusable on any TS codebase
 * importing a registered SDK.
 *
 * No fan-out beyond what the types substrate already does per source:
 * one npm metadata + entry .d.ts + (capped) re-export leaves per slug,
 * cached for the duration of the audit run.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { resolve, relative, extname, join } from "node:path";
import { parse } from "@babel/parser";
import type { Statement } from "@babel/types";
import { findSubstrate, type Registry } from "./registry.js";
import {
  loadTypesIndex,
  createTypesCache,
  type TypesIndex,
  type TypeSymbol,
} from "./types-substrate.js";
import { createSourceHealth } from "./source-health.js";

const SOURCE_EXTENSIONS = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]);
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", "coverage", ".next", ".turbo"]);

export type ImportUsage = {
  /** The local file the import lives in (relative to the audit root). */
  file: string;
  /** Package being imported from. */
  package: string;
  /** Symbols pulled out of the package by this import. */
  symbols: string[];
};

export type AuditFinding = {
  symbol: string;
  status: "ok" | "missing" | "indeterminate";
  /** When status="ok", points at the .d.ts where the symbol was found. */
  citation_url?: string;
  /** When status="missing", names some symbols that exist in current
   *  types so the user can spot a likely rename. */
  near_matches?: string[];
  /** When status="indeterminate", the source package this symbol was
   *  re-exported from (a cross-package re-export we didn't follow). */
  reexported_from?: string;
};

export type AuditFileResult = {
  file: string;
  package: string;
  package_version: string;
  findings: AuditFinding[];
};

export type AuditReport = {
  audit_root: string;
  audited_at: string;
  files_scanned: number;
  files_with_findings: number;
  total_symbols: number;
  total_missing: number;
  total_indeterminate: number;
  per_file: AuditFileResult[];
  /** Packages we tried to audit but couldn't load types for. */
  unloadable: { package: string; reason: string }[];
};

/** Walk a directory tree, returning every file with a supported extension. */
export function walkFiles(root: string): string[] {
  const out: string[] = [];
  const visit = (dir: string): void => {
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of entries) {
      if (name.startsWith(".") && name !== ".") continue;
      if (SKIP_DIRS.has(name)) continue;
      const full = join(dir, name);
      let stat;
      try {
        stat = statSync(full);
      } catch {
        continue;
      }
      if (stat.isDirectory()) {
        visit(full);
      } else if (stat.isFile() && SOURCE_EXTENSIONS.has(extname(full))) {
        out.push(full);
      }
    }
  };
  visit(root);
  return out;
}

/** Extract all `import { ... } from "package"` and `import X from "package"` usages. */
export function extractImports(code: string, filePath: string): ImportUsage[] {
  let ast;
  try {
    ast = parse(code, {
      sourceType: "module",
      plugins: ["typescript", "jsx"],
      errorRecovery: true,
    });
  } catch {
    return [];
  }

  const grouped = new Map<string, Set<string>>();

  for (const node of ast.program.body as Statement[]) {
    if (node.type !== "ImportDeclaration") continue;
    const source = node.source.value;
    // Local imports (./, ../, /) aren't vendor symbols.
    if (source.startsWith(".") || source.startsWith("/")) continue;

    const symbols = grouped.get(source) ?? new Set<string>();
    for (const spec of node.specifiers) {
      if (spec.type === "ImportSpecifier" && spec.imported.type === "Identifier") {
        symbols.add(spec.imported.name);
      } else if (spec.type === "ImportDefaultSpecifier") {
        symbols.add("default");
      } else if (spec.type === "ImportNamespaceSpecifier") {
        // `import * as X` — we don't resolve member access; the namespace
        // itself is treated as "default-shaped" for audit purposes.
        symbols.add("*");
      }
    }
    grouped.set(source, symbols);
  }

  return [...grouped.entries()].map(([pkg, symbols]) => ({
    file: filePath,
    package: pkg,
    symbols: [...symbols].sort(),
  }));
}

/** Normalize a package import path. `@scope/pkg/sub/path` → `@scope/pkg`. */
function packageRoot(importPath: string): string {
  if (importPath.startsWith("@")) {
    const parts = importPath.split("/");
    return parts.slice(0, 2).join("/");
  }
  const slash = importPath.indexOf("/");
  return slash === -1 ? importPath : importPath.slice(0, slash);
}

function buildPackageToSlug(registry: Registry): Map<string, string> {
  const out = new Map<string, string>();
  for (const [slug, entry] of Object.entries(registry)) {
    const types = findSubstrate(entry, "types");
    if (types) out.set(types.npm, slug);
  }
  return out;
}

function symbolMap(index: TypesIndex): Map<string, TypeSymbol[]> {
  const out = new Map<string, TypeSymbol[]>();
  for (const sym of index.symbols) {
    const bucket = out.get(sym.name);
    if (bucket) bucket.push(sym);
    else out.set(sym.name, [sym]);
  }
  return out;
}

function findNearMatches(symbol: string, index: TypesIndex, limit: number): string[] {
  const lower = symbol.toLowerCase();
  return index.symbols
    .filter((s) => {
      const n = s.name.toLowerCase();
      return n !== lower && (n.includes(lower) || lower.includes(n));
    })
    .slice(0, limit)
    .map((s) => s.name);
}

export async function runAudit(
  rootPath: string,
  registry: Registry,
): Promise<AuditReport> {
  const root = resolve(rootPath);
  const pkgToSlug = buildPackageToSlug(registry);
  const typesCache = createTypesCache();
  const health = createSourceHealth();

  const files = walkFiles(root);
  const auditedAt = new Date().toISOString();

  // Pass 1: collect all imports across files, grouped by package root that
  // matches a registered types substrate.
  const auditableByPackage = new Map<
    string,
    { slug: string; usages: ImportUsage[] }
  >();
  let filesScanned = 0;

  for (const filePath of files) {
    filesScanned++;
    let code: string;
    try {
      code = readFileSync(filePath, "utf8");
    } catch {
      continue;
    }
    const rel = relative(root, filePath);
    const imports = extractImports(code, rel);
    for (const usage of imports) {
      const pkgRoot = packageRoot(usage.package);
      const slug = pkgToSlug.get(pkgRoot);
      if (!slug) continue;
      const bucket = auditableByPackage.get(pkgRoot) ?? { slug, usages: [] };
      bucket.usages.push({ ...usage, package: pkgRoot });
      auditableByPackage.set(pkgRoot, bucket);
    }
  }

  // Pass 2: load each package's types substrate once, then check.
  const perFile: AuditFileResult[] = [];
  const unloadable: { package: string; reason: string }[] = [];
  let totalSymbols = 0;
  let totalMissing = 0;
  let totalIndeterminate = 0;
  const filesWithFindings = new Set<string>();

  for (const [pkg, bucket] of auditableByPackage) {
    let index: TypesIndex;
    try {
      const loaded = await loadTypesIndex({
        slug: bucket.slug,
        npmPackage: pkg,
        cache: typesCache,
        health,
      });
      index = loaded.index;
    } catch (err) {
      unloadable.push({ package: pkg, reason: (err as Error).message });
      continue;
    }

    const symMap = symbolMap(index);

    for (const usage of bucket.usages) {
      const findings: AuditFinding[] = [];
      for (const symbol of usage.symbols) {
        // We don't audit default or namespace imports — types existence
        // for them depends on the package having a default export or
        // exporting a synthetic namespace, both of which are out of
        // scope for v0.2.
        if (symbol === "default" || symbol === "*") continue;
        const matches = symMap.get(symbol);
        if (matches && matches.length > 0) {
          findings.push({
            symbol,
            status: "ok",
            citation_url: matches[0]!.source_url,
          });
        } else if (index.unresolved_exported_names.has(symbol)) {
          // The entry .d.ts re-exports this name from another package
          // (e.g. `export { logger } from "@trigger.dev/core/v3"`). We
          // can't verify without loading the referenced package, so flag
          // as indeterminate rather than missing.
          totalIndeterminate++;
          const finding: AuditFinding = { symbol, status: "indeterminate" };
          // Try to find which source it came from.
          const sourcePkg = index.re_exports_unresolved.find((src) => !src.startsWith("."));
          if (sourcePkg) finding.reexported_from = sourcePkg;
          findings.push(finding);
        } else {
          totalMissing++;
          filesWithFindings.add(usage.file);
          const finding: AuditFinding = { symbol, status: "missing" };
          const near = findNearMatches(symbol, index, 3);
          if (near.length > 0) finding.near_matches = near;
          findings.push(finding);
        }
        totalSymbols++;
      }
      if (findings.length > 0) {
        perFile.push({
          file: usage.file,
          package: pkg,
          package_version: index.version,
          findings,
        });
      }
    }
  }

  perFile.sort((a, b) =>
    a.file === b.file
      ? a.package.localeCompare(b.package)
      : a.file.localeCompare(b.file),
  );

  return {
    audit_root: root,
    audited_at: auditedAt,
    files_scanned: filesScanned,
    files_with_findings: filesWithFindings.size,
    total_symbols: totalSymbols,
    total_missing: totalMissing,
    total_indeterminate: totalIndeterminate,
    per_file: perFile,
    unloadable,
  };
}

export function formatAuditMarkdown(report: AuditReport): string {
  const lines: string[] = [];
  lines.push(`# docent audit`);
  lines.push("");
  lines.push(`Audit root: \`${report.audit_root}\``);
  lines.push(`Audited at: ${report.audited_at}`);
  lines.push("");
  lines.push(`Files scanned: **${report.files_scanned}**`);
  lines.push(`Auditable files (imports a registered types substrate): **${report.per_file.length}**`);
  lines.push(`Total symbol references checked: **${report.total_symbols}**`);
  lines.push(`Missing from current types: **${report.total_missing}**`);
  if (report.total_indeterminate > 0) {
    lines.push(`Indeterminate (cross-package re-export, not followed): **${report.total_indeterminate}**`);
  }
  lines.push("");

  if (report.unloadable.length > 0) {
    lines.push(`## Couldn't load types`);
    lines.push("");
    for (const u of report.unloadable) {
      lines.push(`- \`${u.package}\` — ${u.reason}`);
    }
    lines.push("");
  }

  if (report.total_missing === 0 && report.per_file.length > 0) {
    lines.push(`## Clean`);
    lines.push("");
    if (report.total_indeterminate > 0) {
      lines.push(
        `No imported symbol is missing from current types. ${report.total_indeterminate} symbol(s) are cross-package re-exports and weren't followed — verify those manually if accuracy matters.`,
      );
    } else {
      lines.push(`Every imported symbol resolves to a current types export. No drift.`);
    }
    lines.push("");
    return lines.join("\n");
  }

  if (report.per_file.length === 0) {
    lines.push(`No files imported from a registered types substrate. Nothing to audit.`);
    lines.push("");
    return lines.join("\n");
  }

  lines.push(`## Findings`);
  lines.push("");

  let currentFile = "";
  for (const f of report.per_file) {
    if (f.file !== currentFile) {
      currentFile = f.file;
      lines.push(`### \`${f.file}\``);
      lines.push("");
    }
    lines.push(`**${f.package}@${f.package_version}**`);
    lines.push("");
    for (const finding of f.findings) {
      if (finding.status === "ok") {
        lines.push(`- ✓ \`${finding.symbol}\` — [${finding.citation_url}](${finding.citation_url})`);
      } else if (finding.status === "indeterminate") {
        const from = finding.reexported_from ?? "another package";
        lines.push(
          `- ? \`${finding.symbol}\` — cross-package re-export from \`${from}\` (not followed)`,
        );
      } else {
        let line = `- ✗ \`${finding.symbol}\` — not in current types`;
        if (finding.near_matches && finding.near_matches.length > 0) {
          line += `; near matches: ${finding.near_matches.map((n) => `\`${n}\``).join(", ")}`;
        }
        lines.push(line);
      }
    }
    lines.push("");
  }

  return lines.join("\n");
}
