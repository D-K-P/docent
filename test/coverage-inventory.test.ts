import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { extractImportedPackages } from "../scripts/coverage-inventory.ts";

describe("extractImportedPackages", () => {
  it("returns unique package roots from a TS file's imports", () => {
    const code = `
      import { task } from "@trigger.dev/sdk/v3";
      import { createClient } from "@supabase/supabase-js";
      import type { Database } from "./db";
      import { z } from "zod";
      import { something } from "@trigger.dev/sdk";
    `;
    const out = extractImportedPackages(code);
    assert.deepEqual(
      out.sort(),
      ["@supabase/supabase-js", "@trigger.dev/sdk", "zod"].sort(),
    );
  });

  it("ignores relative and absolute imports", () => {
    const code = `
      import x from "./local";
      import y from "../parent";
      import z from "/abs/path";
    `;
    assert.deepEqual(extractImportedPackages(code), []);
  });
});
