# Contributing

Contributions are welcome. Bug reports, doc fixes, registry additions, and architectural conversations all land via GitHub issues / pull requests. For security issues, see [SECURITY.md](./SECURITY.md) — do not open a public issue.

## Before opening a PR

docent has a small set of architectural commitments — no crawler, no embeddings, no synthesis, no server-side fan-out, no persistent storage. They're load-bearing: the trust pitch (every result traceable to a vendor-published artifact, every URL chosen by the assistant) only holds if all of them hold. If your PR touches one of those, open an issue first to discuss the reversal — there's almost always a non-architecture-violating shape that gets the same outcome.

## Local checks

Every PR must pass:

```bash
pnpm install
pnpm typecheck
pnpm test
pnpm build
pnpm validate-registry   # only required if registry.json or fetch-path code changed
```

PRs that change behaviour must add at least one test. The bar isn't full coverage; it's "your change has a test that would fail without it."

## Adding a new doc source to the bundled registry

Adding a vendor's docs to `registry.json` is the single most common contribution. We're deliberately strict here because the registry is the moat — if a stranger lands a PR with a half-built source, every `list_docs` call ships that to every user.

### Minimum viable source

A new entry must clear all of these. No exceptions, no "we'll fix it later."

1. **Vendor-published artifact.** The source must publish a machine-readable artifact at a stable URL: an `llms.txt` (preferred), a `sitemap.xml`, or `openapi.json` (planned). Scraped content, third-party mirrors, and community-maintained dumps are not eligible. The vendor publishing it makes them accountable for keeping it current.
2. **At least 50 entries.** The artifact must contain at least 50 link entries (`llms.txt`) or 50 URLs (`sitemap.xml`). Below that the source is too thin to deserve a registry slot — call it directly via search results in your project's tooling.
3. **At most 3 approved domains.** Every host the source legitimately serves docs from is listed in `approved_domains`. No wildcards, no subdomain inheritance. Three is the upper bound; if a vendor genuinely serves docs from four hosts, open an issue first.

   Each entry is either a bare host (any path under that host is allowed) or a `{ host, path_prefix }` object (host scoped to a path-segment prefix). The scoped form lets a source pull primary sources from a vendor's GitHub org or trust subdomain without opening that whole host:

   ```json
   "approved_domains": [
     "docs.vendor.com",
     { "host": "github.com", "path_prefix": "/vendor-org/" }
   ]
   ```

   Path matching is segment-bounded: `/inngest` matches `/inngest` and `/inngest/foo`, **never** `/inngestbar`. Use the scoped form for cross-domain LICENSE / CHANGELOG / spec / trust pages — never to broaden access to a whole host.
4. **`tier: "official"`.** The vendor publishes the artifact themselves. Community-maintained sources can ship as `tier: "community"` *only* if there's a concrete reason the vendor won't publish their own and the maintainer agrees to keep ours current.
5. **`pnpm validate-registry` passes locally.** All URLs resolve, parse cleanly, and the source returns ≥1 entry from the parser. A non-zero exit blocks the merge.
6. **One-sentence description.** Concise, factual, no marketing copy. "What it covers" is the right shape — see existing entries.

### Submission checklist

- [ ] New entry added to `registry.json` with the fields above.
- [ ] `pnpm validate-registry` runs clean (post the output in the PR).
- [ ] README registry table updated with one row.
- [ ] Source publishes its artifact at a stable URL the vendor controls.
- [ ] No dependence on any third-party host.

PRs that don't meet the checklist will be asked to update before review.

### What gets a "no"

These come up often enough to call out:

- **"The vendor doesn't publish llms.txt yet, but I'll generate one from their docs."** No. Generated artifacts age out of sync. Open a request with the vendor and link us to it.
- **"It's only 20 entries but it's a really useful API."** No. The 50-entry floor stops us from accumulating a long tail of half-broken sources. If the API genuinely deserves a slot, the vendor will fill it out.
- **"The vendor publishes via a third-party docs platform and the URL isn't on their domain."** Likely no, but discuss. The trust property survives only when the URL is on a host the vendor controls.
- **"Add a community-maintained crawl of GitHub repo wikis."** No. That's the crawler path docent explicitly rejects — vendor-published artifacts only.

## Code changes

Beyond registry additions:

- **Behaviour changes need tests.** No exceptions. If the test framework can't easily exercise it (e.g., real-network behaviour), say so in the PR and we'll discuss whether the change should land at all.
- **Architectural commitments are load-bearing.** They aren't documentation — they're the contract. If your PR conflicts with one, open an issue first.
- **Tool surface changes break callers.** Adding a new tool, removing a tool, or changing a tool's input/output shape is a major-version event post-1.0. Pre-1.0, breaking changes are fine but should be flagged in the PR description and the changelog.

## Discussions

Architecture proposals (new substrates, new tools, behavioural changes) are easier in an issue than a PR. Open one with:

- The use case you're solving (concretely — "I tried to do X with docent and Y went wrong").
- The shape you're proposing.
- A check against the architectural commitments (if it conflicts, the case for the reversal).

Better to spend an hour aligning before code than re-litigating in a PR review.

## Code style

- TypeScript strict mode. No `as any`. Avoid type assertions outside test code.
- Module-level comments explain *why* the module exists, not *what* the code does — names should do that.
- Pure where possible. I/O at the edges (pipelines), pure transforms in the middle (parser, sectioner, url-derivation).
- Bounded data structures. Every cache uses `LruCache`; nothing unbounded.
