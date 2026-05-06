import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { validateRegistry, RegistryError } from "../src/registry.ts";

const here = dirname(fileURLToPath(import.meta.url));

describe("validateRegistry", () => {
  it("accepts the shipped registry.json", () => {
    const raw = JSON.parse(
      readFileSync(resolve(here, "..", "registry.json"), "utf8"),
    );
    const reg = validateRegistry(raw);
    assert.ok(reg.anthropic);
    assert.ok(reg["trigger-dev"]);
    assert.ok(reg["fal-ai"]);
    assert.ok(reg.exa);
    assert.ok(reg.exa.approved_domains.includes("docs.exa.ai"));
  });

  it("rejects a non-object top level", () => {
    assert.throws(() => validateRegistry([1, 2, 3]), RegistryError);
    assert.throws(() => validateRegistry("nope"), RegistryError);
  });

  it("rejects entries with missing fields", () => {
    assert.throws(
      () => validateRegistry({ anthropic: { name: "x" } }),
      /must be a non-empty string|must be an http/,
    );
  });

  it("accepts an entry with sitemap_url instead of llms_txt_url", () => {
    assert.doesNotThrow(() =>
      validateRegistry({
        "ai-sdk": {
          name: "Vercel AI SDK",
          description: "TS toolkit for AI apps.",
          sitemap_url: "https://ai-sdk.dev/sitemap.xml",
          approved_domains: ["ai-sdk.dev"],
          source_type: "sitemap",
          tier: "official",
          homepage: "https://ai-sdk.dev",
        },
      }),
    );
  });

  it("accepts entries with both llms_txt_url and sitemap_url", () => {
    assert.doesNotThrow(() =>
      validateRegistry({
        n8n: {
          name: "n8n",
          description: "Workflow automation.",
          llms_txt_url: "https://docs.n8n.io/llms.txt",
          sitemap_url: "https://docs.n8n.io/sitemap.xml",
          approved_domains: ["docs.n8n.io"],
          source_type: "llms-txt",
          tier: "official",
          homepage: "https://docs.n8n.io",
        },
      }),
    );
  });

  it("accepts optional path_include and path_exclude arrays", () => {
    assert.doesNotThrow(() =>
      validateRegistry({
        vercel: {
          name: "Vercel",
          description: "Deployment platform.",
          sitemap_url: "https://vercel.com/sitemap.xml",
          approved_domains: ["vercel.com"],
          source_type: "sitemap",
          tier: "official",
          homepage: "https://vercel.com",
          path_include: ["/docs/", "/guides/"],
          path_exclude: ["/blog/", "/careers/"],
        },
      }),
    );
  });

  it("rejects an entry with neither llms_txt_url nor sitemap_url", () => {
    assert.throws(
      () =>
        validateRegistry({
          ghost: {
            name: "Ghost",
            description: "No source.",
            approved_domains: ["ghost.example"],
            source_type: "llms-txt",
            tier: "official",
            homepage: "https://ghost.example",
          },
        }),
      /at least one of llms_txt_url or sitemap_url/,
    );
  });

  it("rejects sitemap_url that is not https", () => {
    assert.throws(
      () =>
        validateRegistry({
          bad: {
            name: "Bad",
            description: "Insecure.",
            sitemap_url: "http://bad.example/sitemap.xml",
            approved_domains: ["bad.example"],
            source_type: "sitemap",
            tier: "official",
            homepage: "https://bad.example",
          },
        }),
      /https URL/,
    );
  });

  it("rejects non-https llms_txt_url", () => {
    assert.throws(
      () =>
        validateRegistry({
          x: {
            name: "x",
            description: "d",
            llms_txt_url: "http://insecure.example/llms.txt",
            approved_domains: ["x.example"],
            source_type: "llms-txt",
            tier: "official",
            homepage: "https://x.example",
          },
        }),
      /https URL/,
    );
  });

  it("rejects empty approved_domains", () => {
    assert.throws(
      () =>
        validateRegistry({
          x: {
            name: "x",
            description: "d",
            llms_txt_url: "https://x.example/llms.txt",
            approved_domains: [],
            source_type: "llms-txt",
            tier: "official",
            homepage: "https://x.example",
          },
        }),
      /approved_domains/,
    );
  });

  it("rejects bad slug shapes", () => {
    assert.throws(
      () =>
        validateRegistry({
          "Has Spaces": {
            name: "x",
            description: "d",
            llms_txt_url: "https://x.example/llms.txt",
            approved_domains: ["x.example"],
            source_type: "llms-txt",
            tier: "official",
            homepage: "https://x.example",
          },
        }),
      /lowercase letters, digits, and hyphens/,
    );
  });

  it("accepts a path-scoped approved_domains entry", () => {
    const reg = validateRegistry({
      x: {
        name: "x",
        description: "d",
        llms_txt_url: "https://x.example/llms.txt",
        approved_domains: [
          "x.example",
          { host: "github.com", path_prefix: "/x-org/" },
        ],
        source_type: "llms-txt",
        tier: "official",
        homepage: "https://x.example",
      },
    });
    assert.equal(reg.x!.approved_domains.length, 2);
    const scoped = reg.x!.approved_domains[1];
    assert.deepEqual(scoped, { host: "github.com", path_prefix: "/x-org/" });
  });

  it("rejects a path-scoped entry without leading slash on path_prefix", () => {
    assert.throws(
      () =>
        validateRegistry({
          x: {
            name: "x",
            description: "d",
            llms_txt_url: "https://x.example/llms.txt",
            approved_domains: [{ host: "github.com", path_prefix: "x-org/" }],
            source_type: "llms-txt",
            tier: "official",
            homepage: "https://x.example",
          },
        }),
      /path_prefix must be a string starting with "\/"/,
    );
  });

  it("rejects a path-scoped entry with missing host", () => {
    assert.throws(
      () =>
        validateRegistry({
          x: {
            name: "x",
            description: "d",
            llms_txt_url: "https://x.example/llms.txt",
            approved_domains: [{ path_prefix: "/x-org/" }],
            source_type: "llms-txt",
            tier: "official",
            homepage: "https://x.example",
          },
        }),
      /host must be a non-empty string/,
    );
  });

  it("rejects approved_domains entries that are neither strings nor objects", () => {
    assert.throws(
      () =>
        validateRegistry({
          x: {
            name: "x",
            description: "d",
            llms_txt_url: "https://x.example/llms.txt",
            approved_domains: [42],
            source_type: "llms-txt",
            tier: "official",
            homepage: "https://x.example",
          },
        }),
      /must be strings or \{ host, path_prefix \} objects/,
    );
  });
});
