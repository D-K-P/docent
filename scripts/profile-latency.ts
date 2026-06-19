/**
 * Profile cold-start and warm-cache latency across the pipeline functions
 * against a representative source. Outputs a table; no assertions.
 * Run before/after changes that touch the fetch path.
 */
import { performance } from "node:perf_hooks";
import { findSubstrate, loadRegistry } from "../src/registry.js";
import { createIndexCache, loadIndex } from "../src/index-pipeline.js";
import { createPageCache, loadPage } from "../src/page-pipeline.js";
import { createTypesCache, loadTypesIndex } from "../src/types-substrate.js";
import { createSourceHealth } from "../src/source-health.js";

const SLUG = process.argv[2] ?? "trigger-dev";
const registry = loadRegistry();
const entry = registry[SLUG];
if (!entry) {
  console.error(`unknown slug: ${SLUG}`);
  process.exit(2);
}

type Result = { label: string; ms: number; ok: boolean };

async function timed<T>(label: string, fn: () => Promise<T>): Promise<Result> {
  const t0 = performance.now();
  try {
    await fn();
    return { label, ms: performance.now() - t0, ok: true };
  } catch (err) {
    console.error(`  ${label} threw:`, (err as Error).message);
    return { label, ms: performance.now() - t0, ok: false };
  }
}

async function run(): Promise<void> {
  const indexCache = createIndexCache();
  const pageCache = createPageCache();
  const typesCache = createTypesCache();
  const health = createSourceHealth();
  const inScope = [SLUG];

  const results: Result[] = [];

  results.push(
    await timed("loadIndex (cold)", () =>
      loadIndex({ slug: SLUG, registry, inScope, cache: indexCache, health }),
    ),
  );
  results.push(
    await timed("loadIndex (warm)", () =>
      loadIndex({ slug: SLUG, registry, inScope, cache: indexCache, health }),
    ),
  );

  // Pick a known URL from the index for page tests.
  const loaded = await loadIndex({
    slug: SLUG,
    registry,
    inScope,
    cache: indexCache,
    health,
  });
  const url = loaded.parsed.entries[0]?.url;
  if (url) {
    results.push(
      await timed("loadPage (cold)", () =>
        loadPage({
          slug: SLUG,
          url,
          registry,
          inScope,
          cache: pageCache,
          health,
        }),
      ),
    );
    results.push(
      await timed("loadPage (warm)", () =>
        loadPage({
          slug: SLUG,
          url,
          registry,
          inScope,
          cache: pageCache,
          health,
        }),
      ),
    );
  }

  // Types substrate, if present. findSubstrate narrows the result so we can
  // read `.npm` without a cast.
  const typesSubstrate = findSubstrate(entry, "types");
  if (typesSubstrate) {
    const npmPackage = typesSubstrate.npm;
    results.push(
      await timed("loadTypesIndex (cold)", () =>
        loadTypesIndex({ slug: SLUG, npmPackage, cache: typesCache, health }),
      ),
    );
    results.push(
      await timed("loadTypesIndex (warm)", () =>
        loadTypesIndex({ slug: SLUG, npmPackage, cache: typesCache, health }),
      ),
    );
  }

  console.log(`\nLatency profile — ${SLUG}\n`);
  console.log("| Operation | Time (ms) | OK |");
  console.log("| --- | --- | --- |");
  for (const r of results) {
    console.log(`| ${r.label} | ${r.ms.toFixed(0)} | ${r.ok ? "✓" : "✗"} |`);
  }
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
