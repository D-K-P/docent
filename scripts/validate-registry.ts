#!/usr/bin/env node
/**
 * Registry health-check script. Used by `pnpm validate-registry`.
 *
 * For each entry: dispatch by source_type, GET the source URL, scan for
 * injection, run the relevant parser, fail loudly if zero entries were
 * extracted. Exits non-zero on any failure and emits a JSON `::report::`
 * line for downstream tooling.
 */
import { loadRegistry } from "../src/registry.ts";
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

async function main() {
  const registry = loadRegistry();
  const failures: Failure[] = [];

  for (const [slug, entry] of Object.entries(registry)) {
    if (entry.source_type === "llms-txt") {
      const url = entry.llms_txt_url;
      if (!url) {
        process.stdout.write(`Checking ${slug} → CONFIG FAIL (source_type=llms-txt but no llms_txt_url)\n`);
        failures.push({ slug, url: "", kind: "config", detail: "missing llms_txt_url" });
        continue;
      }
      process.stdout.write(`Checking ${slug} → ${url} ... `);
      const result = await fetchAndScan(url);
      if (!result.ok) {
        process.stdout.write(`${result.kind === "fetch" ? "FETCH" : "INJECTION"} FAIL\n`);
        failures.push({ slug, url, kind: result.kind, detail: result.detail });
        continue;
      }
      let parsed;
      try {
        parsed = parseLlmsTxt(result.body);
      } catch (e) {
        process.stdout.write(`PARSE FAIL\n`);
        failures.push({ slug, url, kind: "parse", detail: (e as Error).message });
        continue;
      }
      if (parsed.entries.length === 0) {
        process.stdout.write(`PARSE FAIL (no entries)\n`);
        failures.push({
          slug,
          url,
          kind: "parse",
          detail: "Parser found zero link entries — file may be malformed.",
        });
        continue;
      }
      process.stdout.write(`ok (${parsed.entries.length} entries)\n`);
      continue;
    }

    if (entry.source_type === "sitemap") {
      const url = entry.sitemap_url;
      if (!url) {
        process.stdout.write(`Checking ${slug} → CONFIG FAIL (source_type=sitemap but no sitemap_url)\n`);
        failures.push({ slug, url: "", kind: "config", detail: "missing sitemap_url" });
        continue;
      }
      process.stdout.write(`Checking ${slug} → ${url} ... `);
      const result = await fetchAndScan(url);
      if (!result.ok) {
        process.stdout.write(`${result.kind === "fetch" ? "FETCH" : "INJECTION"} FAIL\n`);
        failures.push({ slug, url, kind: result.kind, detail: result.detail });
        continue;
      }
      const parsed = parseSitemap(result.body);
      if (parsed.urls.length === 0) {
        process.stdout.write(`PARSE FAIL (no entries)\n`);
        failures.push({
          slug,
          url,
          kind: "parse",
          detail: "Sitemap parser found zero <loc> entries.",
        });
        continue;
      }
      const label =
        parsed.kind === "sitemapindex"
          ? `${parsed.urls.length} child sitemaps`
          : `${parsed.urls.length} urls`;
      process.stdout.write(`ok (${label})\n`);
      continue;
    }

    process.stdout.write(
      `Checking ${slug} → CONFIG FAIL (unknown source_type "${(entry as { source_type: string }).source_type}")\n`,
    );
    failures.push({
      slug,
      url: "",
      kind: "config",
      detail: `unknown source_type`,
    });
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
