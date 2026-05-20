/**
 * Walk a directory of TS/JS files, count imports per npm package root,
 * cross-reference against registry.json to identify coverage gaps.
 * One-shot: run once per audit cycle, output goes to COVERAGE-*.md.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { resolve, relative, extname, join } from "node:path";
import { parse } from "@babel/parser";
import type { Statement } from "@babel/types";
import { loadRegistry, findSubstrate } from "../src/registry.js";

const SOURCE_EXTENSIONS = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]);
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", "coverage", ".next", ".turbo"]);

export function extractImportedPackages(code: string): string[] {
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
  const roots = new Set<string>();
  for (const node of ast.program.body as Statement[]) {
    if (node.type !== "ImportDeclaration") continue;
    const source = node.source.value;
    if (source.startsWith(".") || source.startsWith("/")) continue;
    roots.add(packageRoot(source));
  }
  return [...roots];
}

function packageRoot(source: string): string {
  if (source.startsWith("@")) {
    const parts = source.split("/");
    return parts.slice(0, 2).join("/");
  }
  const slash = source.indexOf("/");
  return slash === -1 ? source : source.slice(0, slash);
}

export function walkFiles(root: string): string[] {
  const out: string[] = [];
  const visit = (dir: string): void => {
    let entries: string[];
    try { entries = readdirSync(dir); } catch { return; }
    for (const name of entries) {
      if (name.startsWith(".") && name !== ".") continue;
      if (SKIP_DIRS.has(name)) continue;
      const full = join(dir, name);
      let stat;
      try { stat = statSync(full); } catch { continue; }
      if (stat.isDirectory()) visit(full);
      else if (stat.isFile() && SOURCE_EXTENSIONS.has(extname(full))) out.push(full);
    }
  };
  visit(root);
  return out;
}

export type CoverageRow = {
  package: string;
  count: number;
  files: string[];
  status: "covered_with_types" | "registered_docs_only" | "not_registered";
  slug?: string;
};

export function inventoryDirectory(rootPath: string): CoverageRow[] {
  const root = resolve(rootPath);
  const registry = loadRegistry();
  const npmToSlug = new Map<string, string>();
  const slugHasTypes = new Map<string, boolean>();
  for (const [slug, entry] of Object.entries(registry)) {
    const types = findSubstrate(entry, "types");
    if (types) {
      npmToSlug.set(types.npm, slug);
      slugHasTypes.set(slug, true);
    }
  }
  // For non-types-registered sources, we can't cleanly match npm name to slug
  // — so we mark them "not_registered" from the inventory's perspective.
  // (Manual cross-reference if you want to differentiate "docs only" later.)

  const counts = new Map<string, { count: number; files: Set<string> }>();
  for (const filePath of walkFiles(root)) {
    let code: string;
    try { code = readFileSync(filePath, "utf8"); } catch { continue; }
    const rel = relative(root, filePath);
    for (const pkg of extractImportedPackages(code)) {
      const bucket = counts.get(pkg) ?? { count: 0, files: new Set() };
      bucket.count++;
      bucket.files.add(rel);
      counts.set(pkg, bucket);
    }
  }

  const rows: CoverageRow[] = [];
  for (const [pkg, bucket] of counts) {
    const slug = npmToSlug.get(pkg);
    let status: CoverageRow["status"];
    if (slug && slugHasTypes.get(slug)) status = "covered_with_types";
    else if (slug) status = "registered_docs_only";
    else status = "not_registered";
    const row: CoverageRow = {
      package: pkg,
      count: bucket.count,
      files: [...bucket.files].slice(0, 5),
      status,
    };
    if (slug) row.slug = slug;
    rows.push(row);
  }
  rows.sort((a, b) => b.count - a.count);
  return rows;
}

export function formatInventoryMarkdown(rows: CoverageRow[]): string {
  const lines: string[] = [];
  lines.push("# Coverage inventory");
  lines.push("");
  lines.push(`Total unique packages: **${rows.length}**`);
  const cov = rows.filter((r) => r.status === "covered_with_types").length;
  const docs = rows.filter((r) => r.status === "registered_docs_only").length;
  const none = rows.filter((r) => r.status === "not_registered").length;
  lines.push(`- Covered with types substrate: **${cov}**`);
  lines.push(`- Registered (docs only): **${docs}**`);
  lines.push(`- Not registered: **${none}**`);
  lines.push("");
  lines.push("## Ranked by frequency");
  lines.push("");
  lines.push("| Rank | Package | Imports | Status | Slug |");
  lines.push("| ---- | ------- | ------- | ------ | ---- |");
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]!;
    const marker =
      r.status === "covered_with_types" ? "✓ types" :
      r.status === "registered_docs_only" ? "~ docs only" : "✗ none";
    lines.push(`| ${i + 1} | \`${r.package}\` | ${r.count} | ${marker} | ${r.slug ?? ""} |`);
  }
  return lines.join("\n");
}

function main(): void {
  const target = process.argv[2];
  if (!target) {
    console.error("usage: coverage-inventory.ts <path>");
    process.exit(2);
  }
  const rows = inventoryDirectory(target);
  process.stdout.write(formatInventoryMarkdown(rows) + "\n");
}

const isMain = process.argv[1] && import.meta.url === `file://${process.argv[1]}`;
if (isMain) main();
