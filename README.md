# docent

> A lightweight MCP server that gives AI coding assistants accurate, low-token lookups against the official docs of the libraries, APIs, and platforms they're building with. So they write against today's docs, not the snapshot frozen into their training data.

## Why

AI coding assistants are confidently wrong about the libraries and platforms they're working with. They call methods that got renamed, write configs in last year's shape, and recommend patterns that were deprecated six months ago. The fix is to let them read the docs at request time, but most retrieval tools either ship whole pages (token bloat) or summarise content into prose (a fresh hallucination layer).

docent does neither. It reads the official `llms.txt` for whatever you're querying (an SDK, a platform, an API, a workflow tool) and serves up small, addressable slices of it: source overviews, page search, heading outlines, single-section chunks with structured code blocks. The assistant picks what to read; docent fetches it live, scans it for injection, and wraps it with provenance. No crawler, no embeddings, no cloud.

In real audits the round-trip flow uses roughly 7-10x fewer tokens per verified fact than fetching whole pages, with the same accuracy.

## Install

In **Claude Code** (`~/.claude/mcp.json`):

```jsonc
{
  "mcpServers": {
    "docent": {
      "command": "npx",
      "args": ["-y", "docent"],
    },
  },
}
```

In **Cursor** (`~/.cursor/mcp.json`):

```jsonc
{
  "mcpServers": {
    "docent": {
      "command": "npx",
      "args": ["-y", "docent"],
    },
  },
}
```

Restart your editor. docent is now exposed as seven tools.

## How it works

Retrieval mirrors how a developer reads docs: scan the registry, search a source, scan one page's structure, read one section.

1. `list_docs()`. Which doc sources are in scope.
2. `get_doc_index(source)` / `search_doc_pages(source, query)`. Overview and search for sources that publish a curated `llms.txt`.
3. `search_site_pages(source, query)`. Search for sources that publish only a `sitemap.xml`.
4. `get_page_outline(source, url)`. Page metadata + heading tree, no body text.
5. `get_page_section(source, url, heading_path)`. One section's prose plus a structured `code_blocks` array and references to walk to neighbouring sections.
6. `get_page_full(source, url)`. Fallback for the rare case where you really do want the whole page.

Each call returns a small payload and points to what to read next. The assistant picks every URL it touches, so citations stay honest.

## Constraints

docent stays small on purpose. The things it deliberately doesn't do are the things that would slow it down, complicate the trust story, or push it toward becoming a heavier RAG system.

- **No persistent storage.** No crawler, no dictionary repo, no git-pinned snapshots, no background indexing. Live fetch per session, in-memory cache per session, that's it.
- **No embeddings, no vector search, no BM25, no crawler.** docent only consumes vendor-published artifacts: `llms.txt`, `sitemap.xml` (`openapi.json` is on the roadmap). Anything that requires inferring structure from rendered HTML is rejected. The assistant is the ranker; tools score entries by plain substring match.
- **No server-side fan-out.** When you call a tool, the server fetches the URL you asked for and nothing more. No "let me grab five candidate pages and rank them for you" magic.
- **No claim verification, no coverage primitive, no synthesis.** docent returns evidence with provenance; judging it stays with the calling assistant. Baking verdicts into the server would mean owning prompts, models, and a whole new failure mode.
- **No full-page read as the default verb.** The tool surface is the discipline. `get_page_full` exists as a deliberate fallback for high-stakes verification, and the routine flow stays surgical.

The whole runtime is live HTTP fetches against approved domains, a markdown parser, a section tree builder, and a small regex set. You can read the source in one sitting.

## Project config (optional)

Drop a `docent.json` in your project root to limit which sources docent exposes:

```json
{
  "apis": ["anthropic", "trigger-dev"]
}
```

If absent, every registered source is in scope.

## Tools

### `list_docs`

No network call. Returns each in-scope source's slug, name, description, and homepage.

```json
{
  "docs": [
    {
      "slug": "anthropic",
      "name": "Anthropic Claude API",
      "description": "Claude models, Messages API, tool use, streaming, vision, ...",
      "homepage": "https://docs.anthropic.com"
    }
  ]
}
```

### `get_doc_index(source)`

Fetches the source's `llms.txt` once per session and returns a structural overview: title, summary, total page count, and categories with their counts.

```json
{
  "source": "Anthropic Claude API",
  "source_url": "https://docs.anthropic.com/llms.txt",
  "title": "Anthropic Developer Documentation",
  "summary": "...",
  "total_pages": 1231,
  "categories": [
    { "name": "Messages", "count": 18 },
    { "name": "Tool use", "count": 12 }
  ]
}
```

### `search_doc_pages(source, { query?, category? })`

Find pages within one source. Each page is scored by how many query tokens appear in its title, category, description, or URL path; results are returned ranked best-first. Pass `category` to scope to one top-level section.

At least one of `query` or `category` must be provided. Capped at 100 pages with `truncated: true` when applicable.

### `search_site_pages(source, query)`

