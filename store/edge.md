# Microsoft Edge Add-ons answers

Edge takes the Chrome package (`feed-sanity-<version>-chrome.zip`) unchanged.

## Notes for certification

Paste this into **Notes for certification** on each submission. The full version is `reviewer-notes.md`.

> Feed Sanity tidies and restyles Facebook, X, YouTube, Hacker News, Truth Social, Instagram, Reddit and Gmail in the browser. It has no server, account or analytics. To test, open news.ycombinator.com (no account needed), or sign in to facebook.com or x.com with any account and open the home feed; the toolbar button opens quick controls. Instagram, Reddit and Gmail start paused (Options > Sites > Show experimental sites).
>
> Permissions: storage (settings and filters in local storage only); scripting (injects the packaged content scripts into already-open supported tabs after install, and registers them for an optional site once the user allows it; packaged files only). Host access at install covers facebook.com, x.com, twitter.com, youtube.com, news.ycombinator.com and truthsocial.com. Instagram, Reddit and Gmail are optional host permissions, requested only when the user turns that site on.
>
> The page-world scripts read video URLs and ad flags from the sites' own page data and, on X, remove promoted entries from timeline responses. On YouTube they also run fixed player commands. Hacker News, Truth Social and Gmail have none. They answer fixed named requests only, with no eval. Themes are JSON data; imported CSS cannot load addresses; optional GLSL shaders run on the GPU. The only network requests are user-started: importing a theme from a URL and saving a Facebook, Instagram or Truth Social video, both without cookies. Source and build steps: https://github.com/joejordan/feed-sanity

## Properties

- Category: Productivity.
- Privacy policy URL: `https://feed-sanity.com/privacy`.
- Website: `https://feed-sanity.com`.
- Support contact: `https://github.com/joejordan/feed-sanity/issues`.

## Account

- Turn on multifactor authentication for the Partner Center account.
- The Publish API key expires 72 days after it is created. The `Store credential reminders` workflow opens an issue two weeks before that if the `EDGE_API_KEY_CREATED` repository variable holds the creation date.
