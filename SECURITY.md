# Security policy

Feed Sanity runs inside Facebook, X, YouTube, Hacker News, Truth Social, Instagram, Reddit and Gmail, so security reports get priority over everything else.

## Reporting a vulnerability

Please report privately, not in a public issue. Use [Report a vulnerability](https://github.com/joejordan/feed-sanity/security/advisories/new) on the repository's Security tab. Only the maintainers see the report.

Useful things to include: the browser and Feed Sanity version (Options → Diagnostics shows both), the site, steps to reproduce, and what an attacker could gain. A shared theme file or settings backup that triggers the problem is ideal.

You can expect an acknowledgement within three days and a fix plan within two weeks. We credit reporters in the release notes unless you ask us not to.

## In scope

- Anything that lets a web page, another extension, a shared theme (`.fstheme.json`) or a settings backup read data, run code, load remote content or change settings through Feed Sanity.
- Weaknesses in the release pipeline or the published packages, including a file on the Releases page that fails the checks in [docs/verifying-downloads.md](docs/verifying-downloads.md).
- Copies of Feed Sanity published by anyone other than this project.

## Supported versions

Only the latest release gets fixes. Store copies update themselves; if you installed by hand, update to the newest release.

## How releases are protected

- Every package is built by the release workflow from a tagged commit, with actions pinned to commit SHAs and no dependency cache.
- The Chrome and Firefox packages rebuild byte-for-byte from the published sources, and the workflow checks this before publishing.
- Each release carries Sigstore build provenance, and GitHub releases are immutable once published.
- Store credentials live in a protected environment that needs a maintainer's approval for every submission. The Chrome Web Store accepts only packages signed with the project's own key, and the Google credentials are short-lived tokens issued through Workload Identity Federation.
- Dependencies come from a locked lockfile. pnpm refuses package versions younger than three days and versions published with weaker provenance than earlier ones.
