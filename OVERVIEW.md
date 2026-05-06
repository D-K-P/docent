# docent

A verifiable evidence layer for AI assistants. An MCP server that fetches official vendor docs over a strict allowlist and returns each result with a live URL, a fetch timestamp, and a corpus tier — so the *retrieval* is reproducible and traceable, even if the model's interpretation of it isn't.

---

## The job

AI assistants get library and platform behaviour wrong because their training data is frozen and the docs aren't. Some of the failure modes are concrete:

- **AI-generated code that calls a method renamed three releases ago.** Training data freezes; APIs don't.
- **AI-generated marketing copy that confidently states pricing tiers from a stale press release.** No primary source ever existed in the assistant's context.
- **Documentation generated from prompt context rather than current vendor docs.** Plausible-sounding paraphrases of last year's behaviour.

docent's response to all three: every result the assistant reads arrives with an explicit URL, fetched live this session, from a vendor-controlled host on the registry's allowlist. If the docs don't cover the topic, the `coverage` field says so. No synthesis, no paraphrase, no shipping whole pages "just in case."

What docent gives you is *retrieval provenance* — visible, reproducible inputs to the assistant's reasoning. It does not validate the reasoning itself.

---

## What docent gives you, four axes

Most retrieval tools talk about "trust" as if it's monolithic. It isn't. docent splits it four ways and defends each:

- **Provenance.** Every result carries the URL it came from. The `<docent:doc source="URL">` envelope is parseable, so downstream lints and review hooks can map claims to URLs — *if the model honoured the citation contract* (which is model-dependent, see below).
- **Control-flow.** The assistant chose every URL it touched. No silent server-side fan-out, no heuristic recovery, no auto-retry-on-failure. What's in the transcript is what was fetched. The single sanctioned form of opt-in fan-out is the Explicit Batch Fetch carve-out — gated by an explicit parameter, with a bounded fan-out factor and latency cost declared in the tool description, and an `enrichment.source` flag on every result that came from it.
- **Freshness.** Every response carries `fetched_at`. Pages with vendor-declared `last_modified` (frontmatter `lastmod` / `updated` / etc.) surface it. The `coverage` field — `strong` / `weak` / `none` — flags when search probably didn't find the topic; the model can refuse rather than stretch a low-score guess. Empty coverage is a useful signal, not a guarantee against hallucination on cited content.
- **Corpus integrity.** Registry is `tier: "official"` — vendor-published artifacts only. No crawled mirrors, no scraped HTML, no community dumps. If a vendor's `llms.txt` advertises a stale URL that 404s, docent surfaces a structured `suggested_recovery` and marks the URL dead for the session, instead of guessing what the assistant meant.

These axes split because they fail differently. A tool can have great provenance and lousy freshness (cached snapshots of last year's docs). It can have great control-flow and zero corpus integrity (the assistant chose the URL but it's a community wiki). docent defends all four — but defending the four is not the same as guaranteeing the *output* of the assistant downstream of them.

---

## What docent doesn't guarantee

These limits are real. The pitch only stays defensible if we're loud about them.

- **The model's reasoning isn't validated.** A model can fetch the correct URL, cite it accurately, and still misread the page. docent has no defense against that. No retrieval tool does. If your workflow needs that validated, you need a layer above docent — a slash command that diff-checks the model's claim against the cited section, or a human review step.
- **Citation is a soft contract.** docent wraps content in `<docent:doc source="URL">` and asks the model to cite with `<docent:cite source="URL">`. Whether the model honours the contract is up to the model. The wrapper is parseable for downstream tooling, but the citation discipline is not enforceable from inside docent.
- **Vendor compromise isn't caught.** The injection scan refuses forged docent wrappers and model-format token leaks (`[INST]`, `<|im_start|>`). It doesn't catch a vendor publishing factually wrong content from their own legitimate domain. If `docs.vendor.com` gets compromised at the source, docent serves compromised content. Trust is at the corpus level, not the page level.
- **MCP transport is trusted, not attested.** A spoofed or compromised docent process can lie about `tier`, `fetched_at`, and `coverage`. There's no cryptographic attestation. The trust pitch implicitly assumes you trust the docent binary you're running.
- **27 sources is the bundled set, not "the world."** Sources outside the registry need to be added (`extends:` in `docent.json`, or a PR for the bundled list). For anything truly niche, the assistant falls back to its training data — at which point docent isn't in the loop.

