# Firefox Add-ons (AMO) answers

Submit the first version by hand at [addons.mozilla.org/developers](https://addons.mozilla.org/developers/). Subsequent stable releases are uploaded automatically by `.github/workflows/release.yml` via `pnpm wxt submit` using `store/firefox/amo-metadata.json`.

## Packages to upload

- **Extension package**: `.output/feed-sanity-<version>-firefox.zip`
- **Source code archive**: `.output/feed-sanity-<version>-sources.zip` (reproduces the extension byte-for-byte with Node.js 26 + `pnpm@10.33.2`: `pnpm install --frozen-lockfile && pnpm zip`)

## Compatibility (declared in `manifest.json`)

- **Add-on ID**: `feed-sanity@feed-sanity.com` (permanent — never change after publishing)
- **Firefox Desktop**: `140.0`+ (`browser_specific_settings.gecko.strict_min_version`)
- **Firefox for Android**: `142.0`+ (`browser_specific_settings.gecko_android.strict_min_version`)
- **Data collection permissions**: `required: ["none"]` (declared in `manifest.json` under `browser_specific_settings.gecko.data_collection_permissions`)

## Listing fields

- **Name**: `Feed Sanity`
- **Add-on URL slug**: `feed-sanity`
- **Summary (max 250 chars)**: `Filter, tidy, and theme your social feeds and Gmail. Hide ads and clutter, control videos. Nothing leaves your device.`
- **Description**: paste from `listing.md`
- **Categories (up to 2)**:
  - `Social & Communication`
  - `Appearance`
- **Tags**: `feed-filter`, `themes`, `focus`, `privacy`, `video-controls`
- **License**: GNU General Public License v3.0 or later (`GPL-3.0-or-later`)
- **Homepage**: `https://feed-sanity.com`
- **Support site**: `https://github.com/joejordan/feed-sanity/issues`
- **Privacy policy**: paste `PRIVACY.md` (AMO hosts its own Privacy Policy text field in addition to external links)

## Graphic assets

- **Icon (128×128)**: `public/icon/icon-128.png`
- **Screenshots (1280×800)**:
  1. `store/assets/screenshots/01-quick-control-center.png`
  2. `store/assets/screenshots/02-live-themes-studio.png`
  3. `store/assets/screenshots/03-live-scenery-themes.png`
  4. `store/assets/screenshots/04-filtering-content-shields.png`
  5. `store/assets/screenshots/05-stats-for-nerds.png`

## Reviewer notes (Notes to Reviewer)

Paste the `version.approval_notes` string from `store/firefox/amo-metadata.json` on the first manual submission. Every automated release sends `store/firefox/amo-metadata.json` automatically via `FIREFOX_AMO_METADATA_FILE`.

## Pre-upload local check

```sh
pnpm package
pnpm test:firefox
pnpm dlx addons-linter@10.16.0 .output/feed-sanity-*-firefox.zip
pnpm check:stores
```

Expected `addons-linter` result: `0 errors`, `0 notices`, `9 warnings` (all `UNSAFE_VAR_ASSIGNMENT` from Preact's bundled `dangerouslySetInnerHTML` branch, explained in `amo-metadata.json`).
