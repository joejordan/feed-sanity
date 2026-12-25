# Chrome Web Store answers

Paste these into the Developer Dashboard. The Store listing text is in `listing.md`. Reviewer details are in `reviewer-notes.md`.

Package to upload: `.output/feed-sanity-<version>-chrome.zip` (first upload by hand; subsequent releases are signed as CRX3 and uploaded automatically by `.github/workflows/release.yml`).

## Store listing tab

- **Name**: `Feed Sanity` (from manifest)
- **Summary**: `Filter, tidy, and theme your social feeds and Gmail. Hide ads and clutter, control videos. Nothing leaves your device.` (or use manifest description)
- **Description**: paste from `listing.md`
- **Category**: Productivity
- **Language**: English (United States)
- **Store icon (128×128)**: `public/icon/icon-128.png`
- **Screenshots (1280×800, 24-bit PNG, no alpha)**:
  1. `store/assets/screenshots/01-quick-control-center.png`
  2. `store/assets/screenshots/02-live-themes-studio.png`
  3. `store/assets/screenshots/03-live-scenery-themes.png`
  4. `store/assets/screenshots/04-filtering-content-shields.png`
  5. `store/assets/screenshots/05-stats-for-nerds.png`
- **Small promo tile (440×280, no alpha)**: `store/assets/promo-small-440x280.png`
- **Marquee promo tile (1400×560, no alpha)**: `store/assets/promo-marquee-1400x560.png`
- **Official URL**: `https://feed-sanity.com`
- **Homepage URL**: `https://feed-sanity.com`
- **Support URL**: `https://github.com/joejordan/feed-sanity/issues`

## Privacy tab

### Single purpose

> Feed Sanity tidies and restyles the feeds of the social and email sites it supports: it hides posts and page parts the user chooses, adds video controls, and applies themes, all on the user's device.

### Permission justifications

**storage**

> Saves the user's settings, filter rules, saved themes, Stats for Nerds counters, and the IDs of posts they marked as read. Everything stays in chrome.storage.local on the device.

**scripting**

> After install or update, and after the user allows one of the optional sites, injects Feed Sanity's packaged content scripts into supported tabs that are already open, so the extension works without reloading them. For an optional site, it registers the packaged content scripts once the user has allowed that site. It injects only files from the package, never code strings, and only on the supported sites.

**Host permissions** (`*.facebook.com`, `x.com`, `twitter.com`, `www.youtube.com`, `youtube.com`, `news.ycombinator.com`, `truthsocial.com`, `www.truthsocial.com`, `feed-sanity.com`, and `www.feed-sanity.com` at install; `www.instagram.com`, `www.reddit.com`, `reddit.com`, `sh.reddit.com`, and `mail.google.com` as `optional_host_permissions`)

> Feed Sanity's content scripts run on these supported social and email sites to hide the posts and page parts the user chooses, add video controls, and apply themes. Instagram, Reddit, and Gmail are experimental and off by default, so their access is optional: Feed Sanity asks for it only when the user turns that site on. On feed-sanity.com (the extension's official website), a tiny read-only presence script lets the site show that Feed Sanity is installed and offer shortcuts to open Settings or the Setup Guide; it sends no data over the network. Feed Sanity does not request access to any other site.

### Remote code

Answer **No, I am not using remote code.** If a reviewer asks about themes or custom stylesheets: imported themes are JSON data, imported CSS is stripped of everything that can load an address, optional GLSL shaders run on the GPU through WebGL (never JavaScript or WebAssembly), and the optional user-entered HTTPS custom stylesheet loads CSS only and is never set by settings backups. See "No remote code" in `reviewer-notes.md`.

### Data usage

Tick none of the data types. Feed Sanity reads page content to filter it, but processes it only on the device and never sends it anywhere, which the store does not count as collecting it.

Tick all three certifications:

- I do not sell or transfer user data to third parties, outside of the approved use cases.
- I do not use or transfer user data for purposes that are unrelated to my item's single purpose.
- I do not use or transfer user data to determine creditworthiness or for lending purposes.

Privacy policy URL: `https://feed-sanity.com/privacy` (publish `PRIVACY.md` there).

## Package tab

Opt in to **Verified CRX uploads** with the public half of the CRX signing key (see `docs/release/setup.md`). After that the store rejects any upload not signed with that key, even from your own account.

## Distribution tab

- Visibility: Public. Use Unlisted for a soft launch, or a second item with trusted testers for a beta channel.
- Regions: all.

## Account section

- Turn on 2-Step Verification with a hardware security key for the publisher account.
- Add the release service account (see `docs/release/setup.md`). Only one service account can be linked per publisher.
