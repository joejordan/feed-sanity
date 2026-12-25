# Microsoft Edge Add-ons answers

Edge takes the Chrome package (`.output/feed-sanity-<version>-chrome.zip`) unchanged.

## Notes for certification

Paste this into **Notes for certification** on each submission. The full version is `reviewer-notes.md`.

> Feed Sanity tidies and restyles Facebook, X, YouTube, Hacker News, Truth Social, Instagram, Reddit, and Gmail in the browser. It has no server, account, or analytics. To test, open news.ycombinator.com (no account needed), or sign in to facebook.com or x.com with any account and open the home feed; the toolbar button opens quick controls. Instagram, Reddit, and Gmail start paused (Settings > Sites > Show experimental sites).
>
> Permissions: storage (settings, filters, themes, local stats, and read-post IDs in local storage only); scripting (injects the packaged content scripts into already-open supported tabs after install, and registers them for an optional site once the user allows it; packaged files only). Host access at install covers *.facebook.com, x.com, twitter.com, youtube.com, news.ycombinator.com, truthsocial.com, plus feed-sanity.com and www.feed-sanity.com (a small read-only presence script on our own website so it can detect installation and open Settings or Setup Guide). Instagram, Reddit, and Gmail are optional host permissions, requested only when the user turns that site on.
>
> The page-world scripts read video URLs and ad flags from the sites' own page data (Facebook, X, Instagram, Reddit, YouTube) and, on X, remove promoted entries from timeline responses. On YouTube they also run fixed player commands. Hacker News, Truth Social, and Gmail have none. They answer fixed named requests only, with no eval. Themes are JSON data; imported CSS cannot load addresses; optional GLSL shaders run on the GPU. The only network requests are user-started: importing a theme from a URL, saving a Facebook, Instagram, or Truth Social video (without cookies), an optional user-typed HTTPS stylesheet, and links to feed-sanity.com. Source and build steps: https://github.com/joejordan/feed-sanity

## Store listing & properties

- **Display name**: `Feed Sanity`
- **Short description**: `Filter, tidy, and theme your social feeds and Gmail. Hide ads and clutter, control videos. Nothing leaves your device.`
- **Description**: paste from `listing.md`
- **Category**: Productivity
- **Search terms (up to 7, max 30 chars each)**:
  - `feed filter`
  - `content shield`
  - `live themes`
  - `video scrubber`
  - `focus mode`
  - `mute keywords`
  - `privacy`
- **Privacy policy URL**: `https://feed-sanity.com/privacy`
- **Website URL**: `https://feed-sanity.com`
- **Support contact**: `https://github.com/joejordan/feed-sanity/issues`

## Graphic assets

- **Extension logo (300×300 PNG)**: `store/assets/edge-logo-300x300.png`
- **Screenshots (1280×800 PNG, 24-bit, no alpha)**:
  1. `store/assets/screenshots/01-quick-control-center.png`
  2. `store/assets/screenshots/02-live-themes-studio.png`
  3. `store/assets/screenshots/03-live-scenery-themes.png`
  4. `store/assets/screenshots/04-filtering-content-shields.png`
  5. `store/assets/screenshots/05-stats-for-nerds.png`
- **Small promotional tile (440×280 PNG)**: `store/assets/promo-small-440x280.png`
- **Large promotional tile (1400×560 PNG)**: `store/assets/promo-marquee-1400x560.png`

## Account

- Turn on multifactor authentication for the Partner Center account.
- The Publish API key expires 72 days after it is created. The `Store credential reminders` workflow opens an issue two weeks before that if the `EDGE_API_KEY_CREATED` repository variable holds the creation date.
