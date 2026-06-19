/**
 * Behaviour tests for the bounded, redirect-validating fetcher. Mocks
 * global.fetch so each scenario is deterministic and offline.
 */
import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { fetchText, FetchError } from "../src/fetcher.ts";

type FakeResponse = {
  status: number;
  headers: Record<string, string>;
  body?: string | ReadableStream<Uint8Array>;
};

type FetchPlan = FakeResponse | ((url: string) => FakeResponse);

let savedFetch: typeof globalThis.fetch;
let plans: FetchPlan[] = [];
let calls: string[] = [];

function installFakeFetch(): void {
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    calls.push(url);
    const next = plans.shift();
    if (!next) throw new Error(`Unexpected fetch to ${url} — no plan left`);
    const plan = typeof next === "function" ? next(url) : next;
    const headers = new Headers(plan.headers);
    let body: BodyInit | null = null;
    if (typeof plan.body === "string") body = plan.body;
    else if (plan.body) body = plan.body;
    return new Response(body, { status: plan.status, headers });
  }) as typeof globalThis.fetch;
}

function restoreFetch(): void {
  globalThis.fetch = savedFetch;
  plans = [];
  calls = [];
}

describe("fetchText — redirects", () => {
  beforeEach(installFakeFetch);
  afterEach(restoreFetch);

  it("refuses a 3xx when no checkRedirect is provided", async () => {
    plans = [{ status: 302, headers: { location: "https://elsewhere.example/path" } }];
    await assert.rejects(
      () => fetchText("https://docs.example.com/"),
      (err: unknown) =>
        err instanceof FetchError && /no checkRedirect/i.test(err.message),
    );
  });

  it("follows a 3xx when checkRedirect approves the target host", async () => {
    plans = [
      { status: 302, headers: { location: "https://cdn.example.com/file" } },
      { status: 200, headers: {}, body: "final body" },
    ];
    const body = await fetchText("https://docs.example.com/", {
      checkRedirect: () => ({ ok: true }),
    });
    assert.equal(body, "final body");
    assert.deepEqual(calls, [
      "https://docs.example.com/",
      "https://cdn.example.com/file",
    ]);
  });

  it("refuses a 3xx when checkRedirect rejects the target", async () => {
    plans = [
      { status: 302, headers: { location: "http://169.254.169.254/latest/meta-data/" } },
    ];
    await assert.rejects(
      () =>
        fetchText("https://docs.example.com/", {
          checkRedirect: (next) =>
            next.startsWith("https://docs.example.com")
              ? { ok: true }
              : { ok: false, reason: "off-allowlist" },
        }),
      (err: unknown) =>
        err instanceof FetchError &&
        /Refusing 302 redirect/.test(err.message) &&
        /off-allowlist/.test(err.message),
    );
  });

  it("re-runs checkRedirect on every hop", async () => {
    plans = [
      { status: 301, headers: { location: "https://docs.example.com/a" } },
      { status: 302, headers: { location: "https://evil.example.com/b" } },
    ];
    let hopsChecked = 0;
    await assert.rejects(
      () =>
        fetchText("https://docs.example.com/", {
          checkRedirect: (next) => {
            hopsChecked++;
            return next.includes("evil")
              ? { ok: false, reason: "host disallowed" }
              : { ok: true };
          },
        }),
      (err: unknown) =>
        err instanceof FetchError && /host disallowed/.test(err.message),
    );
    assert.equal(hopsChecked, 2);
  });

  it("caps redirect chain depth", async () => {
    // 6 redirects = exceeds MAX_REDIRECTS (5)
    for (let i = 0; i < 6; i++) {
      plans.push({
        status: 302,
        headers: { location: `https://docs.example.com/${i + 1}` },
      });
    }
    await assert.rejects(
      () =>
        fetchText("https://docs.example.com/", {
          checkRedirect: () => ({ ok: true }),
        }),
      (err: unknown) =>
        err instanceof FetchError && /exceeded .* redirect hops/.test(err.message),
    );
  });

  it("rejects a 3xx with no Location header", async () => {
    plans = [{ status: 302, headers: {} }];
    await assert.rejects(
      () =>
        fetchText("https://docs.example.com/", {
          checkRedirect: () => ({ ok: true }),
        }),
      (err: unknown) =>
        err instanceof FetchError && /no Location header/.test(err.message),
    );
  });
});

describe("fetchText — body size cap", () => {
  beforeEach(installFakeFetch);
  afterEach(restoreFetch);

  it("rejects bodies that exceed maxBytes", async () => {
    const big = "x".repeat(2048);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const enc = new TextEncoder();
        controller.enqueue(enc.encode(big));
        controller.enqueue(enc.encode(big));
        controller.close();
      },
    });
    plans = [{ status: 200, headers: {}, body: stream }];
    await assert.rejects(
      () => fetchText("https://docs.example.com/", { maxBytes: 1024 }),
      (err: unknown) =>
        err instanceof FetchError && /exceeded \d+-byte cap/.test(err.message),
    );
  });

  it("returns bodies under the cap intact", async () => {
    plans = [{ status: 200, headers: {}, body: "small body" }];
    const text = await fetchText("https://docs.example.com/", { maxBytes: 1024 });
    assert.equal(text, "small body");
  });

  it("defaults to a 5MB cap when maxBytes is not supplied", async () => {
    // Build a 6MB stream chunked to avoid OOM-ing the test itself.
    const chunk = new Uint8Array(64 * 1024); // 64KB
    chunk.fill(0x61);
    const chunks = 6 * 16; // 6MB worth of 64KB chunks
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < chunks; i++) controller.enqueue(chunk);
        controller.close();
      },
    });
    plans = [{ status: 200, headers: {}, body: stream }];
    await assert.rejects(
      () => fetchText("https://docs.example.com/"),
      (err: unknown) =>
        err instanceof FetchError && /exceeded \d+-byte cap/.test(err.message),
    );
  });
});
