/**
 * Behaviour added in the recent feature pass:
 *   - confidence-gated narrowing in both search tools
 *   - code-shaped query tokenisation
 *   - dead-URL filter and 404 → suggested_recovery
 *   - get_page_full's page_too_large refusal
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { Registry } from "../src/registry.ts";
import { searchPages } from "../src/tools/search-pages.ts";
import { getPageOutline } from "../src/tools/get-page-outline.ts";
import { getPageFull } from "../src/tools/get-page-full.ts";
import { ToolError } from "../src/tool-error.ts";
import { FetchError } from "../src/fetcher.ts";
import { DeadUrlSet } from "../src/dead-urls.ts";
import { FOCUSED_SEARCH_RESULTS, MAX_FULL_PAGE_TOKENS } from "../src/limits.ts";

const registry: Registry = {
  acme: {
    name: "Acme API",
    description: "Test entry",
    llms_txt_url: "https://docs.acme.example/llms.txt",
    approved_domains: ["docs.acme.example"],
    source_type: "llms-txt",
    tier: "official",
    homepage: "https://docs.acme.example",
  },
  "ai-sdk": {
    name: "AI SDK",
    description: "x",
    sitemap_url: "https://ai-sdk.example/sitemap.xml",
    approved_domains: ["ai-sdk.example"],
    source_type: "sitemap",
    tier: "official",
    homepage: "https://ai-sdk.example",
  },
};
const allSlugs = Object.keys(registry);

describe("searchPages — confidence-gated narrowing", () => {
  it("auto-narrows the cap to 5 when the top score dominates the runner-up", async () => {
    // Top matches all 4 query tokens (score 4); 10 runners-up match 2
    // tokens each (score 2). Floor is ceil(4/2)=2 → all 11 pass. Top 4
    // vs second 2 → ratio 2 ≥ DOMINANCE_RATIO → cap narrows to 5.
    const lines = [
      "# Acme",
      "",
      "> docs.",
      "",
      "## Docs",
      "",
      "- [Top: stream tokens via tool](https://docs.acme.example/winner): all four tokens here.",
    ];
    for (let i = 0; i < 10; i++) {
      lines.push(`- [Runner ${i}: stream tokens](https://docs.acme.example/p/${i}): two tokens.`);
    }
    const result = await searchPages({
      slug: "acme",
      registry,
      inScope: allSlugs,
      cache: new Map(),
      fetcher: async () => lines.join("\n"),
      query: "stream tokens via tool",
    });
    assert.equal(result.pages.length, FOCUSED_SEARCH_RESULTS);
    assert.equal(result.pages[0]!.title, "Top: stream tokens via tool");
  });

  it("keeps the full cap of 15 when scores cluster (no dominant top)", async () => {
    // Several entries each match all query tokens — no clear winner.
    const lines = ["# Acme", "", "> docs.", "", "## Docs", ""];
    for (let i = 0; i < 20; i++) {
      lines.push(
        `- [Page ${i} stream tokens via tool](https://docs.acme.example/p/${i}): stream tokens via tool.`,
      );
    }
    const result = await searchPages({
      slug: "acme",
      registry,
      inScope: allSlugs,
      cache: new Map(),
      fetcher: async () => lines.join("\n"),
      query: "stream tokens via tool",
    });
    assert.equal(result.pages.length, 15);
    assert.equal(result.truncated, true);
  });
});

describe("searchPages — code-shaped query tokenisation", () => {
  it("splits dotted names so each part can match a URL segment", async () => {
    const idx = [
      "# Acme",
      "",
      "> docs.",
      "",
      "## Docs",
      "",
      "- [Wait](https://docs.acme.example/runs/wait)",
      "- [Create token](https://docs.acme.example/api/createToken)",
      "- [Unrelated](https://docs.acme.example/billing)",
      "",
    ].join("\n");
    const result = await searchPages({
      slug: "acme",
      registry,
      inScope: allSlugs,
      cache: new Map(),
      fetcher: async () => idx,
      query: "wait.createToken",
    });
    const titles = result.pages.map((p) => p.title);
    assert.ok(titles.includes("Wait"), "wait should match the dotted query");
    assert.ok(titles.includes("Create token"), "createToken should match the dotted query");
    assert.ok(!titles.includes("Unrelated"));
  });

  it("splits hyphenated queries to match individual tokens", async () => {
    const idx = [
      "# Acme",
      "",
      "> docs.",
      "",
      "## Docs",
      "",
      "- [Edge functions](https://docs.acme.example/edge-functions)",
      "- [Streaming](https://docs.acme.example/streaming)",
      "",
    ].join("\n");
    const result = await searchPages({
      slug: "acme",
      registry,
      inScope: allSlugs,
      cache: new Map(),
      fetcher: async () => idx,
      query: "edge-functions",
    });
    assert.equal(result.pages[0]!.title, "Edge functions");
  });
});

describe("searchPages — dead-URL filter", () => {
  it("excludes URLs the session has marked dead", async () => {
    const idx = [
      "# Acme",
      "",
      "> docs.",
      "",
      "## Docs",
      "",
      "- [Stream live](https://docs.acme.example/live): stream content.",
      "- [Stream dead](https://docs.acme.example/dead): stream content.",
      "",
    ].join("\n");
    const dead = new DeadUrlSet();
    dead.add("https://docs.acme.example/dead");
    const result = await searchPages({
      slug: "acme",
      registry,
      inScope: allSlugs,
      cache: new Map(),
      fetcher: async () => idx,
      query: "stream",
      deadUrls: dead,
    });
    const urls = result.pages.map((p) => p.url);
    assert.ok(urls.includes("https://docs.acme.example/live"));
    assert.ok(!urls.includes("https://docs.acme.example/dead"));
  });
});

describe("searchPages — confidence-gated narrowing", () => {
  it("auto-narrows the cap to 5 when the top score dominates", async () => {
    // Top URL contains all 4 tokens; runners-up contain 2 each.
    // Floor=2, top score 4, second 2, ratio 2 → cap narrows to 5.
    const urls = [
      "<url><loc>https://ai-sdk.example/docs/streaming/agents/tools/foo</loc></url>",
    ];
    for (let i = 0; i < 10; i++) {
      urls.push(`<url><loc>https://ai-sdk.example/p/${i}/streaming-agents</loc></url>`);
    }
    const sitemap = `<urlset>${urls.join("")}</urlset>`;
    const result = await searchPages({
      slug: "ai-sdk",
      registry,
      inScope: allSlugs,
      cache: new Map(),
      fetcher: async () => sitemap,
      query: "streaming agents tools foo",
    });
    assert.equal(result.pages.length, FOCUSED_SEARCH_RESULTS);
  });
});

describe("searchPages — dead-URL filter", () => {
  it("excludes URLs the session has marked dead", async () => {
    const sitemap =
      "<urlset>" +
      "<url><loc>https://ai-sdk.example/docs/live/streaming</loc></url>" +
      "<url><loc>https://ai-sdk.example/docs/dead/streaming</loc></url>" +
      "</urlset>";
    const dead = new DeadUrlSet();
    dead.add("https://ai-sdk.example/docs/dead/streaming");
    const result = await searchPages({
      slug: "ai-sdk",
      registry,
      inScope: allSlugs,
      cache: new Map(),
      fetcher: async () => sitemap,
      query: "streaming",
      deadUrls: dead,
    });
    const paths = result.pages.map((p) => p.path);
    assert.ok(paths.includes("/docs/live/streaming"));
    assert.ok(!paths.includes("/docs/dead/streaming"));
  });
});

describe("getPageFull — page_too_large refusal", () => {
  // estimateTokens uses ceil(len/4); we need length > MAX_FULL_PAGE_TOKENS * 4.
  const oversizedBody =
    "# Big page\n\n" +
    "## Section A\n\nContent.\n\n## Section B\n\nContent.\n\n" +
    "x".repeat(MAX_FULL_PAGE_TOKENS * 4 + 100);

  it("refuses with a page_too_large error and names top-level headings", async () => {
    let caught: ToolError | null = null;
    try {
      await getPageFull({
        slug: "acme",
        url: "https://docs.acme.example/big",
        registry,
        inScope: allSlugs,
        cache: new Map(),
        fetcher: async () => oversizedBody,
      });
    } catch (e) {
      caught = e as ToolError;
    }
    assert.ok(caught, "expected getPageFull to throw");
    assert.equal(caught!.code, "page_too_large");
    assert.match(caught!.message, /Section A/);
    assert.match(caught!.message, /get_page_outline/);
  });

  it("returns normally for pages under the cap", async () => {
    const small =
      "# Small\n\nContent that's well under the cap.\n\n## Sub\n\nAlso small.\n";
    const result = await getPageFull({
      slug: "acme",
      url: "https://docs.acme.example/small",
      registry,
      inScope: allSlugs,
      cache: new Map(),
      fetcher: async () => small,
    });
    assert.match(result.text, /^<docent:doc /);
    assert.ok(result.tokens > 0);
    assert.ok(result.tokens <= MAX_FULL_PAGE_TOKENS);
  });
});

describe("searchPages — coverage classification", () => {
  it('reports coverage "none" when no pages match the query', async () => {
    const idx = [
      "# Acme",
      "",
      "> docs.",
      "",
      "## Docs",
      "",
      "- [Quickstart](https://docs.acme.example/qs): Five minutes.",
      "- [Auth](https://docs.acme.example/auth): API keys.",
      "",
    ].join("\n");
    const result = await searchPages({
      slug: "acme",
      registry,
      inScope: allSlugs,
      fetcher: async () => idx,
      query: "no-such-thing",
    });
    assert.equal(result.coverage, "none");
    assert.match(result.coverage_reason, /No pages matched/);
    assert.equal(result.pages.length, 0);
  });

  it('reports coverage "strong" for a niche topic with a single high-relevance match', async () => {
    // The user-flagged calibration case: "sustainable use license"
    // returns one page that matches all query tokens. That's a niche
    // topic with a canonical answer, not weak coverage.
    const idx = [
      "# Acme",
      "",
      "> docs.",
      "",
      "## Docs",
      "",
      "- [Sustainable Use License](https://docs.acme.example/license): The license.",
      "- [Quickstart](https://docs.acme.example/qs): Five minutes.",
      "- [Other](https://docs.acme.example/other): Unrelated.",
      "",
    ].join("\n");
    const result = await searchPages({
      slug: "acme",
      registry,
      inScope: allSlugs,
      fetcher: async () => idx,
      query: "sustainable use license",
    });
    assert.equal(result.coverage, "strong");
    assert.equal(result.pages.length, 1);
    assert.equal(result.pages[0]!.title, "Sustainable Use License");
    assert.match(result.coverage_reason, /3\/3 query tokens/);
  });

  it('reports coverage "strong" for a single-token query with one match', async () => {
    const idx = [
      "# Acme",
      "",
      "> docs.",
      "",
      "## Docs",
      "",
      "- [Billing](https://docs.acme.example/billing): How billing works.",
      "- [Quickstart](https://docs.acme.example/qs): Five minutes.",
      "",
    ].join("\n");
    const result = await searchPages({
      slug: "acme",
      registry,
      inScope: allSlugs,
      fetcher: async () => idx,
      query: "billing",
    });
    assert.equal(result.coverage, "strong");
    assert.equal(result.pages.length, 1);
  });

  it('reports coverage "weak" when top result matches less than half the query tokens', async () => {
    const idx = [
      "# Acme",
      "",
      "> docs.",
      "",
      "## Docs",
      "",
      "- [Stream](https://docs.acme.example/stream): Stream content.",
      "- [Other one](https://docs.acme.example/other-stream): Stream content.",
      "- [Third](https://docs.acme.example/third-stream): Stream content.",
      "",
    ].join("\n");
    const result = await searchPages({
      slug: "acme",
      registry,
      inScope: allSlugs,
      fetcher: async () => idx,
      // 4-token query, top result matches only 1 token ("stream") → weak.
      query: "stream foundations grpc websockets",
    });
    assert.equal(result.coverage, "weak");
    assert.match(result.coverage_reason, /1\/4 query tokens/);
  });

  it('reports coverage "strong" when 3+ results match >= half the query tokens', async () => {
    const idx = [
      "# Acme",
      "",
      "> docs.",
      "",
      "## Docs",
      "",
      "- [Stream tokens A](https://docs.acme.example/a): Stream tokens A.",
      "- [Stream tokens B](https://docs.acme.example/b): Stream tokens B.",
      "- [Stream tokens C](https://docs.acme.example/c): Stream tokens C.",
      "- [Stream tokens D](https://docs.acme.example/d): Stream tokens D.",
      "",
    ].join("\n");
    const result = await searchPages({
      slug: "acme",
      registry,
      inScope: allSlugs,
      fetcher: async () => idx,
      query: "stream tokens",
    });
    assert.equal(result.coverage, "strong");
  });
});

describe("searchPages — lazy cache enrichment", () => {
  it("surfaces a cached page's derived description as enrichment with source=cache", async () => {
    // Pre-populate the page cache with a parsed page, then run a search
    // that returns the same URL. The result should carry an enrichment
    // tagged source=cache, with the page's fetched_at, not the search's.
    const pageBody =
      "---\ntitle: Sustainable Use License\ndescription: Trigger.dev is licensed under our Sustainable Use License (a Fair-Code license).\n---\n\n# Sustainable Use License\n";
    const pageCache = new Map();
    const pageFetchedAt = new Date("2026-04-01T12:00:00Z");
    // Manually populate the cache the way page-pipeline does internally.
    const url = "https://docs.trigger.dev/sustainable-use-license";
    const { parsePage } = await import("../src/page-parser.ts");
    const { buildSectionTree } = await import("../src/sectioner.ts");
    const parsed = parsePage(pageBody);
    pageCache.set(url, {
      url,
      parsed,
      tree: buildSectionTree(parsed),
      empty: false,
      fetchedAt: pageFetchedAt,
    });

    const llmsTxt =
      "# Trigger.dev\n\n> Background jobs.\n\n## Docs\n\n- [Sustainable Use License](https://docs.trigger.dev/sustainable-use-license)\n";
    const result = await searchPages({
      slug: "trigger-dev",
      registry: {
        ...registry,
        "trigger-dev": {
          name: "Trigger.dev",
          description: "x",
          llms_txt_url: "https://trigger.dev/docs/llms.txt",
          approved_domains: ["docs.trigger.dev"],
          source_type: "llms-txt",
          tier: "official",
          homepage: "https://trigger.dev",
        },
      },
      inScope: ["trigger-dev"],
      pageCache,
      fetcher: async () => llmsTxt,
      query: "sustainable use license",
    });
    assert.equal(result.pages.length, 1);
    const hit = result.pages[0]!;
    assert.ok(hit.enrichment, "expected cached page to be enriched");
    assert.equal(hit.enrichment!.source, "cache");
    assert.equal(hit.enrichment!.fetched_at, pageFetchedAt.toISOString());
    assert.match(hit.enrichment!.excerpt, /Sustainable Use License/);
  });

  it("does not enrich when pageCache is not provided", async () => {
    const idx =
      "# Acme\n\n> docs.\n\n## Docs\n\n- [Wait](https://docs.acme.example/wait): The wait node.\n";
    const result = await searchPages({
      slug: "acme",
      registry,
      inScope: allSlugs,
      fetcher: async () => idx,
      query: "wait",
    });
    assert.equal(result.pages[0]!.enrichment, undefined);
  });
});

describe("searchPages — with_excerpts (Explicit Batch Fetch)", () => {
  it("fetches outlines for top results and surfaces excerpts with source=fetch", async () => {
    const idx =
      "# Acme\n\n> docs.\n\n## Docs\n\n- [Wait](https://docs.acme.example/wait): bare title only.\n";
    const pageBody =
      "---\ntitle: Wait\ndescription: The Wait node pauses workflow execution for a specified time.\n---\n\n# Wait\n";

    const pageCache = new Map();
    const result = await searchPages({
      slug: "acme",
      registry,
      inScope: allSlugs,
      pageCache,
      query: "wait",
      with_excerpts: true,
      fetcher: async (url: string) => {
        if (url.endsWith("/llms.txt")) return idx;
        return pageBody;
      },
    });
    assert.equal(result.pages.length, 1);
    const hit = result.pages[0]!;
    assert.ok(hit.enrichment, "expected with_excerpts to enrich");
    assert.equal(hit.enrichment!.source, "fetch");
    assert.match(hit.enrichment!.excerpt, /Wait node pauses/);
  });

  it("forces the focused cap (5) when with_excerpts is true", async () => {
    const lines = ["# Acme", "", "> docs.", "", "## Docs", ""];
    for (let i = 0; i < 20; i++) {
      lines.push(`- [Page ${i} stream](https://docs.acme.example/p/${i}): stream content.`);
    }
    const pageBody =
      "---\ntitle: Page\ndescription: Some page content.\n---\n\n# Page\n";
    const pageCache = new Map();
    const result = await searchPages({
      slug: "acme",
      registry,
      inScope: allSlugs,
      pageCache,
      query: "stream",
      with_excerpts: true,
      fetcher: async (url: string) => {
        if (url.endsWith("/llms.txt")) return lines.join("\n");
        return pageBody;
      },
    });
    assert.equal(result.pages.length, FOCUSED_SEARCH_RESULTS);
    assert.equal(result.truncated, true);
    // Every result should be enriched — none should be missed.
    for (const p of result.pages) {
      assert.ok(p.enrichment);
      assert.equal(p.enrichment!.source, "fetch");
    }
  });

  it("falls back gracefully when an enrichment fetch fails", async () => {
    const idx =
      "# Acme\n\n> docs.\n\n## Docs\n\n- [Wait](https://docs.acme.example/wait): bare title only.\n";
    const pageCache = new Map();
    const result = await searchPages({
      slug: "acme",
      registry,
      inScope: allSlugs,
      pageCache,
      query: "wait",
      with_excerpts: true,
      fetcher: async (url: string) => {
        if (url.endsWith("/llms.txt")) return idx;
        throw new Error("simulated network failure");
      },
    });
    assert.equal(result.pages.length, 1);
    // Search response still arrives; that one hit just isn't enriched.
    assert.equal(result.pages[0]!.enrichment, undefined);
  });
});

describe("page fetch — 404 yields suggested_recovery and marks URL dead", () => {
  it("attaches suggested_recovery to fetch_failed and adds the URL to deadUrls", async () => {
    const dead = new DeadUrlSet();
    let caught: ToolError | null = null;
    try {
      await getPageOutline({
        slug: "acme",
        url: "https://docs.acme.example/evaluate/temporal-cloud/pricing",
        registry,
        inScope: allSlugs,
        cache: new Map(),
        deadUrls: dead,
        fetcher: async () => {
          throw new FetchError("GET … failed: HTTP 404", { status: 404 });
        },
      });
    } catch (e) {
      caught = e as ToolError;
    }
    assert.ok(caught);
    assert.equal(caught!.code, "fetch_failed");
    assert.ok(caught!.data?.suggested_recovery);
    const recovery = caught!.data!.suggested_recovery!;
    assert.equal(recovery.tool, "search_doc_pages");
    assert.equal(recovery.args.source, "acme");
    assert.match(String(recovery.args.query), /evaluate/);
    assert.match(String(recovery.args.query), /pricing/);
    assert.equal(
      dead.has("https://docs.acme.example/evaluate/temporal-cloud/pricing"),
      true,
    );
  });

  it("does not attach suggested_recovery for non-404 errors", async () => {
    let caught: ToolError | null = null;
    try {
      await getPageOutline({
        slug: "acme",
        url: "https://docs.acme.example/foo",
        registry,
        inScope: allSlugs,
        cache: new Map(),
        fetcher: async () => {
          throw new Error("network down");
        },
      });
    } catch (e) {
      caught = e as ToolError;
    }
    assert.ok(caught);
    assert.equal(caught!.code, "fetch_failed");
    assert.equal(caught!.data, undefined);
  });
});
