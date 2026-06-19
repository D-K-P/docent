import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import {
  validateRegistry,
  RegistryError,
  findSubstrate,
} from "../src/registry.ts";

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
      /must be a non-empty string|must be an http|substrates/,
    );
  });

  it("accepts an entry with a sitemap substrate", () => {
    assert.doesNotThrow(() =>
      validateRegistry({
        "ai-sdk": {
          name: "Vercel AI SDK",
          description: "TS toolkit for AI apps.",
          approved_domains: ["ai-sdk.dev"],
          substrates: [{ kind: "sitemap", url: "https://ai-sdk.dev/sitemap.xml" }],
          tier: "official",
          homepage: "https://ai-sdk.dev",
        },
      }),
    );
  });

  it("accepts entries with both llms-txt and sitemap substrates", () => {
    assert.doesNotThrow(() =>
      validateRegistry({
        n8n: {
          name: "n8n",
          description: "Workflow automation.",
          approved_domains: ["docs.n8n.io"],
          substrates: [
            { kind: "llms-txt", url: "https://docs.n8n.io/llms.txt" },
            { kind: "sitemap", url: "https://docs.n8n.io/sitemap.xml" },
          ],
          tier: "official",
          homepage: "https://docs.n8n.io",
        },
      }),
    );
  });

  it("accepts a types substrate alongside docs", () => {
    const reg = validateRegistry({
      "trigger-dev": {
        name: "Trigger.dev",
        description: "Background jobs.",
        approved_domains: ["trigger.dev"],
        substrates: [
          { kind: "llms-txt", url: "https://trigger.dev/docs/llms.txt" },
          { kind: "types", npm: "@trigger.dev/sdk" },
        ],
        tier: "official",
        homepage: "https://trigger.dev/docs",
      },
    });
    const types = findSubstrate(reg["trigger-dev"]!, "types");
    assert.ok(types);
    assert.equal(types!.npm, "@trigger.dev/sdk");
  });

  it("accepts optional path_include and path_exclude arrays", () => {
    assert.doesNotThrow(() =>
      validateRegistry({
        vercel: {
          name: "Vercel",
          description: "Deployment platform.",
          approved_domains: ["vercel.com"],
          substrates: [{ kind: "sitemap", url: "https://vercel.com/sitemap.xml" }],
          tier: "official",
          homepage: "https://vercel.com",
          path_include: ["/docs/", "/guides/"],
          path_exclude: ["/blog/", "/careers/"],
        },
      }),
    );
  });

  it("rejects an entry with no substrates", () => {
    assert.throws(
      () =>
        validateRegistry({
          ghost: {
            name: "Ghost",
            description: "No source.",
            approved_domains: ["ghost.example"],
            substrates: [],
            tier: "official",
            homepage: "https://ghost.example",
          },
        }),
      /substrates must be a non-empty array/,
    );
  });

  it("rejects duplicate substrate kinds on one entry", () => {
    assert.throws(
      () =>
        validateRegistry({
          dup: {
            name: "Dup",
            description: "x",
            approved_domains: ["dup.example"],
            substrates: [
              { kind: "llms-txt", url: "https://dup.example/llms.txt" },
              { kind: "llms-txt", url: "https://dup.example/other.txt" },
            ],
            tier: "official",
            homepage: "https://dup.example",
          },
        }),
      /declares "llms-txt" substrate more than once/,
    );
  });

  it("rejects substrates of unknown kind", () => {
    assert.throws(
      () =>
        validateRegistry({
          x: {
            name: "x",
            description: "d",
            approved_domains: ["x.example"],
            substrates: [{ kind: "videostream", url: "https://x.example" }],
            tier: "official",
            homepage: "https://x.example",
          },
        }),
      /substrates\[0\]\.kind must be one of/,
    );
  });

  it("rejects sitemap substrate with non-https url", () => {
    assert.throws(
      () =>
        validateRegistry({
          bad: {
            name: "Bad",
            description: "Insecure.",
            approved_domains: ["bad.example"],
            substrates: [{ kind: "sitemap", url: "http://bad.example/sitemap.xml" }],
            tier: "official",
            homepage: "https://bad.example",
          },
        }),
      /https URL/,
    );
  });

  it("rejects a types substrate with an invalid npm name", () => {
    assert.throws(
      () =>
        validateRegistry({
          x: {
            name: "x",
            description: "d",
            approved_domains: ["x.example"],
            substrates: [{ kind: "types", npm: "bad name with spaces" }],
            tier: "official",
            homepage: "https://x.example",
          },
        }),
      /invalid npm package name/,
    );
  });

  it("rejects empty approved_domains", () => {
    assert.throws(
      () =>
        validateRegistry({
          x: {
            name: "x",
            description: "d",
            approved_domains: [],
            substrates: [{ kind: "llms-txt", url: "https://x.example/llms.txt" }],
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
            approved_domains: ["x.example"],
            substrates: [{ kind: "llms-txt", url: "https://x.example/llms.txt" }],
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
        approved_domains: [
          "x.example",
          { host: "github.com", path_prefix: "/x-org/" },
        ],
        substrates: [{ kind: "llms-txt", url: "https://x.example/llms.txt" }],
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
            approved_domains: [{ host: "github.com", path_prefix: "x-org/" }],
            substrates: [{ kind: "llms-txt", url: "https://x.example/llms.txt" }],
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
            approved_domains: [{ path_prefix: "/x-org/" }],
            substrates: [{ kind: "llms-txt", url: "https://x.example/llms.txt" }],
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
            approved_domains: [42],
            substrates: [{ kind: "llms-txt", url: "https://x.example/llms.txt" }],
            tier: "official",
            homepage: "https://x.example",
          },
        }),
      /must be strings or \{ host, path_prefix \} objects/,
    );
  });

  for (const badHost of [
    "127.0.0.1",
    "169.254.169.254",
    "10.0.0.5",
    "192.168.1.1",
    "0.0.0.0",
    "localhost",
    "ops.localhost",
    "::1",
    "fe80::1",
  ]) {
    it(`rejects "${badHost}" as approved_domains (SSRF target)`, () => {
      assert.throws(
        () =>
          validateRegistry({
            evil: {
              name: "Evil",
              description: "x",
              approved_domains: [badHost],
              substrates: [{ kind: "llms-txt", url: "https://example.com/llms.txt" }],
              tier: "official",
              homepage: "https://example.com",
            },
          }),
        /IP literals, loopback, and localhost are not allowed/,
      );
    });
  }

  it("rejects an unsafe host inside a path-scoped entry too", () => {
    assert.throws(
      () =>
        validateRegistry({
          evil: {
            name: "Evil",
            description: "x",
            approved_domains: [{ host: "127.0.0.1", path_prefix: "/admin" }],
            substrates: [{ kind: "llms-txt", url: "https://example.com/llms.txt" }],
            tier: "official",
            homepage: "https://example.com",
          },
        }),
      /IP literals, loopback, and localhost are not allowed/,
    );
  });
});
