/**
 * Spike: validate @babel/parser approach for the types substrate.
 *
 * Fetches @trigger.dev/sdk from npm, walks the entry .d.ts and one level
 * of re-exports, extracts: symbol name, kind, signature text, JSDoc.
 * Prints the surface so we can eyeball it against the actual SDK.
 *
 * If this works, the same shape lands in src/substrates/types.ts.
 */

import { parse } from "@babel/parser";

const PACKAGE = process.argv[2] ?? "@trigger.dev/sdk";

interface NpmMeta {
  version: string;
  main?: string;
  types?: string;
  typings?: string;
  exports?: Record<string, unknown>;
}

interface ExtractedSymbol {
  name: string;
  kind: string;
  signature: string;
  jsdoc?: string;
  fromFile: string;
}

interface ExtractResult {
  symbols: ExtractedSymbol[];
  reexports: { source: string; specifiers: string[] | "*" }[];
}

async function fetchPackageMeta(name: string): Promise<NpmMeta> {
  const res = await fetch(`https://registry.npmjs.org/${name}/latest`);
  if (!res.ok) throw new Error(`registry: ${res.status} ${name}`);
  return res.json() as Promise<NpmMeta>;
}

async function fetchFile(
  packageName: string,
  version: string,
  filePath: string,
): Promise<string> {
  const url = `https://unpkg.com/${packageName}@${version}/${filePath.replace(/^\.\//, "")}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`unpkg: ${res.status} ${url}`);
  return res.text();
}

function trimSignature(raw: string): string {
  return raw
    .replace(/\s*\{\s*[\s\S]*?\s*\}\s*$/, "") // strip trailing block bodies
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 240);
}

function extractJsdoc(node: { leadingComments?: ReadonlyArray<{ type: string; value: string }> }): string | undefined {
  const comments = node.leadingComments ?? [];
  for (let i = comments.length - 1; i >= 0; i--) {
    const c = comments[i]!;
    if (c.type === "CommentBlock" && c.value.startsWith("*")) {
      return c.value
        .replace(/^\*+\s?/, "")
        .replace(/\n\s*\*\s?/g, "\n")
        .trim()
        .split("\n")[0]
        ?.slice(0, 200);
    }
  }
  return undefined;
}

function extract(code: string, fromFile: string): ExtractResult {
  const ast = parse(code, {
    sourceType: "module",
    plugins: ["typescript"],
    attachComment: true,
    errorRecovery: true,
  });

  const symbols: ExtractedSymbol[] = [];
  const reexports: ExtractResult["reexports"] = [];

  for (const node of ast.program.body) {
    if (node.type === "ExportNamedDeclaration") {
      const jsdoc = extractJsdoc(node);

      if (node.source) {
        const specs = node.specifiers.map((s) => {
          if (s.type === "ExportSpecifier" && s.exported.type === "Identifier") {
            return s.exported.name;
          }
          return "?";
        });
        reexports.push({ source: node.source.value, specifiers: specs });
        continue;
      }

      if (node.declaration) {
        const decl = node.declaration;
        const sigStart = decl.start ?? 0;
        const sigEnd = decl.end ?? 0;
        const signature = trimSignature(code.slice(sigStart, sigEnd));

        if (decl.type === "FunctionDeclaration" && decl.id) {
          symbols.push({ name: decl.id.name, kind: "function", signature, jsdoc, fromFile });
        } else if (decl.type === "ClassDeclaration" && decl.id) {
          symbols.push({ name: decl.id.name, kind: "class", signature, jsdoc, fromFile });
        } else if (decl.type === "TSInterfaceDeclaration") {
          symbols.push({ name: decl.id.name, kind: "interface", signature, jsdoc, fromFile });
        } else if (decl.type === "TSTypeAliasDeclaration") {
          symbols.push({ name: decl.id.name, kind: "type", signature, jsdoc, fromFile });
        } else if (decl.type === "TSEnumDeclaration") {
          symbols.push({ name: decl.id.name, kind: "enum", signature, jsdoc, fromFile });
        } else if (decl.type === "VariableDeclaration") {
          for (const v of decl.declarations) {
            if (v.id.type === "Identifier") {
              symbols.push({ name: v.id.name, kind: "const", signature, jsdoc, fromFile });
            }
          }
        } else if (decl.type === "TSModuleDeclaration") {
          if (decl.id.type === "Identifier") {
            symbols.push({ name: decl.id.name, kind: "namespace", signature, jsdoc, fromFile });
          }
        }
        continue;
      }

      // bare `export { foo, bar }` (no source)
      for (const spec of node.specifiers) {
        if (spec.type === "ExportSpecifier" && spec.exported.type === "Identifier") {
          symbols.push({
            name: spec.exported.name,
            kind: "reexport-local",
            signature: "",
            jsdoc,
            fromFile,
          });
        }
      }
    } else if (node.type === "ExportAllDeclaration") {
      reexports.push({ source: node.source.value, specifiers: "*" });
    }
  }

  return { symbols, reexports };
}

async function main() {
  console.log(`spike: ${PACKAGE}`);
  const meta = await fetchPackageMeta(PACKAGE);
  const version = meta.version;
  const typesEntry =
    meta.types ?? meta.typings ?? meta.main?.replace(/\.js$/, ".d.ts") ?? "index.d.ts";

  console.log(`version: ${version}`);
  console.log(`types entry: ${typesEntry}`);

  const entryCode = await fetchFile(PACKAGE, version, typesEntry);
  console.log(`\nentry size: ${entryCode.length} bytes`);

  const entryResult = extract(entryCode, typesEntry);
  console.log(`\n=== ENTRY ${typesEntry} ===`);
  console.log(`direct symbols: ${entryResult.symbols.length}`);
  console.log(`re-exports: ${entryResult.reexports.length}`);
  for (const r of entryResult.reexports) {
    console.log(`  → ${r.source} ${typeof r.specifiers === "string" ? "(*)" : `(${r.specifiers.length})`}`);
  }
  for (const s of entryResult.symbols.slice(0, 20)) {
    const j = s.jsdoc ? ` // ${s.jsdoc.slice(0, 60)}` : "";
    console.log(`  ${s.kind.padEnd(14)} ${s.name}${j}`);
  }

  // Follow one level of re-exports
  let followCount = 0;
  let totalDeep = 0;
  for (const r of entryResult.reexports) {
    if (followCount >= 5) break;
    if (!r.source.startsWith(".")) continue;

    const baseDir = typesEntry.includes("/")
      ? typesEntry.slice(0, typesEntry.lastIndexOf("/"))
      : "";
    const stem = r.source.replace(/^\.\//, "").replace(/\.(m?js|cjs)$/, "");
    const candidates = [
      stem + ".d.ts",
      stem + "/index.d.ts",
    ].map((p) => (baseDir ? `${baseDir}/${p}` : p));

    let code: string | null = null;
    let usedPath = "";
    for (const c of candidates) {
      try {
        code = await fetchFile(PACKAGE, version, c);
        usedPath = c;
        break;
      } catch {
        continue;
      }
    }
    if (!code) {
      console.log(`\n  ! could not resolve ${r.source}`);
      continue;
    }

    const sub = extract(code, usedPath);
    console.log(`\n=== ${usedPath} ===`);
    console.log(`size: ${code.length} bytes`);
    console.log(`symbols: ${sub.symbols.length}, re-exports: ${sub.reexports.length}`);
    for (const s of sub.symbols.slice(0, 8)) {
      const j = s.jsdoc ? ` // ${s.jsdoc.slice(0, 60)}` : "";
      console.log(`  ${s.kind.padEnd(14)} ${s.name}${j}`);
    }
    if (sub.symbols.length > 8) console.log(`  ... (${sub.symbols.length - 8} more)`);
    totalDeep += sub.symbols.length;
    followCount++;
  }

  console.log(`\n=== SUMMARY ===`);
  console.log(`entry direct: ${entryResult.symbols.length}`);
  console.log(`entry re-exports: ${entryResult.reexports.length}`);
  console.log(`deep symbols (first ${followCount} re-exports): ${totalDeep}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
