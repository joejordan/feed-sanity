# App Store (Safari) answers

The Mac app is a small container whose only job is to install the Safari extension. `scripts/build-safari-xcode.mjs --upload` builds and uploads it; the release workflow's `safari` job runs that on a macOS runner.

## Review risks

Apple reviews the extension's features as part of the app, under the App Review Guidelines.

| Guideline | What in Feed Sanity it touches | How it is handled |
|---|---|---|
| 5.2.3, audio and video downloading | Save buttons on Facebook, Instagram, and Truth Social videos and on stories | Left out of the Safari build (`APP_STORE_BUILD` in `src/platform/store-policy.ts`) |
| 3.1.1, payments | "Keep Feed Sanity Alive" and the donation note on the Setup Guide's last step open the `feed-sanity.com` support page | Both left out of the Safari build the same way, and omitted from App Store screenshots |
| 5.2.1, intellectual property | Theme names that echoed other works; site names in the app name, subtitle, or keywords | Themes renamed (Phosphor Rain, Miami Coast, Midnight Grid). Keep site names out of the app name, subtitle, and keywords, and say "works with Facebook, X, ..." only in the description |
| 2.1, completeness | Reviewers need to see the extension work | Put the review notes below in App Review Information |

## App Store Connect listing fields

- **Name (max 30 chars)**: `Feed Sanity`
- **Subtitle (max 30 chars)**: `Tidy feeds & live themes`
- **Promotional Text (max 170 chars)**: `Take back your feeds. Hide ads, Reels, Shorts, and clutter, tune video playback, and restyle sites with Color or Live Themes — all locally with zero tracking.`
- **Keywords (max 100 chars, no site names/trademarks)**: `filter,focus,reader,calm,shield,mute,appearance,dark mode,video,scrubber,privacy,open source,clean`
- **Description**: paste from `listing.md` (note: do not mention video downloads in the Safari description — the shared description in `listing.md` already keeps video downloads out!)
- **Primary Category**: Productivity
- **Support URL**: `https://github.com/joejordan/feed-sanity/issues`
- **Marketing URL**: `https://feed-sanity.com`
- **Privacy Policy URL**: `https://feed-sanity.com/privacy`
- **Copyright**: `© 2026 Feed Sanity Contributors`

## Graphic assets (macOS App Store)

- **App Icon**: `assets/safari/macos-app-icon-1024.png` (embedded automatically by `scripts/build-safari-xcode.mjs`)
- **macOS Screenshots (1280×800, 16:10, 24-bit PNG, no alpha, Safari-clean)**:
  1. `store/assets/screenshots/01-quick-control-center-safari.png` *(uses the Safari build layout without the support link)*
  2. `store/assets/screenshots/02-live-themes-studio.png`
  3. `store/assets/screenshots/03-live-scenery-themes.png`
  4. `store/assets/screenshots/04-filtering-content-shields.png`
  5. `store/assets/screenshots/05-stats-for-nerds.png`

## App Review Information: notes

> Feed Sanity is a Safari web extension. The macOS container app only guides the user to turn the extension on: Safari > Settings > Extensions > Feed Sanity, then allow it on the supported sites when Safari asks.
>
> To see it work without an account, open news.ycombinator.com and pick a starter mode or theme from the toolbar button. Or sign in to facebook.com or x.com in Safari with any account and open the home feed. Suggested posts and sponsored units are hidden, posts get a read button, and the toolbar button opens quick controls and themes. Instagram, Reddit, and Gmail start paused (Settings > Sites > Show experimental sites). Feed Sanity has no account of its own, so no demo login is needed for the app; it works with any account on those sites.
>
> On feed-sanity.com (our official site), a small read-only script lets the page show that Feed Sanity is installed and open Settings or the Setup Guide; it sends no data over the network.
>
> Everything runs on the device. Feed Sanity has no server and collects no data. Its only network requests start with the user: importing a theme from an HTTPS URL, loading a user-entered HTTPS custom stylesheet, and opening feed-sanity.com. Video downloading and donation/support buttons are omitted from the App Store build.

## App Privacy

- **Data collection**: **Data Not Collected**.
- **Privacy policy URL**: `https://feed-sanity.com/privacy`.

## App information

- **Category**: Productivity (`LSApplicationCategoryType = public.app-category.productivity`, set automatically by `scripts/build-safari-xcode.mjs`).
- **Platforms**: macOS first (`MACOSX_DEPLOYMENT_TARGET = 14.0`, Safari 17+). The same bundle ID can later carry an iOS and iPadOS app as a universal purchase (`--all-platforms`, `IPHONEOS_DEPLOYMENT_TARGET = 17.0`).
- **Bundle ID and SKU**: `com.feed-sanity.Feed-Sanity` — permanent once the app record exists. See `docs/release/setup.md`.
- **Export compliance**: `ITSAppUsesNonExemptEncryption` is set to `NO` (`false`) automatically in `Info.plist` by `scripts/build-safari-xcode.mjs` (the app uses no encryption beyond what Apple's operating systems provide).
