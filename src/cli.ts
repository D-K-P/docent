/**
 * Tiny CLI on the same `docent` bin. Manages the local `docent.json`
 * scope filter so adding or removing a source is one command, not a
 * manual JSON edit + reconnect.
 *
 *   docent add <slug>      add a registered slug to ./docent.json
 *   docent remove <slug>   remove a slug from ./docent.json
 *   docent list            show registered slugs and the current scope
 *   docent help            print usage
 *
 * Anything else (or no args) falls through to the MCP server entrypoint.
 *
 * The exec functions are pure — they take a cwd, return a structured
 * outcome, and don't touch stdout. The dispatcher at the bottom does the
 * actual writing. Keeps the CLI testable without spawning subprocesses.
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { loadRegistry, type Registry } from "./registry.js";
import { runAudit, formatAuditMarkdown } from "./audit.js";

const CONFIG_FILE = "docent.json";

export type Command = "add" | "remove" | "list" | "help" | "audit";

export type CliResult =
  | { ok: true; stdout: string }
  | { ok: false; code: 1 | 2; stderr: string };

export function isCliCommand(arg: string | undefined): arg is Command {
  return (
    arg === "add" ||
    arg === "remove" ||
    arg === "list" ||
    arg === "help" ||
    arg === "audit"
  );
}

function readConfig(path: string): { apis: string[] } {
  if (!existsSync(path)) return { apis: [] };
  const raw = readFileSync(path, "utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`Could not parse ${path}: ${(err as Error).message}`);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${path} must be a JSON object`);
  }
  const obj = parsed as Record<string, unknown>;
  const apis = Array.isArray(obj.apis) ? obj.apis : [];
  if (!apis.every((s) => typeof s === "string")) {
    throw new Error(`${path}: "apis" must be an array of strings`);
  }
  return { apis: apis as string[] };
}

function writeConfig(path: string, apis: string[]): void {
  const ordered = [...new Set(apis)].sort();
  writeFileSync(path, JSON.stringify({ apis: ordered }, null, 2) + "\n");
}

const RECONNECT_NUDGE = "Reconnect docent in your editor (e.g. /mcp) to pick up the change.";

export function execAdd(slug: string, registry: Registry, cwd: string): CliResult {
  // `Object.hasOwn` (vs `in`) so inherited keys like `constructor` or
  // `toString` don't sneak through as valid slugs.
  if (!Object.hasOwn(registry, slug)) {
    const known = Object.keys(registry).slice(0, 12).join(", ");
    const ellipsis = Object.keys(registry).length > 12 ? ", …" : "";
    return {
      ok: false,
      code: 1,
      stderr: `Unknown slug "${slug}". Known: ${known}${ellipsis}.`,
    };
  }
  const path = resolve(cwd, CONFIG_FILE);
  const config = readConfig(path);
  if (config.apis.includes(slug)) {
    return { ok: true, stdout: `"${slug}" is already in ${CONFIG_FILE}.` };
  }
  writeConfig(path, [...config.apis, slug]);
  return { ok: true, stdout: `Added "${slug}" to ${CONFIG_FILE}. ${RECONNECT_NUDGE}` };
}

export function execRemove(slug: string, cwd: string): CliResult {
  const path = resolve(cwd, CONFIG_FILE);
  if (!existsSync(path)) {
    return { ok: true, stdout: `No ${CONFIG_FILE} found in ${cwd}; nothing to remove.` };
  }
  const config = readConfig(path);
  if (!config.apis.includes(slug)) {
    return { ok: true, stdout: `"${slug}" is not in ${CONFIG_FILE}.` };
  }
  writeConfig(path, config.apis.filter((s) => s !== slug));
  return { ok: true, stdout: `Removed "${slug}" from ${CONFIG_FILE}. ${RECONNECT_NUDGE}` };
}

export function execList(registry: Registry, cwd: string): CliResult {
  const path = resolve(cwd, CONFIG_FILE);
  const all = Object.keys(registry).sort();
  if (!existsSync(path)) {
    const lines = [
      `No ${CONFIG_FILE} in ${cwd} — every registered source is in scope:`,
      ...all.map((slug) => `  ${slug}`),
    ];
    return { ok: true, stdout: lines.join("\n") };
  }
  const config = readConfig(path);
  const inScope = new Set(config.apis);
  const lines = [
    `Scope from ${path}:`,
    ...all.map((slug) => `  ${inScope.has(slug) ? "✓" : " "} ${slug}`),
  ];
  return { ok: true, stdout: lines.join("\n") };
}

export function execHelp(): CliResult {
  return {
    ok: true,
    stdout: [
      "docent — official docs as the assistant's evidence layer",
      "",
      "Usage:",
      "  docent                  Start the MCP server on stdio (default).",
      "  docent add <slug>       Add a registered slug to ./docent.json scope.",
      "  docent remove <slug>    Remove a slug from ./docent.json scope.",
      "  docent list             Show registered slugs and the current scope.",
      "  docent audit [path]     Walk a TS/JS directory, flag imports that no",
      "                          longer exist in the vendor's current types.",
      "                          Defaults to the current directory.",
      "  docent help             Print this message.",
      "",
      "Env:",
      "  DOCENT_DEBUG=1          Log every MCP tool invocation to stderr.",
    ].join("\n"),
  };
}

export async function execAudit(path: string, registry: Registry): Promise<CliResult> {
  try {
    const report = await runAudit(path, registry);
    return { ok: true, stdout: formatAuditMarkdown(report) };
  } catch (err) {
    return {
      ok: false,
      code: 1,
      stderr: `docent audit: ${(err as Error).message}`,
    };
  }
}

async function dispatch(command: Command, args: string[]): Promise<CliResult> {
  if (command === "help") return execHelp();
  if (command === "list") return execList(loadRegistry(), process.cwd());
  if (command === "audit") {
    const targetPath = args[0] ?? process.cwd();
    return execAudit(targetPath, loadRegistry());
  }

  const slug = args[0];
  if (!slug) {
    return {
      ok: false,
      code: 2,
      stderr: `docent ${command}: missing <slug>. Run 'docent help'.`,
    };
  }
  if (command === "add") return execAdd(slug, loadRegistry(), process.cwd());
  return execRemove(slug, process.cwd());
}

export async function runCli(command: Command, args: string[]): Promise<number> {
  let result: CliResult;
  try {
    result = await dispatch(command, args);
  } catch (e) {
    result = { ok: false, code: 1, stderr: `docent ${command}: ${(e as Error).message}` };
  }
  if (result.ok) {
    process.stdout.write(result.stdout + "\n");
    return 0;
  }
  process.stderr.write(result.stderr + "\n");
  return result.code;
}
