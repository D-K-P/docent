# docent

Live, official evidence for AI coding assistants. An MCP server that fetches `llms.txt`, `sitemap.xml`, and published `.d.ts` files from a strict allowlist of vendor sources, returns small addressable slices, and tags every response with the live URL plus a fetch timestamp. Ships with `docent audit` to flag stale vendor symbols in your code.

> Status: WIP. Breaking changes expected before 1.0.

## Install

Claude Code (`~/.claude/mcp.json`):

```jsonc
{
  "mcpServers": {
    "docent": { "command": "npx", "args": ["-y", "docent"] }
  }
}
```

Cursor (`~/.cursor/mcp.json`) takes the same block. Restart your editor; docent shows up as seven tools.

## Tools

Retrieval mirrors how a developer reads docs: scan the registry, search a source, scan one page's structure, read one section. For type-level questions, jump to `search_code_blocks`.

1. `list_docs()`. In-scope sources with substrate kinds (`llms-txt`, `sitemap`, `types`).
2. `get_doc_index(source)`. Title, summary, category counts.
3. `search_pages(source, { query?, category? })`. Ranked page search across `llms-txt` and `sitemap` substrates. Each hit carries a `via` tag naming its substrate. Returns a `coverage` signal (`strong | weak | none`) so the assistant can decline instead of guess.
4. `get_page_outline(source, url)`. Heading tree, no body. Each entry carries `tokens_est` and `code_blocks_est`.
5. `get_page_section(source, url, heading_path)`. One section's prose plus structured `code_blocks` and refs to neighbouring sections.
6. `get_page_full(source, url)`. Fallback. Refused above 25k tokens with a heading list to navigate to.
7. `search_code_blocks(source, query)`. Ranked symbol search against the `types` substrate (published `.d.ts`). Returns symbol name, kind, signature, JSDoc one-liner, citation URL to the live `.d.ts` on unpkg at the resolved version.

Three calls per fact is the routine target. The assistant picks every URL it touches.

### Round-trip example

User asks: _"How do retries work in Trigger.dev?"_

```text
1. search_pages("trigger-dev", { query: "retries" })
   → top hit: /docs/errors-retrying, coverage: "strong"

2. get_page_outline("trigger-dev", ".../errors-retrying")
   → headings: "Default retrying", "Configuring retrying", "Manual retrying"

3. get_page_section("trigger-dev", ".../errors-retrying", "Retrying > Configuring retrying")
   → prose + 3 code blocks, wrapped in <docent:doc source="...">
```

### Code-shape example

User asks: _"Does Trigger.dev still have a `task()` function with these params?"_

```text
search_code_blocks("trigger-dev", "task")
   → function task(id, options) with JSDoc, citation to live .d.ts on unpkg
```

## Substrates

Each registry entry declares one or more substrates: vendor-published machine-readable artifacts under the same allowlist + citation contract.

| Substrate  | Source                                | Used by                       |
| ---------- | ------------------------------------- | ----------------------------- |
| `llms-txt` | Vendor's `https://docs.x/llms.txt`    | `search_pages`, page tools    |
| `sitemap`  | Vendor's `https://x/sitemap.xml`      | `search_pages`, page tools    |
| `types`    | Vendor's npm package `.d.ts` files    | `search_code_blocks`, `docent audit` |

A source can declare multiple. Trigger.dev today ships `llms-txt + types`.

## Project config

Drop `docent.json` in your project root to scope which sources docent exposes:

```json
{ "apis": ["anthropic", "trigger-dev"] }
```

Without it, every registered source is in scope. Add `"extends": "./local-registry.json"` to merge a project-local registry for private SDKs.

## CLI

```bash
docent list                  # registered slugs + scope
docent add anthropic         # add to docent.json
docent remove anthropic
docent audit [path]          # drift check: imported symbols vs current types
docent help
```

`docent audit` walks a TS/JS directory, extracts imports from packages with a `types` substrate, loads the vendor's current `.d.ts`, and emits a markdown report flagging anything that no longer exists. Use it before shipping examples or AI-generated code that references third-party SDKs.

Reconnect docent in your editor (e.g. `/mcp`) after editing scope.

## Trust model

Three layers, hard to soft.

- **URL allowlist.** Each source declares `approved_domains`. Fetches outside the list are refused. No wildcards, no subdomain inheritance. `approved_domains` accepts a bare host or a `{ host, path_prefix }` object for cross-host primary sources (e.g. a vendor's GitHub org for LICENSE / CHANGELOG without opening all of GitHub). The `types` substrate adds an implicit allowlist of `registry.npmjs.org + unpkg.com` — narrower than `approved_domains`, baked into the substrate impl.
- **Injection scan.** Forged `<docent:` wrappers and model-format token leaks (`[INST]`, `<|im_start|>`) are refused on every fetched body.
- **Citation contract.** Page bodies arrive in `<docent:doc source="URL">…</docent:doc>`. The session asks the model to cite with `<docent:cite source="URL">…</docent:cite>`. Parseable for downstream lints; model-dependent.

## Failure modes

- **404 on a vendor-advertised URL.** The error includes a `suggested_recovery` block (a pre-filled `search_pages` call). The dead URL is filtered for the rest of the session so the assistant can't loop on it.
- **Vendor hangs or 5xx.** 10s per-fetch timeout. After 3 consecutive failures on a source, it's marked unreachable for the session and subsequent calls short-circuit with `vendor_unreachable`.
- **Page too large.** `get_page_full` refuses above 25k tokens with `page_too_large` and the top-level heading list.
- **Weak match.** `search_pages` and `search_code_blocks` return `coverage: "weak" | "none"` with a `coverage_reason`. The assistant should report "couldn't find evidence" rather than stretch a low-score guess.
- **No types substrate.** `search_code_blocks` on a source without published types is refused with `no_types_substrate` — use `search_pages` with code-block-relevant queries instead.

## Registry

40 official sources today, all `tier: "official"`. Live health in [STATUS.md](./STATUS.md), regenerated by `pnpm validate-registry`.

## Environment

| Var                  | What it does                                                                                                             |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `DOCENT_DEBUG=1`     | Logs every MCP tool call to stderr.                                                                                      |
| `DOCENT_TELEMETRY=1` | Writes one JSONL line per tool call to `~/.docent/telemetry-YYYYMMDD.log`. File-only, never phones home. Off by default. |

## Development

```bash
pnpm install
pnpm test
pnpm typecheck
pnpm build
pnpm validate-registry
```

## License

MIT © D-K-P
