# Verifying a Feed Sanity download

Feed Sanity runs on your Facebook, X, YouTube, Hacker News, Truth Social, Instagram, Reddit and Gmail pages, so a tampered copy could read whatever those pages show. Install only from the places listed here, and check any file you download by hand.

## Where the real Feed Sanity comes from

- The Chrome Web Store, Firefox Add-ons, Microsoft Edge Add-ons and the Mac App Store, through the links on [feed-sanity.com](https://feed-sanity.com).
- The [Releases page](https://github.com/joejordan/feed-sanity/releases) of `github.com/joejordan/feed-sanity`.

Nobody from the project will send you a package by email, chat or file-sharing link. Treat a copy from anywhere else as untrusted, even when it uses the name and logo.

Store installs are the simplest choice. Each store reviews every version and signs it, the browser checks that signature, and the extension updates itself. Firefox goes furthest: release builds of Firefox refuse to install anything Mozilla has not signed.

## Which file to download

| File | Use it for |
|---|---|
| `feed-sanity-<version>-chrome.zip` | Chrome, Edge, Brave and other Chromium browsers, loaded unpacked (see below). |
| `feed-sanity-<version>-firefox.zip` | Reviewing or rebuilding. It is the unsigned package sent to Mozilla, so release Firefox will not install it. Install from Firefox Add-ons instead. |
| `feed-sanity-<version>-safari.zip` | Reviewing. Safari installs extensions only inside a signed app, which comes from the App Store. |
| `feed-sanity-<version>-sources.zip` | Rebuilding the Chrome and Firefox packages yourself. |
| `feed-sanity.user.js` | Tampermonkey, Violentmonkey or Greasemonkey. |
| `SHA256SUMS.txt` | The SHA-256 of every other file in the release. |

## Check the file

Each method below proves more than the one before it. The first is enough for most people, and [feed-sanity.com/verify](https://feed-sanity.com/verify) does it for you: drop the file on the page and it compares the SHA-256 with the published releases. The file never leaves your browser.

### 1. Compare the SHA-256

A file's SHA-256 changes completely if a single byte changes. Work it out for the file you downloaded:

```text
Windows (PowerShell):  Get-FileHash .\feed-sanity-1.0.0-chrome.zip
macOS:                 shasum -a 256 feed-sanity-1.0.0-chrome.zip
Linux:                 sha256sum feed-sanity-1.0.0-chrome.zip
```

Compare the result with the line for that file in the release's `SHA256SUMS.txt`, or with the `sha256:` digest GitHub shows next to the file on the release page. Every character must match.

Feed Sanity releases are immutable. Once a release is published, GitHub does not let anyone replace its files or move its tag, including the project's own account. So a match means your file is the one published with that release.

### 2. Check the attestations (GitHub CLI)

Every release carries two signed statements, made with [Sigstore](https://www.sigstore.dev/) and recorded in a public transparency log:

- a release attestation from GitHub, listing the tag, the commit and every file in the release;
- a build provenance attestation from the release workflow, naming the workflow file, the commit it built and the run that built it.

With the [GitHub CLI](https://cli.github.com/) installed:

```sh
# The file is one of the files attached to release v1.0.0.
gh release verify-asset v1.0.0 feed-sanity-1.0.0-chrome.zip -R joejordan/feed-sanity

# The file was built by this repository's release workflow.
gh attestation verify feed-sanity-1.0.0-chrome.zip -R joejordan/feed-sanity \
  --signer-workflow joejordan/feed-sanity/.github/workflows/release.yml
```

Both commands print `Verification succeeded` (or similar) for a real file and fail for anything else. The second check holds even if someone took over the project's GitHub account: a file uploaded by hand has no provenance from the release workflow.

### 3. Rebuild it yourself

The Chrome, Firefox, and Safari packages and the userscript build reproducibly. A clean build from the sources gives the same bytes, and the release workflow refuses to publish when it does not. To rebuild:

1. Install Node.js 26 and pnpm 10.33.2.
2. Check out the release tag (or unzip `feed-sanity-<version>-sources.zip` for Chrome, Firefox, and the userscript).
3. Run `pnpm install --frozen-lockfile`, then `pnpm zip` and `pnpm build:userscript`.
4. Compare the SHA-256 of `.output/feed-sanity-<version>-chrome.zip`, `.output/feed-sanity-<version>-firefox.zip`, `.output/feed-sanity-<version>-safari.zip`, and `.output/userscript/feed-sanity.user.js` with `SHA256SUMS.txt`.

See [BUILD.md](../BUILD.md) for details.

## Installing the Chrome zip by hand

1. Check the zip as described above.
2. Unzip it into a folder you will keep. Chrome loads the extension from that folder each time it starts.
3. Open `chrome://extensions` (or `edge://extensions`) and turn on **Developer mode**.
4. Click **Load unpacked** and choose the folder.

A copy loaded this way does not update itself. To update, check and unzip the new version over the old folder, then click the reload button on the extension's card. Your settings stay as long as you keep the same folder.

## Installing the userscript

Open the `feed-sanity.user.js` link from the release page in a browser that has Tampermonkey or Violentmonkey, and confirm the install. The script's update address points at the latest GitHub release, so the manager fetches updates from the same place. Your manager shows the script's source and its `@match` lines before you install. The script runs only on the sites listed there.

## Reporting a fake

If you find a copy of Feed Sanity somewhere else, or a check above fails for a file from the Releases page, please report it as described in [SECURITY.md](../SECURITY.md).
