# App Store (Safari) answers

The Mac app is a small container whose only job is to install the Safari extension. `scripts/build-safari-xcode.mjs --upload` builds and uploads it; the release workflow's `safari` job runs that on a macOS runner.

## Review risks

Apple reviews the extension's features as part of the app, under the App Review Guidelines.

| Guideline | What in Feed Sanity it touches | How it is handled |
|---|---|---|
| 5.2.3, audio and video downloading | Save buttons on Facebook, Instagram and Truth Social videos and on stories | Left out of the Safari build (`APP_STORE_BUILD` in `src/platform/store-policy.ts`) |
| 3.1.1, payments | "Keep Feed Sanity Alive" opens the feed-sanity.com support page | Button left out of the Safari build the same way |
| 5.2.1, intellectual property | Theme names that echoed other works; site names in the app name or keywords | Themes renamed (Phosphor Rain, Miami Coast, Midnight Grid). Keep site names out of the app name and keywords, and say "works with Facebook, X, ..." only in the description |
| 2.1, completeness | Reviewers need to see the extension work | Put the review notes below in App Review Information |

## App Review Information: notes

> Feed Sanity is a Safari web extension. The app only shows how to turn the extension on: Safari > Settings > Extensions > Feed Sanity, then allow it on the supported sites when Safari asks.
>
> To see it work without an account, open news.ycombinator.com and pick a theme from the toolbar button. Or sign in to facebook.com or x.com in Safari with any account and open the home feed. Suggested posts are hidden, posts get a read button, and the toolbar button opens quick controls and themes. Instagram, Reddit and Gmail start paused (Settings > Sites > Show experimental sites). Feed Sanity has no account of its own, so no demo login is needed for the app; it works with any account on those sites.
>
> Everything runs on the device. Feed Sanity has no server and collects no data. Its only network requests start with the user: importing a theme from a URL, and opening feed-sanity.com.

## App Privacy

- Data collection: **Data Not Collected**.
- Privacy policy URL: `https://feed-sanity.com/privacy`.

## App information

- Category: Productivity.
- Platforms: macOS first. The same bundle ID can later carry an iOS and iPadOS app as a universal purchase (`--all-platforms`).
- Bundle ID and SKU: permanent once the app record exists. See `docs/release/setup.md`.
- Export compliance: the app uses no encryption beyond what Apple's operating systems provide, so set `ITSAppUsesNonExemptEncryption` to NO.
