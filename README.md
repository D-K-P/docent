# docent

MCP server that hands your AI coding assistant **verified, non-hallucinated patterns** — real signatures and docs pulled live from the official sources of whatever you're building with, so it writes against what the vendor actually shipped, not the snapshot frozen into its training data. Every response is tagged with the URL it came from and a fetch timestamp, from a strict allowlist of vendor sources.

46 sources today. No crawler, no embeddings, no cached snapshots.

## Install

Claude Code (`~/.claude/mcp.json`):

```jsonc
{
  "mcpServers": {
    "docent": { "command": "npx", "args": ["-y", "docent"] }
  }
}
```

Cursor (`~/.cursor/mcp.json`) takes the same block.

Restart your editor. docent shows up as seven tools.

## How it works

docent reads three kinds of vendor-published artifacts (substrates): `llms.txt` for curated doc indexes, `sitemap.xml` for everything else, and published `.d.ts` files on unpkg for type-level questions. A source can declare more than one. Trigger.dev today ships `llms-txt + types`.

Every fetch happens live, in-session. Nothing's pre-crawled, nothing's cached between sessions, nothing's summarised by a third party. If the vendor changed their docs five minutes ago, you read the new version.

Every page body the assistant sees is wrapped in `<docent:doc source="URL" fetched_at="...">…</docent:doc>`. The session asks the model to cite back with `<docent:cite source="URL">…</docent:cite>`, so downstream lints (and `docent audit`) can verify the trail.

## Tools

Retrieval mirrors how a developer reads docs: scan the registry, search a source, scan one page's structure, read one section. Three calls per fact is the routine target.

1. `list_docs()`. In-scope sources with substrate kinds (`llms-txt`, `sitemap`, `types`).
2. `get_doc_index(source)`. Title, summary, category counts.
3. `search_pages(source, { query?, category? })`. Ranked page search across `llms-txt` and `sitemap` substrates. Returns a `coverage` signal (`strong | weak | none`) so the assistant can decline instead of guess.
4. `get_page_outline(source, url)`. Heading tree, no body. Each entry carries `tokens_est` and `code_blocks_est`.
5. `get_page_section(source, url, heading_path)`. One section's prose plus structured `code_blocks` and refs to neighbouring sections.
6. `get_page_full(source, url)`. Fallback. Refused above 25k tokens with a heading list to navigate to.
7. `search_code_blocks(source, query)`. Ranked symbol search against the `types` substrate (published `.d.ts`). Returns symbol name, kind, signature, JSDoc one-liner, citation URL to the live `.d.ts` on unpkg at the resolved version.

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

For "does method X exist with these params?", skip straight to `search_code_blocks`.

## CLI

```bash
docent list                  # registered slugs + scope
docent add anthropic         # add to docent.json
docent remove anthropic
docent audit [path]          # drift check: imported symbols vs current types
docent help
```

`docent audit` is the same verified-pattern engine pointed at code you're about to change — building a feature, reworking one — to confirm the symbols you're leaning on still exist. It walks a TS/JS directory, extracts imports from packages with a `types` substrate, loads each vendor's current `.d.ts` from unpkg, and emits a markdown report. It reports facts (`ok` / `missing` / `indeterminate`) with citations, never fixes. A build-loop check, not a repo auditor.

Drop `docent.json` in your project root to scope which sources are exposed:

```json
{ "apis": ["anthropic", "trigger-dev"] }
```

Without it, every registered source is in scope. Add `"extends": "./local-registry.json"` to merge a project-local registry for private SDKs. Reconnect docent in your editor (e.g. `/mcp`) after editing scope.

## Trade-offs

|                          | docent          | Context7      | WebFetch / Google |
| ------------------------ | --------------- | ------------- | ----------------- |
| Source                   | vendor llms.txt | curated index | whole web         |
| Freshness                | live fetch      | cached        | live fetch        |
| Token cost per lookup    | ~500-2k         | ~2-5k         | ~5-30k            |
| Citation provenance      | live URL        | snippet ID    | none              |
| Allowlist                | hard            | none          | none              |
| Refusal signal           | yes             | no            | no                |
| Source breadth (today)   | 46 vendors      | thousands     | the internet      |

docent trades breadth for trust. If a vendor publishes an `llms.txt` (or sitemap, or types on npm), docent routes through it under the citation contract. If they don't, fall back to WebFetch. Not a search engine, fact-checker, code fixer, or version manager — just verified patterns and the citation trail behind them.

## Trust model

Three layers, hard to soft.

- **URL allowlist.** Each source declares `approved_domains`. Fetches outside the list are refused. No wildcards, no subdomain inheritance. `approved_domains` accepts a bare host or a `{ host, path_prefix }` object for cross-host primary sources (e.g. a vendor's GitHub org for LICENSE / CHANGELOG without opening all of GitHub). The `types` substrate adds an implicit allowlist of `registry.npmjs.org + unpkg.com`, narrower than `approved_domains`, baked into the substrate impl.
- **Injection scan.** Forged `<docent:` wrappers and model-format token leaks (`[INST]`, `<|im_start|>`) are refused on every fetched body.
- **Citation contract.** Page bodies arrive in `<docent:doc source="URL">…</docent:doc>`. The session asks the model to cite with `<docent:cite source="URL">…</docent:cite>`. Parseable for downstream lints, model-dependent.

## Registry

46 official sources today, all `tier: "official"`. Live health in [STATUS.md](./STATUS.md), regenerated by `pnpm validate-registry`.

## Failure modes

- **404 on a vendor-advertised URL.** The error includes a `suggested_recovery` block (a pre-filled `search_pages` call). The dead URL is filtered for the rest of the session so the assistant can't loop on it.
- **Vendor hangs or 5xx.** 10s per-fetch timeout. After 3 consecutive failures on a source, it's marked unreachable for the session and subsequent calls short-circuit with `vendor_unreachable`.
- **Page too large.** `get_page_full` refuses above 25k tokens with `page_too_large` and the top-level heading list.
- **Weak match.** `search_pages` and `search_code_blocks` return `coverage: "weak" | "none"` with a `coverage_reason`. The assistant should report "couldn't find evidence" rather than stretch a low-score guess.
- **No types substrate.** `search_code_blocks` on a source without published types is refused with `no_types_substrate`. Use `search_pages` with code-block-relevant queries instead.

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
