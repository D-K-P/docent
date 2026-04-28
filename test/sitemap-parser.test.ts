import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseSitemap } from "../src/sitemap-parser.ts";

describe("parseSitemap — <urlset>", () => {
  it("extracts loc + lastmod from a flat urlset", () => {
    const xml =
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
      "  <url>" +
      "    <loc>https://ai-sdk.dev/docs/foundations/streaming</loc>" +
      "    <lastmod>2026-04-15</lastmod>" +
      "  </url>" +
      "  <url>" +
      "    <loc>https://ai-sdk.dev/docs/reference/generate-text</loc>" +
      "  </url>" +
      "</urlset>";
    const result = parseSitemap(xml);
    assert.equal(result.kind, "urlset");
    assert.equal(result.urls.length, 2);
    assert.equal(result.urls[0]!.loc, "https://ai-sdk.dev/docs/foundations/streaming");
    assert.equal(result.urls[0]!.lastmod, "2026-04-15");
    assert.equal(result.urls[1]!.loc, "https://ai-sdk.dev/docs/reference/generate-text");
    assert.equal(result.urls[1]!.lastmod, undefined);
  });

  it("returns an empty urlset for a sitemap with no <url> entries", () => {
    const xml =
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"></urlset>';
    const result = parseSitemap(xml);
    assert.equal(result.kind, "urlset");
    assert.deepEqual(result.urls, []);
  });

  it("decodes XML entities in <loc> values", () => {
    const xml =
      "<urlset><url><loc>https://example.com/path?a=1&amp;b=2</loc></url></urlset>";
    const result = parseSitemap(xml);
    assert.equal(result.urls[0]!.loc, "https://example.com/path?a=1&b=2");
  });
});

describe("parseSitemap — <sitemapindex>", () => {
  it("returns child sitemap URLs from a <sitemapindex>", () => {
    const xml =
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
      "  <sitemap><loc>https://ai-sdk.dev/sitemap-docs.xml</loc></sitemap>" +
      "  <sitemap><loc>https://ai-sdk.dev/sitemap-blog.xml</loc></sitemap>" +
      "</sitemapindex>";
    const result = parseSitemap(xml);
    assert.equal(result.kind, "sitemapindex");
    assert.deepEqual(result.urls.map((u) => u.loc), [
      "https://ai-sdk.dev/sitemap-docs.xml",
      "https://ai-sdk.dev/sitemap-blog.xml",
    ]);
  });
});

describe("parseSitemap — malformed input", () => {
  it("returns empty urlset rather than throwing on garbage input", () => {
    const result = parseSitemap("not xml at all");
    assert.equal(result.kind, "urlset");
    assert.deepEqual(result.urls, []);
  });
});
