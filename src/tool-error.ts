/**
 * Error type used by the public tool surface. Tool handlers in src/index.ts
 * convert ToolErrors into MCP `isError` responses with the message preserved
 * so the calling assistant sees actionable feedback (unknown slug, refused
 * URL, malformed input, etc.) instead of an opaque stack trace.
 */
export class ToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ToolError";
  }
}
