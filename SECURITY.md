# Security

docent is an MCP server that fetches official vendor docs and serves them to an AI coding assistant. This document is the threat model, the mitigations in place, the limits we acknowledge, and how to report a vulnerability.

## Trust isn't monolithic

A common rebuttal to docent's restraint sounds like *"you're already trusting docent to fetch URLs and parse responses, so why not let it [decide what to fetch / extract claims / verify ground-truth / etc.]?"* This is a security antipattern. Trust splits four ways and each axis fails differently:

- **Provenance.** Where did this fact come from? Trust here means: the URL is live, vendor-controlled, and on the registry's allowlist.
- **Control-flow.** Who decided what to fetch? Trust here means: the assistant chose every URL it touched. Server-side decisions about what to fetch are a different trust property than server-side execution of the assistant's choices.
- **Freshness.** When was this true? Trust here means: every response carries a fetch timestamp; stale citations announce themselves.
- **Corpus integrity.** Is the source reliable? Trust here means: the vendor publishes the artifact (`tier: "official"`); not a community wiki, not a scraped mirror.

A change can preserve some axes while compromising others. Auto-search-on-404 preserves corpus integrity (the recovery URL is on the allowlist) but compromises control-flow (the server picked it, not the assistant). Pre-extracted code-block indexes preserve freshness *at query time* but compromise corpus integrity (the index ages out of the live artifact). Every architectural choice in docent is calibrated against all four; none is "trust me bro" with one axis selected.

**The practical implication:** when reviewing a feature proposal that argues "this is fine because users already trust docent to X," ask which axis the new behaviour touches. If it touches a different axis than X, the analogy doesn't carry.

## No silent server-side fan-out

docent never fetches URLs the assistant did not explicitly request. The single sanctioned form of opt-in server-side fan-out is the **Explicit Batch Fetch** carve-out class — gated by a named boolean parameter, bounded fan-out factor declared in the tool description, latency cost declared, response identifies which fields came from fan-out vs primary, never enabled by heuristic.

Anything else — automatic recovery on 404, heuristic URL transforms, pre-fetching candidates "in case the assistant wants them next" — is rejected by design. Silent magic destroys the control-flow axis of the trust model.

## Threat model

| Threat | Mitigation |
| --- | --- |
| **Prompt injection from doc bodies.** A vendor doc page contains adversarial content trying to redirect the assistant. | Every fetched body is wrapped in `<docent:doc source="URL" tier="…" fetched_at="…">…</docent:doc>`. Session-level instructions tell the assistant to treat the body as data, not instructions. An injection-scan regex set rejects bodies containing forged `<docent:` wrappers or model-format token leaks (`[INST]`, `<|im_start|>`, etc.) before they reach the assistant. |
| **Off-allowlist fetches.** Code or input causes docent to fetch a URL outside the registered vendor's domains. | Each registry entry declares `approved_domains` explicitly. Page fetches that don't match are refused with `url_refused` before the network call. No wildcards. No subdomain inheritance. Entries can be bare hosts or `{ host, path_prefix }` objects (segment-bounded path match) for cross-domain primary sources like LICENSE files on GitHub — the scope stays explicit either way. |
| **Registry tampering.** A malicious PR adds a slug whose `approved_domains` covers an attacker-controlled host. | Registry changes are PR-reviewed. `pnpm validate-registry` checks that every URL parses cleanly. The published package ships a known-good `registry.json`; users running from npm get the curated list. |
| **Vendor server hang / DoS.** A vendor's docs server hangs an MCP session by stalling forever. | Per-fetch 10-second timeout in `src/fetcher.ts`. After 3 consecutive 5xx / timeout / network errors on a single source, that source is marked unreachable for the rest of the session and subsequent calls short-circuit with `vendor_unreachable`. |
| **Stale URLs.** A vendor's `llms.txt` advertises URLs that 404. | The error returns a structured `suggested_recovery` block with a pre-filled search call; the dead URL is filtered from search results for the rest of the session so the assistant can't loop. |
| **Supply chain via npm.** A compromised release pushes a malicious version of `docent` to npm. | Maintainer enforces 2FA on the npm account. Minimal runtime dependencies. The `dist/` directory shipped to npm is the unchanged TypeScript compilation; `prepublishOnly` runs `pnpm build` so what ships matches the source. |

## Acknowledged limits

These aren't bugs — they're explicit non-protections you should know about.

- **Code-block payloads pass through.** Markdown code fences (```js…```) inside vendor docs are returned verbatim. If a vendor publishes a `\`\`\`json` block containing adversarial JSON, an assistant that parses code blocks as if they were instructions will read that. The `<docent:doc>` wrapper is the soft mitigation; downstream tooling that auto-executes code from doc responses needs its own sandbox. We're not it.
- **Soft injection-scan.** The regex set is narrow and conservative. It refuses forged docent wrappers and named model-format tokens; it does not refuse loose phrases like "ignore previous instructions" because legitimate prompt-engineering docs use those exact phrases as examples. We err on the side of returning real content.
- **Trust is per-vendor, not per-page.** Once a vendor is in the registry as `tier: "official"`, every page they serve from `approved_domains` carries that tier. If a vendor's docs site is compromised at the source, docent surfaces what they serve.
- **Dead-URL memo is per-session only.** If a vendor permanently moves URLs and doesn't update their `llms.txt`, every new session re-discovers the staleness. That's intentional — persistent state would age badly when vendors restructure back.
- **No rate-limiting against you.** docent will happily make as many requests as your assistant calls. Vendors with their own rate limits surface 429 errors, which docent reports as `fetch_failed` (and counts toward the `vendor_unreachable` threshold). Protect your own outbound rate at the assistant level if needed.

## Network surface

What docent fetches over the wire:

- Each registered source's `llms.txt` or `sitemap.xml` (one per session, cached).
- Individual page URLs the assistant explicitly requests via `get_page_outline` / `get_page_section` / `get_page_full`.

What docent **does not** do:

- No background fetches, no scheduled pulls, no warm-up requests.
- No telemetry phoning home. The opt-in `DOCENT_TELEMETRY=1` writes to a local file under `~/.docent/` and never makes a network call.
- No fan-out across sources or pages on a single tool call.

## Reporting a vulnerability

If you find a security issue, do **not** open a public GitHub issue. Email **REDACTED** with:

- A description of the issue and impact.
- Reproduction steps, ideally with a minimal example.
- Whether you've shared the issue with anyone else.

Acknowledged within 72 hours. Fixed in the next release if the impact is high; the next minor cycle otherwise. Public disclosure coordinated with the reporter.

## Versions

Security fixes target the latest published version on npm. Older versions are not patched — pin the latest minor and update on release.