---

## What docent is not

It's not "a faster wide-coverage retrieval tool." Crawler-backed retrieval is great at finding any doc anywhere; that's a different product. docent is built for the workflows downstream of retrieval: surfacing docs gaps in your own marketing, defending claims that *do* trace to vendor artifacts, auditing AI-generated content with reproducible inputs.

It's not a hallucination detector. The `coverage` signal flags thin search results — it does not catch a model misreading a page it correctly fetched. Treat it as one of several inputs to the model's "should I refuse?" decision, not as ground truth.

It's not a synthesis layer. docent returns evidence with provenance. Every claim still goes through the assistant's reasoning. What changes is that the reasoning has citable inputs instead of training-data residue.

---

## How it works

Retrieval mirrors how a developer reads docs: scan the registry, search a source, scan one page's structure, read one section.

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

### The seven tools

| Tool                  | What it does                                                                                  |
| --------------------- | --------------------------------------------------------------------------------------------- |
| `list_docs`           | Every in-scope source: slug, name, description, homepage, tier, source_type. No network call. |
| `get_doc_index`       | Source overview: title, summary, total page count, category breakdown, fetched_at.            |
| `search_doc_pages`    | Find pages in an `llms.txt` source. Ranked best-first; scores against title/category/description/URL path. |
| `search_site_pages`   | Find pages in a `sitemap.xml` source. Returns paths + `base_url` (concatenate for full URL).  |
| `get_page_outline`    | Title, description, frontmatter, heading tree. **No body.** Each entry has `tokens_est` and `code_blocks_est`. |
| `get_page_section`    | One section's prose wrapped in `<docent:doc>` plus parent / siblings / children refs and a structured `code_blocks` array. Long sections split into 1-indexed `parts`. |
| `get_page_full`       | Whole page fallback. Refuses with `page_too_large` above 25k tokens to stop oversized dumps.  |

Every search/page response carries `tier` (`official` | `community`), `source_type` (`llms-txt` | `sitemap`), and `fetched_at`, so the calling assistant can weight trust and skip re-verification on unchanged sources.

---

## Architectural commitments

These are the design choices that distinguish docent from a general-purpose retrieval layer. Don't reopen them without explicit reason.

- **No persistent storage.** No crawler, no dictionary repo, no git-pinned snapshots, no background indexing job. Live fetch each session, in-memory cache per session, that's it.
- **Vendor-published artifacts only.** Source ingestion accepts `llms.txt`, `sitemap.xml`, and (planned) `openapi.json`. Anything that requires inferring structure from rendered HTML or following links recursively is rejected.
- **No embeddings, no vector search, no BM25.** The assistant is the ranker. Index search is plain substring scoring across title + section + description + URL path. Tokenisation splits on whitespace, code-shaped separators (`.` `_` `-` `/`), and camelCase boundaries — so `wait.createToken` matches `/docs/wait` and `/api/create-token` separately.
- **No server-side fan-out.** When the assistant calls a tool, it picks the URL. The server fetches what was asked for, nothing more. No "let me grab five candidate pages and rank them for you" magic.
- **No bundled `verify_claim` / `check_coverage` / synthesis tools.** Claim judgement is the calling assistant's job. Baking it in pulls docent toward becoming a hidden sub-agent and we lose the trust story.
- **Tool surface is the discipline.** No "give me everything and I'll find it" verb (apart from `get_page_full`, which is explicitly framed as a fallback). The shape of the tools is what keeps the model honest.

### What's been considered and rejected

For future-self context, so we don't relitigate:

