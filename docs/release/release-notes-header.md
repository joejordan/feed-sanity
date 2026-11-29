## Install

The easiest and safest way to install Feed Sanity is from your browser's store. Store copies update themselves.

- Chrome, Brave, Vivaldi and other Chromium browsers: [Chrome Web Store](https://feed-sanity.com/install/chrome)
- Firefox (desktop and Android): [Firefox Add-ons](https://feed-sanity.com/install/firefox)
- Microsoft Edge: [Edge Add-ons](https://feed-sanity.com/install/edge)
- Safari on Mac: [App Store](https://feed-sanity.com/install/safari)
- Tampermonkey or Violentmonkey: [feed-sanity.user.js](https://github.com/joejordan/feed-sanity/releases/download/{{TAG}}/feed-sanity.user.js)

## Check a download

Every file below was built by this repository's release workflow from the `{{TAG}}` tag. The release is immutable: its files and tag cannot be changed after publication. To confirm that a file you downloaded is the one published here, drop it on [feed-sanity.com/verify](https://feed-sanity.com/verify) (the file never leaves your browser), or compare its SHA-256 with `SHA256SUMS.txt` or with the digest GitHub lists next to each file:

```text
Windows (PowerShell):  Get-FileHash .\feed-sanity-{{VERSION}}-chrome.zip
macOS:                 shasum -a 256 feed-sanity-{{VERSION}}-chrome.zip
Linux:                 sha256sum feed-sanity-{{VERSION}}-chrome.zip
```

With the GitHub CLI you can check the release attestation and the build provenance:

```sh
gh release verify-asset {{TAG}} feed-sanity-{{VERSION}}-chrome.zip -R joejordan/feed-sanity
gh attestation verify feed-sanity-{{VERSION}}-chrome.zip -R joejordan/feed-sanity \
  --signer-workflow joejordan/feed-sanity/.github/workflows/release.yml
```

The full guide, including how to rebuild the packages from source and get identical files, is in [docs/verifying-downloads.md](https://github.com/joejordan/feed-sanity/blob/{{TAG}}/docs/verifying-downloads.md).

| File | What it is |
|---|---|
| `feed-sanity-{{VERSION}}-chrome.zip` | Chrome and Edge package. Load it unpacked from `chrome://extensions` with Developer mode on. |
| `feed-sanity-{{VERSION}}-firefox.zip` | Firefox package as sent to Mozilla, unsigned. Release Firefox installs only the Mozilla-signed copy from Firefox Add-ons. |
| `feed-sanity-{{VERSION}}-safari.zip` | Safari web extension files that the App Store app wraps. |
| `feed-sanity-{{VERSION}}-sources.zip` | Source package that Mozilla reviewers rebuild the Firefox package from. |
| `feed-sanity.user.js` | Userscript for Tampermonkey, Violentmonkey and Greasemonkey. |
| `SHA256SUMS.txt` | SHA-256 of every file above. |

## Changes
