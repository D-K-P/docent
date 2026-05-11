/**
 * Error type for the public tool surface.
 *
 * Carries a stable `code` alongside the human-readable message so
 * downstream tooling (lint hooks, slash commands, CI) can dispatch
 * programmatically without regex-matching prose.
 */

export type ToolErrorCode =
  | "out_of_scope"
  | "unknown_slug"
  | "no_llms_txt_url"
  | "no_sitemap_url"
  | "no_types_substrate"
  | "url_refused"
  | "fetch_failed"
  | "injection_detected"
  | "unknown_category"
  | "unknown_heading_path"
  | "part_out_of_range"
  | "missing_query_or_category"
  | "missing_query"
  | "page_too_large"
  | "vendor_unreachable";

/**
 * Optional structured payload attached to a ToolError. When present, the
 * MCP response surfaces it as JSON alongside the human message so the
 * calling assistant can pattern-match on a pre-filled tool invocation
 * instead of re-deriving it from prose.
 */
export type SuggestedRecovery = {
  tool: string;
  args: Record<string, unknown>;
  why: string;
};

export type ToolErrorData = {
  suggested_recovery?: SuggestedRecovery;
};

export class ToolError extends Error {
  readonly code: ToolErrorCode;
  readonly data?: ToolErrorData;

  constructor(code: ToolErrorCode, message: string, data?: ToolErrorData) {
    super(message);
    this.name = "ToolError";
    this.code = code;
    if (data) this.data = data;
  }
}
