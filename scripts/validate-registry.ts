#!/usr/bin/env node
/**
 * Registry health-check script. Used by `pnpm validate-registry`.
 *
 * For each entry: iterate the `substrates[]` array, dispatch by kind,
 * fetch + scan + parse the relevant artifact, fail loudly if zero
 * entries / symbols were extracted. Exits non-zero on any failure and
 * emits a JSON `::report::` line for downstream tooling.
 */
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";
import { loadRegistry, type RegistryEntry, type Substrate } from "../src/registry.ts";
import { fetchText, FetchError } from "../src/fetcher.ts";
import { parseLlmsTxt } from "../src/parser.ts";
import { parseSitemap } from "../src/sitemap-parser.ts";
import { scanForInjection } from "../src/injection-scan.ts";
import { loadTypesIndex, createTypesCache } from "../src/types-substrate.ts";

type Failure = {
  slug: string;
  substrate: string;
  url: string;
  kind: "fetch" | "parse" | "injection" | "config" | "types";
  detail: string;
};

type CheckResult =
  | { ok: true; url: string; label: string }
  | { ok: false; url: string; failure: Omit<Failure, "slug" | "substrate"> };

/**
 * Maintenance script: the registry maintainer is the trust authority,
 * so any redirect target reachable from a registered URL is fair game
 * to follow. Production code paths use a per-entry allowlist; this
 * script doesn't need that bound.
 */
async function fetchAndScan(
  url: string,
): Promise<{ ok: true; body: string } | { ok: false; kind: "fetch" | "injection"; detail: string }> {
  let body: string;
  try {
    body = await fetchText(url, { checkRedirect: () => ({ ok: true }) });
  } catch (e) {
    const detail = e instanceof FetchError ? e.message : (e as Error).message;
    return { ok: false, kind: "fetch", detail };
  }
  const scan = scanForInjection(body);
  if (scan.hit) {
    const detail = scan.matches.map((m) => `${m.pattern}: ${m.sample}`).join(" | ");
    return { ok: false, kind: "injection", detail };
  }
  return { ok: true, body };
}

async function checkLlmsTxt(url: string): Promise<CheckResult> {
  const body = await fetchAndScan(url);
  if (!body.ok) return { ok: false, url, failure: { url, kind: body.kind, detail: body.detail } };
  let parsed;
  try {
    parsed = parseLlmsTxt(body.body);
  } catch (e) {
    return {
      ok: false,
      url,
      failure: { url, kind: "parse", detail: (e as Error).message },
    };
  }
  if (parsed.entries.length === 0) {
    return {
      ok: false,
      url,
      failure: {
        url,
        kind: "parse",
        detail: "Parser found zero link entries — file may be malformed.",
      },
    };
  }
  return { ok: true, url, label: `${parsed.entries.length} entries` };
}

async function checkSitemap(url: string): Promise<CheckResult> {
  const body = await fetchAndScan(url);
  if (!body.ok) return { ok: false, url, failure: { url, kind: body.kind, detail: body.detail } };
  const parsed = parseSitemap(body.body);
  if (parsed.urls.length === 0) {
    return {
      ok: false,
      url,
      failure: {
        url,
        kind: "parse",
        detail: "Sitemap parser found zero <loc> entries.",
      },
    };
  }
  const label =
    parsed.kind === "sitemapindex"
      ? `${parsed.urls.length} child sitemaps`
      : `${parsed.urls.length} urls`;
  return { ok: true, url, label };
}

async function checkTypes(slug: string, npmPackage: string): Promise<CheckResult> {
  const url = `npm:${npmPackage}`;
  try {
    const cache = createTypesCache();
    const { index } = await loadTypesIndex({ slug, npmPackage, cache });
    if (index.symbols.length === 0) {
      return {
        ok: false,
        url,
        failure: {
          url,
          kind: "types",
          detail: `types substrate produced 0 symbols for ${npmPackage}@${index.version}.`,
        },
      };
    }
    return {
      ok: true,
      url,
      label: `${index.symbols.length} symbols from ${npmPackage}@${index.version}`,
    };
  } catch (err) {
    return {
      ok: false,
      url,
      failure: { url, kind: "types", detail: (err as Error).message },
    };
  }
}