Find pages in a sitemap-backed source. Use when the registry entry advertises a `sitemap_url` rather than (or in addition to) an `llms.txt`.

Returns `path` (relative to `base_url`) instead of full URLs to save tokens. Each page is scored by how many query tokens appear in the URL path or a title synthesised from the last URL segment.

```json
{
  "source": "Vercel AI SDK",
  "base_url": "https://ai-sdk.dev",
  "total_pages": 487,
  "filter": { "query": "streaming foundations" },
  "pages": [
    { "path": "/docs/foundations/streaming",       "title": "Streaming" },
    { "path": "/docs/ai-sdk-core/generating-text", "title": "Generating Text" }
  ]
}
```

Capped at 100 results with `truncated: true` when applicable.

### `get_page_outline(source, url)`

Fetches one docs page and returns its structure with no body text.

- `title`, `description`. Cascade through frontmatter, HTML head tags, then first H1 / first paragraph, so the fields are populated even when the vendor ships markdown without frontmatter.
- `metadata`. Full frontmatter (e.g. `since`, `tags`, `version`). Often the answer is here.
- `outline`. Heading tree as `[{ heading_path, level, tokens_est, code_blocks_est }]`. When you need a code example, pick a heading where `code_blocks_est > 0`.

```json
{
  "source": "n8n",
  "url": "https://docs.n8n.io/integrations/builtin/cluster-nodes/root-nodes/n8n-nodes-langchain.agent/",
  "title": "AI Agent",
  "description": "Build agents that decide which tools to call and when.",
  "metadata": { "since": "1.82.0" },
  "outline": [
    { "heading_path": "AI Agent",              "level": 1, "tokens_est": 80,  "code_blocks_est": 0 },
    { "heading_path": "AI Agent > Agent type", "level": 2, "tokens_est": 320, "code_blocks_est": 1 },
    { "heading_path": "AI Agent > Memory",     "level": 2, "tokens_est": 210, "code_blocks_est": 0 }
  ]
}
```

### `get_page_section(source, url, heading_path, { part? })`

Returns one section's prose wrapped in `<docent:doc>`, plus structured `code_blocks` and four-direction navigation. To read more, follow the references.

```json
{
  "heading_path": "AI Agent > Agent type",
  "text": "<docent:doc api=\"n8n\" source=\"…\" tier=\"official\" fetched_at=\"…\">Prior to v1.82.0, the AI Agent had a setting…</docent:doc>",
  "tokens": 320,
  "code_blocks": [
    { "language": "ts", "code": "const agent = new ToolsAgent({ ... })" }
  ],
  "parent":      { "heading_path": "AI Agent",                "preview": "The AI Agent node lets you…" },
  "prev_sibling": null,
  "next_sibling": { "heading_path": "AI Agent > Memory",      "preview": "Agents can use memory…" },
  "children": [
    { "heading_path": "AI Agent > Agent type > Tools Agent",  "preview": "All AI Agent nodes now work as a Tools Agent…" }
  ]
}
```

Long sections split into 1-indexed `part`s of around 800 tokens each (code blocks stay atomic). Pass `part: 2` to advance.

### `get_page_full(source, url)`

Returns the entire page in a single `<docent:doc>` envelope. Fallback only, for high-stakes verification or claims that span many sections. Pages are typically 5-30k tokens; for routine reads, prefer the outline + section pair.

## Trust model

Three layers, in order of strength.

**URL allowlist (hard).** Each registered source declares which hosts are official. Any fetch outside that list is refused. No wildcards, no subdomain inheritance. This is the layer that actually has to hold.

**Injection scan (narrow).** Every fetched page runs through a small regex set. Forged `<docent:` wrappers and model-format token leaks (`[INST]`, `<|im_start|>`, and friends) are refused before they reach your assistant. Loose phrase matches like "ignore previous instructions" were removed because they refused legitimate vendor docs about prompt engineering, which is exactly what assistants need to read.

**Citation contract (soft).** Page bodies arrive wrapped in `<docent:doc source="URL">…</docent:doc>`, and the server's session-level instructions ask the assistant to cite that source with `<docent:cite source="URL">…</docent:cite>`. The tag is parseable, so downstream lints and review hooks can audit which claims came from which docs. This layer depends on the model respecting the contract.

If the runtime scan trips, the page is refused with an MCP error and the URL is logged to stderr.

## Registry

`registry.json` ships with these sources, all official:

| Slug          | Source                          |
| ------------- | ------------------------------- |
| `anthropic`   | Anthropic Claude API            |
| `trigger-dev` | Trigger.dev                     |
| `fal-ai`      | fal.ai                          |
| `exa`         | Exa                             |
| `n8n`         | n8n                             |
| `vercel-ai-sdk` | Vercel AI SDK                 |

## Development

```bash
pnpm install
pnpm test
pnpm typecheck
pnpm build
pnpm validate-registry   # hits the live URLs in registry.json
```

## License

MIT © D-K-P
