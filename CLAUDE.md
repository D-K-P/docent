# CLAUDE.md

## What this project is

docent exists so an AI coding assistant builds with **verified, non-hallucinated patterns** — real code shapes, signatures, and prose pulled live from the official docs and types of whatever the developer is building with, every one tagged with the URL it came from. The point is building *forward*: the assistant writes against what the vendor actually shipped, not the half-remembered snapshot frozen into its training data.

Scope is anything with an official machine-readable artifact: SDKs, REST APIs, workflow platforms (n8n), automation services (Trigger.dev), inference catalogs (fal.ai), search APIs (Exa). "API docs" is too narrow; the head-level framing should always be "libraries, APIs, and platforms" or just "official docs."

The two things this project optimises for, in order:

1. **Verified patterns.** Live fetches from the vendor's own `llms.txt`, `sitemap.xml`, published `.d.ts` types, and approved domains. No crawler, no embeddings layer, no proxy that could go stale or hallucinate a pattern. If the official source doesn't show it, docent says "not found" rather than inventing a plausible shape.
2. **Token efficiency.** Surgical retrieval. The assistant pulls section indexes, heading outlines, single-section chunks, and individual type signatures instead of whole pages or whole `.d.ts` files. Real audits show a 7-10x token cut versus full-page reads.

Everything else (trust model, tool surface, registry shape) follows from those two.

## The identity law

**Verified patterns, never invented ones.** docent only ever hands over patterns grounded in a vendor's live, published artifact, each tagged with its source URL. It never invents a signature, never summarises into something unsourced, never judges the developer's code. When the official docs or types don't cover something, docent returns a "not found" signal (`coverage: none`, `missing`) — it does not fill the gap with a plausible guess.

Every tool and every surface inherits this. The moment any surface starts emitting unsourced patterns or prescribing fixes, it has stopped being docent and become a different, worse product (a linter, a fact-checker, a coding agent). This is the line that separates docent from everything adjacent. Hold it.

## Architectural commitments

These are deliberate design choices, reinforced across multiple iterations. Don't reopen them without the user's explicit go.

- **No persistent storage.** No crawler, no dictionary repo, no git-pinned snapshots, no background indexing job. Live fetch each session, in-memory cache per-session, that's it.
- **Vendor-published artifacts only.** Source ingestion accepts `llms.txt`, `sitemap.xml`, and published `.d.ts` types (resolved from `registry.npmjs.org` + `unpkg.com`). `openapi.json` is a candidate, not yet built. Anything that requires inferring structure from rendered HTML or following links recursively is rejected. Adding a new substrate is fine when a vendor publishes a deliberate machine-readable artifact; everything else is the crawler path we declined.
- **No embeddings, no vector search, no BM25.** The assistant is the ranker. Index search is plain substring scoring across title + section + description + URL path (and, for types, symbol name + signature + JSDoc). Old-school logical patterns over fancy retrieval.
- **No server-side fan-out by default.** When the assistant calls a tool, it picks the URLs. The server fetches what was asked for, nothing more. The two bounded exceptions: `search_pages({ with_excerpts: true })` (Explicit Batch Fetch, capped at 5 outlines) and the `types` substrate's per-source resolution (npm metadata + entry `.d.ts` + capped re-export leaves, cached per run). Both are bounded and named; neither crawls.
- **No bundled `verify_claim` / `check_coverage` / synthesis tools.** Pattern judgement is the calling assistant's job. Baking it into the MCP surface pulls docent toward becoming a hidden sub-agent and we lose the trust story.
- **Tool surface is the discipline.** No "give me everything and I'll find it" verb (apart from `get_page_full`, which is explicitly framed as a fallback). The shape of the tools is what keeps the model honest.

## `docent audit` — a build-loop check, not a second product

docent is about building with real docs. Full stop. The same verified-pattern engine that answers "does this symbol exist?" can also be pointed at code you're *about to change* — starting a feature, reworking one — to confirm the symbols you're leaning on still exist in the vendor's current types. That's `docent audit`, a CLI subcommand. It exists; it's useful; it stays in its lane:

- It reports **facts** (`ok` / `missing` / `indeterminate`) with citations to the live `.d.ts`. `near_matches` surfaces real symbols so a developer can spot a likely rename — evidence, not a fix.
- It is **never headlined** as a co-equal "face," never framed as "audit your whole repo," never grown toward suggesting changes.
- The instant it prescribes a fix, it has crossed into the rejected `verify_claim` territory. Don't let it.

Audit was a side quest that produced something genuinely useful for building new things and improving features. Keep it that size.

## Retrieval flow (canonical)

```
list_docs
  → get_doc_index(source)                       overview + categories          (llms.txt sources)
  → search_pages(source, query?, category?)     ranked candidate URLs          (llms.txt + sitemap)
  → get_page_outline(source, url)               title + headings + code-block counts
  → get_page_section(source, url, heading_path) one section + structured code_blocks
  → get_page_full(source, url)                  fallback only
  → search_code_blocks(source, query)           exported symbols + signatures  (types sources)
```

Round-trip target: 3 calls per fact for routine prose lookups. For "does method X exist with these params?", `search_code_blocks` is often a single call. The assistant picks every URL and symbol it touches.

## Trust model

Three layers, hard to soft.

1. **URL allowlist (hard).** Each registered source declares its `approved_domains` (a bare host, or `{ host, path_prefix }` for cross-host primary sources). Fetches outside the list are refused. No wildcards, no subdomain inheritance. The `types` substrate adds an implicit, narrower allowlist of `registry.npmjs.org` + `unpkg.com` baked into the substrate impl.
2. **Injection scan (narrow).** A small regex set runs on every fetched body; forged `<docent:` wrappers and model-format token leaks (`[INST]`, `<|im_start|>`) are refused. Loose phrase matches were removed because they refused legitimate prompt-engineering docs.
3. **Citation contract (soft).** Page bodies arrive in `<docent:doc source="URL" fetched_at="…">…</docent:doc>`. The server's session instructions ask the assistant to cite with `<docent:cite source="URL">…</docent:cite>`. Parseable for downstream lints (and `docent audit`). Model-dependent.

## What's been considered and rejected

For future-self context, so we don't relitigate.

- **Building a crawler-backed dictionary** (crawler + chunks + embeddings + git-versioned snapshots): rejected. Wrong product. Heavy infra, kills the live-freshness moat.
- **Fan-out fetch on every query** (server fetches top N pages, ranks chunks, returns best): rejected. Conflates "give me docs" with "judge them," and the model didn't pick the URLs.
- **`verify_claim(api, claim)` primitive**: rejected. Outer-loop concern. Pattern judgement belongs to the calling assistant; drift-checking belongs in the `docent audit` CLI, never in the MCP tool surface.
- **Pre-extracted code-block index**: shipped, as the `types` substrate. Published `.d.ts` files parsed into a searchable symbol index, queried via `search_code_blocks`. This was the one workflow where pre-indexed retrieval clearly won, and types are the most on-thesis substrate possible — machine-truth, low-token, impossible to be stale relative to the published package.

## Trade-offs we've accepted

- **Cold-start without URL knowledge** depends on `search_pages(query)` ranking well. When a vendor's `llms.txt` has rich descriptions (Trigger.dev), this is a one-call answer. When it's bare titles only (n8n), the assistant has to walk outline + section. Live with it; the upstream fix is a vendor-side `llms.txt` improvement.
- **Prose-shaped code questions** still take the 3-call walk when the source has no `types` substrate (index → outline → chunk). For sources that *do* publish types, `search_code_blocks` collapses this to one call.
- **Proving absence** ("docs don't say X exists") is hard. Both docent and any retrieval tool struggle. The honest answer is the `coverage: none` / `missing` signal — "couldn't find evidence" — not a synthesised verdict.

## Testing

- Critical paths only. Unit tests for parser, chunker, pipeline, types-substrate; integration tests for tools using stub fetchers. Live `validate-registry` script hits real vendor URLs.
- Run `pnpm test && pnpm typecheck && pnpm build && pnpm validate-registry` before claiming a change is done.