async function checkSubstrate(slug: string, sub: Substrate): Promise<CheckResult> {
  if (sub.kind === "llms-txt") return checkLlmsTxt(sub.url);
  if (sub.kind === "sitemap") return checkSitemap(sub.url);
  if (sub.kind === "types") return checkTypes(slug, sub.npm);
  return {
    ok: false,
    url: "",
    failure: {
      url: "",
      kind: "config",
      detail: `unknown substrate kind "${(sub as { kind: string }).kind}"`,
    },
  };
}

function substrateTarget(sub: Substrate): string {
  if (sub.kind === "llms-txt" || sub.kind === "sitemap") return sub.url;
  if (sub.kind === "types") return `npm:${sub.npm}`;
  return "<unknown>";
}

type Row =
  | { slug: string; substrate: string; url: string; ok: true; label: string }
  | { slug: string; substrate: string; url: string; ok: false; kind: string; detail: string };

function writeStatusMd(rows: Row[], when: Date): void {
  const here = dirname(fileURLToPath(import.meta.url));
  const path = resolve(here, "..", "STATUS.md");
  const okCount = rows.filter((r) => r.ok).length;
  const failCount = rows.length - okCount;
  const lines: string[] = [
    "# Registry status",
    "",
    `Last validated: \`${when.toISOString()}\`. ${okCount} OK / ${failCount} failing.`,
    "",
    "Generated by `pnpm validate-registry`. Don't edit by hand.",
    "",
    "| Slug | Substrate | Status | Source | Detail |",
    "| --- | --- | --- | --- | --- |",
  ];
  for (const r of rows) {
    const status = r.ok ? "OK" : `FAIL (${r.kind})`;
    const detail = r.ok ? r.label : r.detail.replace(/\|/g, "\\|");
    lines.push(
      `| \`${r.slug}\` | \`${r.substrate}\` | ${status} | ${r.url || "—"} | ${detail} |`,
    );
  }
  lines.push("");
  writeFileSync(path, lines.join("\n"));
}

async function main() {
  const registry = loadRegistry();
  const failures: Failure[] = [];
  const rows: Row[] = [];

  for (const [slug, entry] of Object.entries(registry) as [string, RegistryEntry][]) {
    for (const sub of entry.substrates) {
      const target = substrateTarget(sub);
      process.stdout.write(`Checking ${slug} [${sub.kind}] → ${target} ... `);
      const result = await checkSubstrate(slug, sub);
      if (result.ok) {
        process.stdout.write(`ok (${result.label})\n`);
        rows.push({
          slug,
          substrate: sub.kind,
          url: result.url,
          ok: true,
          label: result.label,
        });
      } else {
        const f = result.failure;
        process.stdout.write(`${f.kind.toUpperCase()} FAIL\n`);
        failures.push({ slug, substrate: sub.kind, ...f });
        rows.push({
          slug,
          substrate: sub.kind,
          url: f.url,
          ok: false,
          kind: f.kind,
          detail: f.detail,
        });
      }
    }
  }

  writeStatusMd(rows, new Date());

  if (failures.length > 0) {
    process.stderr.write(`\n${failures.length} failure(s):\n`);
    for (const f of failures) {
      process.stderr.write(`  [${f.kind}] ${f.slug} (${f.substrate}) ${f.url}\n    ${f.detail}\n`);
    }
    const report = JSON.stringify({ failures }, null, 2);
    process.stdout.write(`\n::report::${report}\n`);
    process.exit(1);
  }

  const substrateCount = rows.length;
  const slugCount = Object.keys(registry).length;
  process.stdout.write(
    `\nAll ${substrateCount} substrate(s) across ${slugCount} registry entries OK.\n`,
  );
}

main().catch((e) => {
  process.stderr.write(`fatal: ${(e as Error).stack ?? (e as Error).message}\n`);
  process.exit(2);
});
