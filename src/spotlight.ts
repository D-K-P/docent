/**
 * Wraps externally-fetched documentation in a `<docent:doc>` Spotlighting
 * envelope.
 *
 * The wrapper is intentionally minimal: just attributes the model can read
 * (api, source, tier, fetched_at, optional empty) around the page body.
 * The behavioural contract — treat as data, cite with <docent:cite> — is
 * shipped once via the MCP server's session-level instructions, not
 * repeated per page. Pure; no I/O.
 */
import type { RegistryEntry } from "./registry.js";

export type SpotlightInput = {
  api: RegistryEntry;
  source: string;
  content: string;
  fetchedAt?: Date;
  empty?: boolean;
};

const ATTR_SAFE = /[<>"&]/g;

function attr(value: string): string {
  return value.replace(ATTR_SAFE, (c) => {
    switch (c) {
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      case "&":
        return "&amp;";
      default:
        return c;
    }
  });
}

export function spotlight({
  api,
  source,
  content,
  fetchedAt = new Date(),
  empty = false,
}: SpotlightInput): string {
  const attrs =
    `api="${attr(api.name)}" source="${attr(source)}"` +
    ` tier="${attr(api.tier)}" fetched_at="${attr(fetchedAt.toISOString())}"` +
    (empty ? ` empty="true"` : "");
  return `<docent:doc ${attrs}>\n${content}\n</docent:doc>`;
}
