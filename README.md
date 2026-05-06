# docent

> A verifiable evidence layer for AI assistants. An MCP server that fetches official vendor docs over a strict allowlist, returns each result with a live URL, a fetch timestamp, and a corpus tier — so the *retrieval* is reproducible and traceable, even if the model's interpretation of it isn't.

## Why

AI coding assistants are confidently wrong about the libraries and platforms they're working with. They call methods that got renamed, write configs in last year's shape, recommend patterns deprecated months ago. The fix is to let them read the docs at request time, but most retrieval tools either ship whole pages (token bloat) or summarise content into prose (a fresh hallucination layer).

docent does neither. It reads vendor-published artifacts (`llms.txt`, `sitemap.xml`) and serves small, addressable slices: source overviews, page search with a `coverage` signal, heading outlines, single-section chunks. The assistant picks every URL it touches; docent fetches it live, scans it for injection, and returns it with a provenance envelope.

What docent gives you, four axes:

- **Provenance.** Every result carries the URL it came from. The model can choose to cite or not — that part stays model-dependent — but the URL is real, vendor-controlled, and was fetched this session.
- **Control-flow.** The assistant chose every URL it touched. No silent server-side fan-out, no heuristic recovery. What's in the transcript is what got fetched. Opt-in fan-out exists (`with_excerpts: true`) but is bounded, declared, and tagged in the response.
- **Freshness.** Every response carries `fetched_at`. Pages with vendor-declared `last_modified` surface it. Stale citations announce themselves instead of hiding.
- **Corpus integrity.** The registry is `tier: "official"` — vendor-published artifacts only. No crawled mirrors, no community dumps. The `coverage` field (`strong` / `weak` / `none`) tells the model when search probably didn't find the topic, so it can refuse rather than stretch a low-score guess.

## What docent doesn't guarantee

- **It doesn't validate the model's reasoning over fetched content.** A model can fetch the right URL and still misread what's on the page. docent has no defense against that and no retrieval tool does.
- **Citation discipline is model-dependent.** docent wraps responses in `<docent:doc source="URL">` and asks the model to cite with `<docent:cite>`. Whether the model honours that contract is up to the model. Treat the citation tags as a soft layer, not a guarantee.
- **It doesn't audit the vendor.** If `docs.vendor.com` gets compromised at the source, docent serves compromised content (the injection scan catches forged docent wrappers and model-format token leaks; it doesn't catch a vendor publishing wrong information).
- **The trust model assumes you trust the local docent process.** Run an unmodified release; the metadata fields (`tier`, `fetched_at`, `coverage`) are server-asserted, not cryptographically attested.

This is a narrower claim than "claim provenance" or "audit-grade citations" — but it's defensible. docent shrinks the surface area where a hallucination can hide; it does not eliminate it.

## Non-goals

docent deliberately doesn't do these:

- **No crawler, no embeddings, no vector search, no BM25.** Vendor-published artifacts only.
- **No persistent storage.** Live fetch per session, in-memory cache per session.
- **No server-side fan-out.** The assistant picks every URL it touches.
- **No claim verification, coverage scoring, or synthesis.** Evidence with provenance is what docent returns; judgement stays with the assistant.
- **No silent recovery.** When upstream URLs break, docent says so plainly and points the assistant at the recovery path. It does not auto-retry behind your back.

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

Restart your editor. docent is now exposed as six tools.

## How it works

Retrieval mirrors how a developer reads docs: scan the registry, search a source, scan one page's structure, read one section.

1. `list_docs()`. Which doc sources are in scope. Each entry carries `tier` and `source_type` so the assistant can weight trust.
2. `get_doc_index(source)`. Title, summary, total page count, and category counts for `llms.txt` sources.
3. `search_pages(source, { query?, category? })`. Ranked page search across both `llms.txt` and `sitemap.xml` sources. Returns a `coverage` signal — `strong` / `weak` / `none` — so the assistant can refuse to confabulate when the docs probably don't cover the topic.
4. `get_page_outline(source, url)`. Page metadata + heading tree. No body. Each entry has `tokens_est` and `code_blocks_est`.
5. `get_page_section(source, url, heading_path)`. One section's prose plus a structured `code_blocks` array and references to walk to neighbouring sections.
6. `get_page_full(source, url)`. Fallback only. Refused with `page_too_large` above 25k tokens — the error names the top-level headings so the assistant lands on the right `get_page_section` call instead of dumping a wall of text.

Each call returns a small payload and points to what to read next. The assistant picks every URL it touches.

### Example round-trip

User asks: *"What's the right way to handle retries in Trigger.dev?"*

