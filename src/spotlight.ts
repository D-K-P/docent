/**
 * Wraps externally-fetched documentation in a `<docent:doc>` Spotlighting
 * envelope.
 *
 * Wrapper attributes are minimal and stable: `name` (human-readable
 * source name), `source` (canonical URL), `tier` (registry trust tier),
 * `fetched_at` (ISO timestamp), and optional `empty="true"`. The
 * behavioural contract — treat as data, cite with <docent:cite> — ships
 * once via the MCP server's session-level instructions, not repeated per
 * page. Pure; no I/O.
 */
import type { RegistryEntry } from "./registry.js";

export type SpotlightInput = {
  source_entry: RegistryEntry;
  source_url: string;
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
  source_entry,
  source_url,
  content,
  fetchedAt = new Date(),
  empty = false,
}: SpotlightInput): string {
  const attrs =
    `name="${attr(source_entry.name)}" source="${attr(source_url)}"` +
    ` tier="${attr(source_entry.tier)}" fetched_at="${attr(fetchedAt.toISOString())}"` +
    (empty ? ` empty="true"` : "");
  return `<docent:doc ${attrs}>\n${content}\n</docent:doc>`;
}
