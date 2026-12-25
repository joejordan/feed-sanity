# Opera Add-ons answers

Opera Add-ons (`addons.opera.com`) accepts the Chrome MV3 package (`.output/feed-sanity-<version>-chrome.zip`) unchanged.

Opera has no public publishing API, so uploads are submitted manually through the [Opera Add-ons Developer Portal](https://addons.opera.com/developer/). Opera users can also install Feed Sanity directly from the Chrome Web Store.

## Package to upload

- **Extension archive**: `.output/feed-sanity-<version>-chrome.zip`

## Listing fields

- **Name**: `Feed Sanity`
- **Short description (max 150 chars)**: `Filter, tidy, and theme your social feeds and Gmail. Hide ads and clutter, control videos. Nothing leaves your device.`
- **Long description**: paste from `listing.md`
- **Category**: Productivity
- **Tags**: `feed filter`, `themes`, `focus`, `privacy`, `video controls`
- **License**: `GPL-3.0-or-later`
- **Homepage URL**: `https://feed-sanity.com`
- **Support URL**: `https://github.com/joejordan/feed-sanity/issues`
- **Privacy policy URL**: `https://feed-sanity.com/privacy`
- **Source code URL**: `https://github.com/joejordan/feed-sanity`

## Graphic assets

- **Icon**: read from `manifest.json` (`public/icon/icon-128.png`)
- **Screenshots (1280×800 PNG)**:
  1. `store/assets/screenshots/01-quick-control-center.png`
  2. `store/assets/screenshots/02-live-themes-studio.png`
  3. `store/assets/screenshots/03-live-scenery-themes.png`
  4. `store/assets/screenshots/04-filtering-content-shields.png`
  5. `store/assets/screenshots/05-stats-for-nerds.png`

## Reviewer notes (Comments to moderator)

> Feed Sanity tidies and restyles Facebook, X, YouTube, Hacker News, Truth Social, Instagram, Reddit, and Gmail locally in the browser with no server, account, or analytics. To test without an account, open news.ycombinator.com and click the toolbar button; or sign in to facebook.com or x.com. Instagram, Reddit, and Gmail start paused under Settings > Sites > Show experimental sites and request optional host permissions only when enabled.
>
> Permissions: storage (local settings, rules, themes, stats, and read-post IDs only); scripting (injects packaged content scripts into open supported tabs after install/grant and registers granted optional sites; packaged files only, never remote code). Install-time hosts cover *.facebook.com, x.com, twitter.com, youtube.com, news.ycombinator.com, truthsocial.com, plus feed-sanity.com / www.feed-sanity.com (tiny read-only script so our website detects installation).
>
> Build from source (Node 26, pnpm 10.33.2): `pnpm install --frozen-lockfile && pnpm zip` reproduces `.output/feed-sanity-<version>-chrome.zip` byte-for-byte. Source: https://github.com/joejordan/feed-sanity (GPL-3.0-or-later).
