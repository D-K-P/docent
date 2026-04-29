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
  | "url_refused"
  | "fetch_failed"
  | "injection_detected"
  | "unknown_category"
  | "unknown_heading_path"
  | "part_out_of_range"
  | "missing_query_or_category"
  | "missing_query";

export class ToolError extends Error {
  readonly code: ToolErrorCode;

  constructor(code: ToolErrorCode, message: string) {
    super(message);
    this.name = "ToolError";
    this.code = code;
  }
}
