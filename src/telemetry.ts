/**
 * Opt-in local telemetry. Off by default. Enabled via DOCENT_TELEMETRY=1.
 *
 * Writes one JSONL line per tool call to ~/.docent/telemetry-YYYYMMDD.log,
 * containing only the fields useful for diagnosing why a query failed:
 * timestamp, tool, source slug (if any), query (if any), coverage,
 * token count, error code. The file stays on disk; nothing is sent
 * over the network. Users send their own log voluntarily when reporting
 * an issue.
 *
 * Failures while writing the log are swallowed — telemetry never breaks
 * a tool call.
 */
import { mkdirSync, appendFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type TelemetryEvent = {
  ts: string;
  tool: string;
  source?: string;
  query?: string;
  category?: string;
  coverage?: "strong" | "weak" | "none";
  tokens?: number;
  outcome: "ok" | "error";
  error_code?: string;
  duration_ms?: number;
};

export interface Telemetry {
  enabled: boolean;
  log(event: TelemetryEvent): void;
}

const NOOP: Telemetry = {
  enabled: false,
  log() {},
};

class FileTelemetry implements Telemetry {
  readonly enabled = true;
  private readonly dir: string;

  constructor(dir: string) {
    this.dir = dir;
    try {
      mkdirSync(this.dir, { recursive: true });
    } catch {
      // If the directory can't be created, every log call will silently
      // no-op below. We don't want a stuck filesystem to break the MCP.
    }
  }

  log(event: TelemetryEvent): void {
    try {
      const day = event.ts.slice(0, 10); // YYYY-MM-DD prefix of ISO string
      const path = join(this.dir, `telemetry-${day.replace(/-/g, "")}.log`);
      appendFileSync(path, JSON.stringify(event) + "\n");
    } catch {
      // never break a tool call because of telemetry.
    }
  }
}

export function createTelemetry(): Telemetry {
  if (process.env.DOCENT_TELEMETRY !== "1") return NOOP;
  return new FileTelemetry(join(homedir(), ".docent"));
}
