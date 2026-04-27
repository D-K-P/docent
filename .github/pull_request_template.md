<!--
Thanks for a registry contribution. Every entry needs a paper trail; this template enforces it.
-->

## What this PR does

<!-- Brief description: adding/updating/removing a registry entry, fixing parser, etc. -->

## If you're adding or updating a registry entry

- **Slug:** `<slug>`
- **Source link proving the official domain:**
  <!-- Required. Link to the vendor's own homepage / docs / GitHub repo where this URL is canonical. -->
- **Confirmed `llms.txt` URL:** `https://...`
- **Confirmed `approved_domains`:** `["..."]`
- **`curl` of the URL header (paste output):**

  ```
  $ curl -sI https://example.com/llms.txt
  ```

- **First 10 lines of the file (paste):**

  ```
  ```

## Reviewer checklist

- [ ] URL host appears under the vendor's official domain (not a CDN, mirror, or third-party host)
- [ ] `approved_domains` contains only hosts the vendor actually owns
- [ ] `pnpm validate-registry` passes locally
- [ ] CI is green
- [ ] No URL points to a path outside the vendor's docs