- **Building a crawler-backed dictionary** (crawler + chunks + embeddings + git-versioned snapshots): rejected. Wrong product. Heavy infra, kills the live-freshness moat.
- **Fan-out fetch on every query** (server fetches top N pages, ranks chunks, returns best): rejected. Conflates "give me docs" with "judge them," and the model didn't pick the URLs.
- **`verify_claim(api, claim)` primitive**: rejected. Outer-loop concern. Belongs in a slash command or repo workflow, not in docent.
- **Pre-extracted code-block index**: deferred. Would help for code-snippet-shaped claims, but the current `code_blocks_est` + `code_blocks` fields close most of the gap. Revisit only if real audits show it's still felt.
- **Auto-search retry on 404** / **heuristic URL transforms** / **HEAD-check at ingest**: rejected. All variants of "make docent smarter behind the scenes." They'd close real DX gaps but at the cost of the property that makes docent worth using — every URL the assistant cites is a URL the assistant chose.

---

## Trust model

Three layers, hard to soft.

1. **URL allowlist (hard).** Each registered source declares its `approved_domains`. Fetches outside the list are refused. No wildcards, no subdomain inheritance.
2. **Injection scan (narrow).** A small regex set runs on every fetched page; forged `<docent:` wrappers and model-format token leaks (`[INST]`, `<|im_start|>`, etc.) are refused before they reach the assistant. Loose phrase matches (e.g. "ignore previous instructions") were removed because they refused legitimate prompt-engineering docs.
3. **Citation contract (soft).** Page bodies arrive in `<docent:doc source="URL">…</docent:doc>`. The server's session-level instructions ask the assistant to cite with `<docent:cite source="URL">…</docent:cite>`. Parseable for downstream lints. Model-dependent.

---

## Failure modes, handled honestly

When a vendor's `llms.txt` advertises a URL that 404s (Temporal restructured `/evaluate/temporal-cloud/*` → `/cloud/*`, for example), docent does three things:

1. **Returns a structured error.** The `fetch_failed` ToolError serialises as JSON with a `suggested_recovery` block — a pre-filled `search_doc_pages` call with topic terms derived from the failed URL path. The assistant pattern-matches the next call instead of parsing it out of prose.
2. **Marks the URL dead in this session.** A bounded LRU `DeadUrlSet` records the canonicalised URL (trailing-slash, fragment, and query-string drift handled). The two search tools filter known-dead URLs out of their candidate pools, so the assistant never gets pointed back at the same stale URL by `suggested_recovery`. Per-session only — no persistent state.
3. **Refuses oversized fallbacks.** `get_page_full` refuses with `page_too_large` above 25k tokens, naming the top-level headings so the assistant lands on the right `get_page_section` call instead of dumping a wall of text.

The throughline: when upstream lies, docent says so plainly and points at the recovery path. It doesn't paper over and doesn't auto-retry silently.

---

## Token efficiency, concretely

A typical `search → outline → section` round-trip for one cited fact:

```
1. search_doc_pages("trigger-dev", "retries")
   → 1 result, ~250 tokens (URL, title, description, source metadata)

2. get_page_outline("trigger-dev", ".../errors-retrying")
   → ~200 tokens (heading tree, no body)

3. get_page_section("trigger-dev", ".../errors-retrying", "Retrying > Configuring retrying")
   → ~320 tokens of prose + 3 code blocks, wrapped in <docent:doc>
```

Three calls, ~750 tokens. The same doc fetched whole is ~6,000 tokens.

Confidence-gated narrowing: when a query produces a clearly dominant top result (top score ≥ 2× runner-up), the search cap auto-tightens to 5 results; otherwise stays at 15. Cuts noise on focused queries without dropping matches when scores are clustered.

---

## What's in the registry

22 sources at the time of writing. All `tier: "official"` — vendor-published.

**AI providers / inference:** `anthropic`, `openai`, `cohere`, `mistral`, `replicate`, `fal-ai`
**AI frameworks:** `vercel-ai-sdk`, `langchain`, `mastra`
**Workflow / durable execution:** `trigger-dev`, `temporal`, `n8n`
**Platforms / infra:** `vercel`, `cloudflare`
**Databases:** `supabase`, `convex`, `neon`
**Email / auth:** `resend`, `clerk`, `better-auth`
**Frameworks / libraries:** `drizzle`, `hono`, `effect`
**Search:** `exa`

`registry.json` is the single source of truth. Adding a source is a PR with the entry + `pnpm validate-registry` to confirm the URLs resolve and parse.

---

## Local config

