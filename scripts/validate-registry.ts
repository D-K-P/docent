#!/usr/bin/env node
/**
 * Registry health-check script. Used by `pnpm validate-registry` and the
 * GitHub Actions nightly cron.
 *
 * For each entry: GET the `llms_txt_url`, scan for injection, run the parser,
 * fail loudly if zero entries were extracted. Exits non-zero on any failure
 * and emits a JSON `::report::` line for the workflow to feed into the
 * auto-opened tracking issue.
 */
import { loadRegistry } from "../src/registry.ts";
import { fetchText, FetchError } from "../src/fetcher.ts";
import { parseLlmsTxt } from "../src/parser.ts";
import { scanForInjection } from "../src/injection-scan.ts";

type Failure = {
  slug: string;
  url: string;
  kind: "fetch" | "parse" | "injection";
  detail: string;
};

async function main() {
  const registry = loadRegistry();
  const failures: Failure[] = [];

  for (const [slug, entry] of Object.entries(registry)) {
    const url = entry.llms_txt_url;
    process.stdout.write(`Checking ${slug} → ${url} ... `);

    let body: string;
    try {
      body = await fetchText(url);
    } catch (e) {
      const detail = e instanceof FetchError ? e.message : (e as Error).message;
      process.stdout.write(`FETCH FAIL\n`);
      failures.push({ slug, url, kind: "fetch", detail });
      continue;
    }

    const scan = scanForInjection(body);
    if (scan.hit) {
      const detail = scan.matches.map((m) => `${m.pattern}: ${m.sample}`).join(" | ");
      process.stdout.write(`INJECTION DETECTED\n`);
      failures.push({ slug, url, kind: "injection", detail });
      continue;
    }

    let parsed;
    try {
      parsed = parseLlmsTxt(body);
    } catch (e) {
      process.stdout.write(`PARSE FAIL\n`);
      failures.push({
        slug,
        url,
        kind: "parse",
        detail: (e as Error).message,
      });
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
  }

  if (failures.length > 0) {
    process.stderr.write(`\n${failures.length} failure(s):\n`);
    for (const f of failures) {
      process.stderr.write(`  [${f.kind}] ${f.slug} ${f.url}\n    ${f.detail}\n`);
    }
    // Emit a JSON report for the workflow to feed into the issue body.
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
