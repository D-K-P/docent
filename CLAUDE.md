# CLAUDE.md

## What this project is

A lightweight MCP server that gives AI coding assistants accurate, low-token lookups against the official docs of the libraries, APIs, and platforms they're building with. So they write against today's docs, not the snapshot frozen into their training data.

Scope is anything with an official `llms.txt`: SDKs, REST APIs, workflow platforms (n8n), automation services (Trigger.dev), inference catalogs (fal.ai), search APIs (Exa). "API docs" is too narrow; the head-level framing should always be "libraries, APIs, and platforms" or just "official docs."

The two things this project optimises for, in order:

1. **Accuracy.** Live fetches from the vendor's own `llms.txt` and approved domains. No crawler, no embeddings layer, no proxy that could go stale or hallucinate a summary.
2. **Token efficiency.** Surgical retrieval. The assistant pulls section indexes, heading outlines, and single-section chunks instead of whole pages. Real audits show a 7-10x token cut versus full-page reads.

Everything else (trust model, tool surface, registry shape) follows from those two.

## Architectural commitments

These are deliberate design choices, reinforced across multiple iterations. Don't reopen them without the user's explicit go.

- **No persistent storage.** No crawler, no dictionary repo, no git-pinned snapshots, no background indexing job. Live fetch each session, in-memory cache per-session, that's it.
- **Vendor-published artifacts only.** Source ingestion accepts `llms.txt`, `sitemap.xml`, and (planned) `openapi.json`. Anything that requires inferring structure from rendered HTML or following links recursively is rejected. Adding a new substrate is fine when a vendor publishes a deliberate machine-readable artifact; everything else is the crawler path we declined.
- **No embeddings, no vector search, no BM25.** The assistant is the ranker. Index search is plain substring scoring across title + section + description + URL path. Old-school logical patterns over fancy retrieval.
- **No server-side fan-out by default.** When the assistant calls a tool, it picks the URLs. The server fetches what was asked for, nothing more. (`find_code(api, query, urls[])` is the one possible exception, gated on real-world need.)
- **No bundled `verify_claim` / `check_coverage` / synthesis tools.** Claim judgement is the calling assistant's job. Baking it in pulls docent toward becoming a hidden sub-agent and we lose the trust story.
- **Tool surface is the discipline.** No "give me everything and I'll find it" verb (apart from `get_page_full`, which is explicitly framed as a fallback). The shape of the tools is what keeps the model honest.

## Retrieval flow (canonical)

```
list_docs
  → get_doc_index(source)                            overview + categories         (llms.txt sources)
  → search_doc_pages(source, query?, category?)      ranked candidate URLs         (llms.txt sources)
  → search_site_pages(source, query)                 ranked candidate URLs         (sitemap sources)
  → get_page_outline(source, url)                    title + headings + code-block counts
  → get_page_section(source, url, heading_path)      one section + structured code_blocks
  → get_page_full(source, url)                       fallback only
```

Round-trip target: 3 calls per fact for routine lookups. The assistant picks every URL it touches.

## Trust model

Three layers, hard to soft.

1. **URL allowlist (hard).** Each registered API declares its `approved_domains`. Fetches outside the list are refused. No wildcards, no subdomain inheritance.
2. **Injection scan (narrow).** A small regex set runs on every fetched page; forged `<docent:` wrappers and model-format token leaks are refused. Loose phrase matches were removed because they refused legitimate prompt-engineering docs.
3. **Citation contract (soft).** Page bodies arrive in `<docent:doc source="URL">…</docent:doc>`. The server's session instructions ask the assistant to cite with `<docent:cite source="URL">…</docent:cite>`. Parseable for downstream lints. Model-dependent.

## What's been considered and rejected

For future-self context, so we don't relitigate.

- **Building a crawler-backed dictionary** (crawler + chunks + embeddings + git-versioned snapshots): rejected. Wrong product. Heavy infra, kills the live-freshness moat.
- **Fan-out fetch on every query** (server fetches top N pages, ranks chunks, returns best): rejected. Conflates "give me docs" with "judge them," and the model didn't pick the URLs.
- **`verify_claim(api, claim)` primitive**: rejected. Outer-loop concern. Belongs in a slash command or repo workflow, not in docent.
- **Pre-extracted code-block index**: deferred. Would help for code-snippet-shaped claims (the one workflow where pre-indexed snippet retrieval still wins), but the current `code_blocks_est` + `code_blocks` fields close most of the gap. Revisit only if real audits show it's still felt.

## Trade-offs we've accepted

- **Cold-start without URL knowledge** depends on `search_doc_pages(query)` ranking well. When a vendor's `llms.txt` has rich descriptions (Trigger.dev), this is a one-call answer. When it's bare titles only (n8n), the assistant has to walk outline + section. Live with it; the upstream fix is a vendor-side `llms.txt` improvement.
- **Code-snippet-shaped claims** like "show me how to use `ai.tool()`" still take 3 calls (index → outline → chunk) versus a single call against a pre-extracted snippet index. Closing this needs either bounded fan-out or a code-only index. Not yet justified.
- **Proving absence** ("docs don't say X exists") is hard. Both docent and any retrieval tool struggle. The honest answer is "couldn't find evidence either way," not a synthesised verdict.

## Testing

- Critical paths only. Unit tests for parser, chunker, pipeline; integration tests for tools using stub fetchers. Live `validate-registry` script hits real vendor URLs.
- Run `pnpm test && pnpm typecheck && pnpm build && pnpm validate-registry` before claiming a change is done.
