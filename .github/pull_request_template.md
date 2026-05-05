<!-- One sentence: what does this PR do and why? -->

## Type

- [ ] Adding a new doc source to `registry.json`
- [ ] Bug fix
- [ ] Feature
- [ ] Documentation / chore

## If adding a source

- [ ] Source publishes an official `llms.txt` or `sitemap.xml` (no scraped/community mirrors)
- [ ] `tier` is `"official"` and the vendor is the publisher
- [ ] Every host in `approved_domains` is vendor-controlled — no third-party hosts, no wildcards
- [ ] Description is one sentence covering what the source documents
- [ ] `pnpm validate-registry` passes locally against the new entry

## Verification

<!-- What did you run? Paste relevant output if a check is non-obvious. -->

- [ ] `pnpm test`
- [ ] `pnpm typecheck`
- [ ] `pnpm build`
- [ ] `pnpm validate-registry` (if registry or fetch logic changed)
