#!/usr/bin/env node
/**
 * Registry health-check script. Used by `pnpm validate-registry`.
 *
 * For each entry: dispatch by source_type, GET the source URL, scan for
 * injection, run the relevant parser, fail loudly if zero entries were
 * extracted. Exits non-zero on any failure and emits a JSON `::report::`
 * line for downstream tooling.
 */
import { loadRegistry, type RegistryEntry } from "../src/registry.ts";
import { fetchText, FetchError } from "../src/fetcher.ts";
import { parseLlmsTxt } from "../src/parser.ts";
import { parseSitemap } from "../src/sitemap-parser.ts";
import { scanForInjection } from "../src/injection-scan.ts";

type Failure = {
  slug: string;
  url: string;
  kind: "fetch" | "parse" | "injection" | "config";
  detail: string;
};

type CheckResult =
  | { ok: true; url: string; label: string }
  | { ok: false; url: string; failure: Omit<Failure, "slug"> };

async function fetchAndScan(
  url: string,
): Promise<{ ok: true; body: string } | { ok: false; kind: "fetch" | "injection"; detail: string }> {
  let body: string;
  try {
    body = await fetchText(url);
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

async function checkEntry(slug: string, entry: RegistryEntry): Promise<CheckResult> {
  if (entry.source_type === "llms-txt") {
    if (!entry.llms_txt_url) {
      return {
        ok: false,
        url: "",
        failure: { url: "", kind: "config", detail: "missing llms_txt_url" },
      };
    }
    return checkLlmsTxt(entry.llms_txt_url);
  }
  if (entry.source_type === "sitemap") {
    if (!entry.sitemap_url) {
      return {
        ok: false,
        url: "",
        failure: { url: "", kind: "config", detail: "missing sitemap_url" },
      };
    }
    return checkSitemap(entry.sitemap_url);
  }
  return {
    ok: false,
    url: "",
    failure: {
      url: "",
      kind: "config",
      detail: `unknown source_type "${(entry as { source_type: string }).source_type}"`,
    },
  };
  // Unreachable: type system guarantees entry.source_type is exhaustive.
  void slug;
}

async function main() {
  const registry = loadRegistry();
  const failures: Failure[] = [];

  for (const [slug, entry] of Object.entries(registry)) {
    const target =
      entry.source_type === "llms-txt"
        ? entry.llms_txt_url
        : entry.sitemap_url;
    process.stdout.write(`Checking ${slug} → ${target ?? "<no url>"} ... `);
    const result = await checkEntry(slug, entry);
    if (result.ok) {
      process.stdout.write(`ok (${result.label})\n`);
    } else {
      const f = result.failure;
      process.stdout.write(`${f.kind.toUpperCase()} FAIL\n`);
      failures.push({ slug, ...f });
    }
  }

  if (failures.length > 0) {
    process.stderr.write(`\n${failures.length} failure(s):\n`);
    for (const f of failures) {
      process.stderr.write(`  [${f.kind}] ${f.slug} ${f.url}\n    ${f.detail}\n`);
    }
    const report = JSON.stringify({ failures }, null, 2);
    process.stdout.write(`\n::report::${report}\n`);
    process.exit(1);
  }

  process.stdout.write(`\nAll ${Object.keys(registry).length} registry entries OK.\n`);
}

main().catch((e) => {
  process.stderr.write(`fatal: ${(e as Error).stack ?? (e as Error).message}\n`);
  process.exit(2);
});