A `docent.json` in the project root scopes which sources are exposed in that project:

```json
{ "apis": ["anthropic", "trigger-dev"] }
```

Absent file = every registered source in scope. Managed via the bundled CLI:

```bash
docent list             # registered slugs + current scope
docent add anthropic    # add to ./docent.json
docent remove anthropic # remove
docent help
```

---

## Distribution

For MCP servers the playbook is short:

1. **npm.** Primary channel. `package.json` already has `bin: docent` and `files: [dist, registry.json, README.md, LICENSE]`. `npm publish` once and `npx -y docent` Just Works for users — that's exactly the install snippet the README shows.
2. **MCP directories.** Once on npm, list on **Smithery** (smithery.ai), **mcp.so**, **modelcontextprotocol/servers** awesome-list, **glama.ai/mcp**.
3. **GitHub topics.** Tag `mcp`, `mcp-server`, `model-context-protocol`, `llms-txt` for organic discovery.
4. **Announce.** Show HN, X/Bluesky thread with the example round-trip, r/ClaudeAI, r/mcp.

Order matters: npm first (so install instructions work), then directories (so people can find it), then announcement.

---

## Honest limits

- **Cold-start without URL knowledge** depends on `search_doc_pages` ranking well. When a vendor's `llms.txt` has rich descriptions (Trigger.dev), this is a one-call answer. When it's bare titles only (n8n), the assistant has to walk outline + section. Live with it; the upstream fix is a vendor-side `llms.txt` improvement.
- **Code-snippet-shaped claims** like "show me how to use `ai.tool()`" still take 3 calls (index → outline → chunk) versus a single call against a pre-extracted snippet index. Closing this needs either bounded fan-out or a code-only index. Not yet justified.
- **Proving absence** ("docs don't say X exists") is hard. The honest answer from docent is "couldn't find evidence either way," not a synthesised verdict.
- **Vendor llms.txt drift.** When a vendor restructures URLs without updating `llms.txt`, `suggested_recovery` + `DeadUrlSet` stops loops, but if the new URL isn't in the index at all, search has nothing to surface. Real fix is upstream (or `pnpm validate-registry` flagging it for a registry update).

---

## Where it could go

These are open directions, not commitments. Each would need to clear the architectural-commitments bar.

- **`openapi.json` substrate.** Already noted in the architecture as a future source type. Would unlock REST API references where vendors don't ship a curated `llms.txt`.
- **Repo-root indexing** (LICENSE, CONTRIBUTING.md, README.md). Requires a new `source_type: "github-repo"` with declared paths. Real gap (license claims and contribution policies don't live in `llms.txt`), but a meaningful scope expansion. Deferred.
- **Version-aware slugs** (e.g. `trigger-dev@v3`). Pure registry-shape change, no architecture cost. Defer until a vendor publishes per-version `llms.txt`.
- **The `/audit` slash command.** The right home for `verify_claim` semantics. Lives in the *client* (Claude Code), drives the assistant to use docent's existing tools to verify claims one at a time, returns a structured per-claim verdict table. Outside docent the server, on purpose — keeps verdict logic with the assistant.

---

## Code-quality charter

The architectural commitments above keep docent from drifting into general-purpose-crawler territory. The recent cleanup added a parallel charter for code health:

- Pure modules where possible (sectioner, parser, url-derivation, dead-urls, cli — all I/O-free).
- Options objects for any function with three or more parameters.
- Bounded LRU caches everywhere session state lives. Nothing unbounded.
- Token estimation and "next step" hints centralised in `limits.ts`.
- Tests for every behaviour change. The current run is 136 tests across 37 suites.

---

## What ships, in one paragraph

A 1.5k-line MCP server that exposes seven tools for fetching live, official docs from 22 vendor-published `llms.txt` and `sitemap.xml` sources. The assistant picks every URL it reads. Responses carry trust signals (`tier`, `source_type`, `fetched_at`) and a hint pointing at outline-first navigation. When upstream URLs break, the error returns a pre-filled recovery call and the dead URL is filtered from future searches in the same session. No persistent storage, no crawler, no embeddings, no synthesis — and no plans to add any of those, because the property they'd buy is the property docent is built around not having.
