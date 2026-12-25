# Store listing text

Shared listing text for every store. Keep the same claims everywhere, and keep every claim true of the build that store gets (the Safari App Store build leaves out video downloads and the support link; see `app-store.md`).

## Rules the listings follow

- Name the sites only to say what Feed Sanity works with. Leave them out of the extension name, the subtitle, and keyword fields, and use no site logos or look-alike icons. Stores reject listings that read as if the extension came from the site, and they reject keyword lists.
- Screenshots may show the extension UI and live themes. Keep user names and faces out of screenshots, and use the Safari-clean screenshot set for the App Store (no support CTA or video download buttons).
- Describe ad hiding plainly ("hides sponsored posts") and do not promise to block every ad.
- No claims about other extensions, and no ratings, rankings, or "best" in the text.

## Name (11 chars; max 30 Apple / 75 CWS, Edge, AMO, Opera)

Feed Sanity

## Short description (118 chars; max 132 CWS & Edge / 150 Opera / 250 AMO)

Filter, tidy, and theme your social feeds and Gmail. Hide ads and clutter, control videos. Nothing leaves your device.

*(Manifest `description` is 97 chars: `Filter feeds, hide clutter, control video playback, and customize themes across supported sites.`)*

## App Store Subtitle (24 chars; max 30)

Tidy feeds & live themes

## Description

Feed Sanity puts you back in charge of your feeds. It works with Facebook, X, YouTube, Hacker News, and Truth Social, with experimental support for Instagram, Reddit, and Gmail.

Hide what you don't want to see. Sponsored posts, suggested items, Reels, Shorts, Stories bars, and sidebar clutter go away with one switch each. Start fast with three starter modes (Clean, Calm, Focus), mute a phrase or `@handle` in one line from the toolbar popup, or tune Content Shields and custom multi-condition rules to hide, highlight, or keep posts by text, author, domain, or age.

Keep your place. Mark posts as read, catch up from where you stopped, keep scrolled-past posts mounted, and stop Facebook from refreshing the feed when you return to the tab.

Control video playback. Feed Sanity adds a scrubber, click-to-pause, autoplay blocking, and playback speed controls across supported feeds and YouTube Watch pages.

Make it yours. Choose from 23 static Color Themes and 13 built-in Live Themes with animated backgrounds, surface finishes, and click effects. Tune colors, fonts, card spacing, or Calm motion mode, save your own themes, or import `.fstheme.json` themes shared by others.

Private by design. Feed Sanity has no account, no server, and no analytics. Your settings, filter rules, saved themes, and Stats for Nerds counters stay on your device. The code is open source under the GPL: https://github.com/joejordan/feed-sanity

The experimental sites (Instagram, Reddit, and Gmail) start switched off, and on Chrome, Edge, Firefox, and Opera Feed Sanity asks for access to one only when you turn it on.

Feed Sanity is an independent project. It is not affiliated with or endorsed by Meta, X Corp., Google, Y Combinator, Truth Social, or Reddit.

## Categories

- **Chrome Web Store**: Productivity (Workflow & Planning)
- **Firefox Add-ons (AMO)**: Social & Communication, Appearance
- **Microsoft Edge Add-ons**: Productivity
- **Apple App Store (Safari)**: Productivity
- **Opera Add-ons**: Productivity

## Store Graphic Assets

All store images are generated reproducibly by `node scripts/generate-store-assets.mjs` as 24-bit opaque PNGs (no alpha channel) and verified by `pnpm check:stores`:

| Asset | Dimensions | Stores |
| --- | --- | --- |
| `public/icon/icon-128.png` | 128×128 | Chrome Web Store, Firefox AMO, Opera Add-ons |
| `store/assets/edge-logo-300x300.png` | 300×300 | Microsoft Edge Add-ons |
| `assets/safari/macos-app-icon-1024.png` | 1024×1024 | Apple App Store (macOS, baked into app bundle) |
| `store/assets/promo-small-440x280.png` | 440×280 | Chrome Web Store, Microsoft Edge Add-ons |
| `store/assets/promo-marquee-1400x560.png` | 1400×560 | Chrome Web Store, Microsoft Edge Add-ons |
| `store/assets/screenshots/01-quick-control-center.png` | 1280×800 | Chrome, Firefox, Edge, Opera |
| `store/assets/screenshots/01-quick-control-center-safari.png` | 1280×800 | Apple App Store (omits support CTA for Guideline 3.1.1) |
| `store/assets/screenshots/02-live-themes-studio.png` | 1280×800 | All 5 stores |
| `store/assets/screenshots/03-live-scenery-themes.png` | 1280×800 | All 5 stores |
| `store/assets/screenshots/04-filtering-content-shields.png` | 1280×800 | All 5 stores |
| `store/assets/screenshots/05-stats-for-nerds.png` | 1280×800 | All 5 stores |

## Per-Store Submission Guides

- [chrome-web-store.md](chrome-web-store.md) — Chrome Web Store (Chrome, Brave, Vivaldi, Arc, Opera)
- [firefox.md](firefox.md) & [firefox/amo-metadata.json](firefox/amo-metadata.json) — Firefox Add-ons (Desktop & Android)
- [edge.md](edge.md) — Microsoft Edge Add-ons
- [app-store.md](app-store.md) — Apple App Store (Safari for macOS)
- [opera.md](opera.md) — Opera Add-ons (manual submission)
- [reviewer-notes.md](reviewer-notes.md) — Master reviewer notes
