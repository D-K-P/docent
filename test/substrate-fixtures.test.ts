/**
 * Live-fetch sanity check for every types substrate in the registry.
 * Network-gated: set DOCENT_TEST_NETWORK=1 to run. Off in default
 * `pnpm test` so unit tests stay offline-deterministic.
 *
 * Each fixture asserts the substrate loads AND a known-good symbol
 * appears in the extracted index. When you add a new types substrate,
 * add a fixture entry. Verification is automatic.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { loadTypesIndex, createTypesCache } from "../src/types-substrate.ts";

type Fixture = {
  slug: string;
  npm: string;
  /** A symbol name that MUST appear in the extracted types. Choose a
   *  stable, top-level export. If this symbol disappears across SDK
   *  versions, the fixture is the canary. */
  knownSymbol: string;
};

const FIXTURES: Fixture[] = [
  { slug: "trigger-dev", npm: "@trigger.dev/sdk", knownSymbol: "task" },
  { slug: "anthropic", npm: "@anthropic-ai/sdk", knownSymbol: "Anthropic" },
  { slug: "supabase", npm: "@supabase/supabase-js", knownSymbol: "createClient" },
  { slug: "drizzle", npm: "drizzle-orm", knownSymbol: "aliasedTable" },
  { slug: "vercel-ai-sdk", npm: "ai", knownSymbol: "generateText" },
  { slug: "resend", npm: "resend", knownSymbol: "Resend" },
  { slug: "fal-ai", npm: "@fal-ai/client", knownSymbol: "fal" },
  { slug: "upstash", npm: "@upstash/redis", knownSymbol: "Redis" },
  { slug: "posthog", npm: "posthog-js", knownSymbol: "PostHog" },
  { slug: "sentry", npm: "@sentry/nextjs", knownSymbol: "init" },
  { slug: "aws-sdk-s3", npm: "@aws-sdk/client-s3", knownSymbol: "S3Client" },
  { slug: "next-safe-action", npm: "next-safe-action", knownSymbol: "createSafeActionClient" },
  { slug: "react-hook-form", npm: "react-hook-form", knownSymbol: "useForm" },
  // cloudflare-workers intentionally omitted: @cloudflare/workers-types is
  // ambient (declare class / declare var, no `export` keywords at the root),
  // so the types substrate extracts 0 symbols. Cloudflare Workers is
  // registered as llms-txt only — see registry.json.
  // More entries added per task as substrates land.
];

const NETWORK = process.env.DOCENT_TEST_NETWORK === "1";

describe("types substrate fixtures (live)", () => {
  if (!NETWORK) {
    it.skip("set DOCENT_TEST_NETWORK=1 to run live substrate checks", () => {});
    return;
  }
  for (const f of FIXTURES) {
    it(`loads ${f.npm} and finds ${f.knownSymbol}`, async () => {
      const cache = createTypesCache();
      const { index } = await loadTypesIndex({
        slug: f.slug,
        npmPackage: f.npm,
        cache,
      });
      assert.ok(index.symbols.length > 0, `no symbols extracted from ${f.npm}`);
      const found = index.symbols.some((s) => s.name === f.knownSymbol);
      const unresolved = index.unresolved_exported_names.has(f.knownSymbol);
      assert.ok(
        found || unresolved,
        `expected ${f.knownSymbol} to be exported (directly or as cross-package re-export). ` +
          `Extracted symbols include: ${index.symbols.slice(0, 5).map((s) => s.name).join(", ")}`,
      );
    });
  }
});
