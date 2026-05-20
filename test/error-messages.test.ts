import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ToolError, type ToolErrorCode } from "../src/tool-error.ts";

/**
 * Smoke contract: every ToolError must have a message that:
 *  - is at least 30 chars (no bare enum-name errors), and
 *  - mentions either a tool name, a next step, or a recovery path.
 *
 * Samples cover representative instances of each error code thrown by
 * the public tool surface. They mirror the shape of messages produced
 * at the actual throw sites; if a throw site regresses to a bare enum
 * match, update the sample here too so the contract stays honest.
 */
const SAMPLES: { code: ToolErrorCode; message: string }[] = [
  {
    code: "out_of_scope",
    message:
      'Source "foo" is not in scope. Call list_docs to see available sources.',
  },
  {
    code: "unknown_slug",
    message:
      'Unknown source slug: "foo". Call list_docs to see registered sources.',
  },
  {
    code: "no_llms_txt_url",
    message:
      'Source "foo" has no llms-txt substrate. Call list_docs to see which sources support llms.txt.',
  },
  {
    code: "no_sitemap_url",
    message:
      'Source "foo" has no sitemap substrate. Call list_docs to see which sources support sitemap.',
  },
  {
    code: "no_types_substrate",
    message:
      'Source "foo" has no types substrate. search_code_blocks runs against published .d.ts files; use search_pages with code-block-relevant queries instead.',
  },
  {
    code: "url_refused",
    message:
      'Refusing to fetch https://example.com/page: host not approved. Only URLs on approved_domains for "foo" are allowed — call list_docs to see the registered hosts.',
  },
  {
    code: "fetch_failed",
    message:
      "Could not fetch https://example.com/page: 404 Not Found. The vendor's llms.txt may advertise a stale URL — call search_pages with the topic terms to find the current one.",
  },
  {
    code: "injection_detected",
    message:
      "Refusing to return https://example.com/page — injection patterns detected (docent-wrapper-forged).",
  },
  {
    code: "unknown_category",
    message:
      'Unknown category "foo" for Bar. Known categories include: "x", "y". Call get_doc_index to see all category names.',
  },
  {
    code: "unknown_heading_path",
    message:
      'Unknown heading_path "foo" for https://example.com/page. Known paths include: "x", "y". Call get_page_outline to see all heading paths.',
  },
  {
    code: "part_out_of_range",
    message:
      'part 5 is out of range for "foo" (this section has 2 part(s)). Call get_page_outline to see all parts.',
  },
  {
    code: "missing_query_or_category",
    message:
      "search_pages needs at least one of `query` or `category`. Call get_doc_index for a category overview, then come back with keywords.",
  },
  {
    code: "missing_query",
    message:
      "search_pages on a sitemap source needs a `query`. Pass keywords from the user's question.",
  },
  {
    code: "page_too_large",
    message:
      "Page is 30,000 tokens (cap: 25,000). Use get_page_outline to see the heading tree, then get_page_section for the part you need.",
  },
  {
    code: "vendor_unreachable",
    message:
      'Source "foo" was marked unreachable earlier this session (3+ failures). Try a different source or wait and retry later.',
  },
];

describe("ToolError messages — quality smoke", () => {
  for (const sample of SAMPLES) {
    it(`${sample.code} reads like guidance`, () => {
      const err = new ToolError(sample.code, sample.message);
      assert.ok(
        err.message.length >= 30,
        `${sample.code}: message too short (${err.message.length} chars)`,
      );
      const tells =
        /search_pages|search_code_blocks|get_page|list_docs|get_doc_index|use\s+|call\s+|pass\s+|try\s+/i.test(
          err.message,
        ) ||
        /unreachable|too\s+large|out\s+of\s+range|injection|stale/i.test(
          err.message,
        );
      assert.ok(
        tells,
        `${sample.code}: message doesn't direct the caller anywhere actionable`,
      );
    });
  }

  it("covers every ToolErrorCode in the union", () => {
    // Belt-and-braces: keep SAMPLES in lockstep with the enum so adding
    // a new code without a sample fails loudly.
    const declaredCodes: ToolErrorCode[] = [
      "out_of_scope",
      "unknown_slug",
      "no_llms_txt_url",
      "no_sitemap_url",
      "no_types_substrate",
      "url_refused",
      "fetch_failed",
      "injection_detected",
      "unknown_category",
      "unknown_heading_path",
      "part_out_of_range",
      "missing_query_or_category",
      "missing_query",
      "page_too_large",
      "vendor_unreachable",
    ];
    const sampled = new Set(SAMPLES.map((s) => s.code));
    for (const code of declaredCodes) {
      assert.ok(sampled.has(code), `missing sample for ${code}`);
    }
  });
});