```text
1. search_pages("trigger-dev", { query: "retries" })
   → ranked pages, top hit: /docs/errors-retrying
     coverage: "strong"

2. get_page_outline("trigger-dev", ".../errors-retrying")
   → headings: "Retrying" > "Default retrying", "Configuring retrying", "Manual retrying"
     (code_blocks_est: 0, 3, 1)

3. get_page_section("trigger-dev", ".../errors-retrying", "Retrying > Configuring retrying")
   → one section's prose + 3 code blocks, wrapped in <docent:doc source="...">
```

Three calls, one cited answer with provenance.

## Failure modes

When upstream lies, docent says so plainly and points at recovery — it doesn't paper over and doesn't auto-retry silently.

- **404 on a vendor-advertised URL.** The error returns a structured `suggested_recovery` block — a pre-filled `search_pages` call with topic terms derived from the failed URL. The dead URL is filtered from search results for the rest of the session so the assistant can't loop on it.
- **Vendor docs server hangs or 5xx-loops.** Per-fetch 10-second timeout. After 3 consecutive failures on a single source, that source is marked unreachable for the rest of the session and subsequent calls short-circuit with `vendor_unreachable` instead of waiting on another timeout.
- **Page too large for the fallback.** `get_page_full` refuses above 25k tokens with `page_too_large`. The error includes the top-level heading list so the assistant lands on the right `get_page_section` call.
- **Weak match.** Search responses always carry `coverage` (`strong` | `weak` | `none`). The assistant should report "couldn't find evidence" when `coverage` is `weak` or `none` rather than stretching a low-score guess.

The whole runtime is live HTTP fetches against approved domains, a markdown parser, a section tree builder, and a small regex set. You can read the source in one sitting.

## Project config (optional)

Drop a `docent.json` in your project root to limit which sources docent exposes:

```json
{
  "apis": ["anthropic", "trigger-dev"]
}
```

If absent, every registered source is in scope.

### CLI

The same `docent` bin doubles as a CLI for editing this file:

```bash
docent list             # registered slugs + current scope
docent add anthropic    # add to ./docent.json
docent remove anthropic # remove from ./docent.json
docent help             # full usage
```

After `add` / `remove`, reconnect docent in your editor (e.g. `/mcp`) for the change to take effect.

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

### `search_pages(source, { query?, category? })`

Find pages within one source. Dispatches on the source's `source_type` (`llms-txt` or `sitemap`); the response shape is uniform either way.

- Each page is scored by how many query tokens appear in its title, category, description, or URL path. Queries split on whitespace, code-shaped separators (`. _ - /`), and camelCase boundaries — so `wait.createToken` matches `/docs/wait` and `/api/create-token`.
- Cap auto-narrows to 5 results when the top score clearly dominates the runner-up (≥ 2× #2). Tightly clustered scores stay at the full cap of 15.
- Every response carries a `coverage` field — `strong` / `weak` / `none` — plus a `coverage_reason`. Use it: when coverage is `weak` or `none`, surface that to the user instead of confabulating beyond the page content.
- URLs proven dead earlier in this session are filtered out so you can't loop on a stale URL the suggested-recovery flow pointed back at.

At least one of `query` or `category` must be provided.

```json
{
  "source": "Vercel AI SDK",
  "source_type": "sitemap",
  "tier": "official",
  "fetched_at": "2026-05-01T19:30:00Z",
  "base_url": "https://ai-sdk.dev",
  "total_pages": 487,
  "filter": { "query": "streaming foundations" },
  "pages": [
    {
      "url": "https://ai-sdk.dev/docs/foundations/streaming",
      "path": "/docs/foundations/streaming",
      "title": "Streaming"
    }
  ],
  "coverage": "strong",
  "coverage_reason": "Top result matches 2/2 query tokens with 4 candidates above the score floor.",
  "next_step": "Call get_page_outline on a result before fetching content; reach for get_page_full only when you genuinely need the whole page."
}
```

Three layers, in order of strength:

Find pages within one source. Each page is scored by how many query tokens appear in its title, category, description, or URL path; results are returned ranked best-first. Pass `category` to scope to one top-level section.

At least one of `query` or `category` must be provided. Capped at 100 pages with `truncated: true` when applicable.

### `search_site_pages(source, query)`

Find pages in a sitemap-backed source. Use when the registry entry advertises a `sitemap_url` rather than (or in addition to) an `llms.txt`.

Returns `path` (relative to `base_url`) instead of full URLs to save tokens. Each page is scored by how many query tokens appear in the URL path or a title synthesised from the last URL segment.

## Trust model

**The URL is the hard boundary. The model is the soft defense. The notice tells the truth.**

Three layers, in order of strength:

**The URL is the hard boundary. The model is the soft defense. The notice tells the truth.**

Three layers, in order of strength:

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

`registry.json` ships with 27 sources, all `tier: "official"`. Live status: see [STATUS.md](./STATUS.md), regenerated by `pnpm validate-registry`.

| Slug            | Source                | What it covers                                                                  |
| --------------- | --------------------- | ------------------------------------------------------------------------------- |
| `anthropic`     | Anthropic Claude API  | Claude models, Messages API, tool use, streaming, prompt caching, agent SDK     |
| `openai`        | OpenAI Platform       | GPT, Responses API, tool use, structured outputs, embeddings, audio, Agents SDK |
| `replicate`     | Replicate             | Run open-source AI models via API on managed GPUs                               |
| `fal-ai`        | fal.ai                | Generative AI inference: image, video, audio, 3D models on serverless GPU       |
| `elevenlabs`    | ElevenLabs            | Voice AI: TTS, voice cloning, STT, sound effects, conversational agents         |
| `pinecone`      | Pinecone              | Vector database for production AI search and retrieval                          |
| `langchain`     | LangChain             | LLM apps: chains, agents, RAG, LangSmith evals, LangGraph durable graphs        |
| `mastra`        | Mastra                | TS framework for AI agents: workflows, memory, evals, RAG                       |
| `vercel-ai-sdk` | Vercel AI SDK         | TypeScript toolkit for AI apps in React, Next.js, Vue, Svelte, Node             |
| `vercel`        | Vercel                | Deployment platform: Functions, Edge, Cron, Cache, Blob, env vars               |
| `cloudflare`    | Cloudflare Developers | Workers, Durable Objects, R2, D1, KV, Workers AI, Workflows                     |
| `supabase`      | Supabase              | Postgres backend: auth, storage, realtime, edge functions, vectors              |
| `convex`        | Convex                | Reactive TS backend: database, functions, scheduling, file storage              |
| `neon`          | Neon Postgres         | Serverless Postgres with branching, autoscaling, edge drivers                   |
| `stripe`        | Stripe                | Payments, billing, terminal, connect, identity, climate, tax APIs               |
| `twilio`        | Twilio                | Communications APIs: messaging, voice, video, email (SendGrid), Verify          |
| `resend`        | Resend                | Email API: transactional sending, broadcasts, audiences, React Email            |
| `clerk`         | Clerk                 | Auth and user management: sign-in, organizations, sessions, SSO                 |
| `better-auth`   | Better Auth           | TypeScript auth framework: sessions, OAuth, plugins, DB-agnostic core           |
| `drizzle`       | Drizzle ORM           | Type-safe TS ORM with SQL-like syntax for Postgres / MySQL / SQLite             |
| `hono`          | Hono                  | Small, fast edge web framework: routing, middleware, validation, RPC            |
| `bun`           | Bun                   | Fast JS runtime, bundler, test runner, package manager. Native TS / JSX         |
| `effect`        | Effect                | TS library for robust apps: structured concurrency, error handling, effects     |
| `trigger-dev`   | Trigger.dev           | Background jobs framework: retries, queues, schedules, realtime, agent patterns |
| `temporal`      | Temporal              | Durable execution: workflows, activities, signals, schedules, Temporal Cloud    |
| `n8n`           | n8n                   | Workflow automation with 400+ integrations, custom nodes, REST API              |
| `exa`           | Exa                   | Neural web search API with content retrieval and structured outputs             |

### Adding a source

PRs adding a new source are welcome. See [CONTRIBUTING.md](./CONTRIBUTING.md) for the full minimum-viable-source policy. Short version: vendor-published artifact only, ≥ 50 entries, ≤ 3 approved domains, `pnpm validate-registry` passes.

`approved_domains` accepts either a bare host (any path under that host is allowed) or a `{ host, path_prefix }` object (host scoped to a path-segment prefix). Use the scoped form when a primary source lives on a different host — e.g. a GitHub org for LICENSE / CHANGELOG without opening all of GitHub:

```json
"approved_domains": [
  "docs.vendor.com",
  { "host": "github.com", "path_prefix": "/vendor-org/" }
]
```

## Environment

| Var | What it does |
| --- | --- |
| `DOCENT_DEBUG=1` | Logs every MCP tool call (input + outcome) to stderr. Useful when wiring docent into a new editor or debugging an agent loop. |
| `DOCENT_TELEMETRY=1` | Opt-in local logging. Writes one JSONL line per tool call to `~/.docent/telemetry-YYYYMMDD.log`. **File-only — never phones home.** Send the log voluntarily when reporting an issue. Off by default. |

## Development

```bash
pnpm install
pnpm test                # 150+ tests
pnpm typecheck
pnpm build
pnpm validate-registry   # hits the live URLs in registry.json, regenerates STATUS.md
```

## Security

See [SECURITY.md](./SECURITY.md) for the threat model, acknowledged limits, and disclosure path.

## License

MIT © D-K-P
