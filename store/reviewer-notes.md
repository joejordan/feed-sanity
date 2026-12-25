# Notes for store reviewers

The master copy of what we tell reviewers. Each store's notes field gets a trimmed version: `firefox/amo-metadata.json` for Firefox, `edge.md` for Edge, `app-store.md` for Apple. Update this file first when the extension changes, and keep every statement checkable against the code.

## What Feed Sanity does

Feed Sanity tidies and restyles feeds on Facebook, X, YouTube, Hacker News, Truth Social, Instagram, Reddit and Gmail. It hides posts and page parts the user picks (ads, suggested posts, keyword matches), adds video controls, and applies color themes. Everything runs in the browser. It has no server, no account and no analytics.

Instagram, Reddit and Gmail are experimental and start paused. Turn them on under Options → Sites → Show experimental sites. On Chrome, Edge and Firefox their hosts are optional permissions, so turning one on makes the browser ask for that site's access.

## How to test

1. Install the package and sign in to facebook.com or x.com with any account. Feed Sanity does not need its own account, and we do not provide site credentials.
2. Open the home feed. Suggested posts are hidden by default, and each post gets a read button in its header.
3. Click the toolbar button for quick controls: starter modes, per-site switches, themes.
4. To test without an account, open news.ycombinator.com and use the same toolbar button. Job posts are hidden by default there.
5. Click Settings in that popup for all options, filters, themes and Diagnostics.
6. To try an experimental site, open Sites in Settings, turn on Show experimental sites and click Enable next to Reddit. The browser asks for access to reddit.com; Reddit stays off if you decline.

## Permissions

- `storage`: settings, filter rules, saved themes and read-post IDs, in `storage.local` only.
- `scripting`: after install or update, and after the user grants an optional site, injects the packaged content scripts into supported tabs that are already open, so they work without a reload. Optional sites have no manifest `content_scripts`: once their hosts are granted, the background registers their packaged scripts with `scripting.registerContentScripts`, and unregisters them when access is removed. On Safari it also registers the packaged page-world scripts, because Safari does not support `world: "MAIN"` in the manifest. It injects only files from the package, never code strings.
- Install-time host access: `*.facebook.com`, `x.com`, `twitter.com`, `www.youtube.com`, `youtube.com`, `news.ycombinator.com`, `truthsocial.com` and `www.truthsocial.com`. The build also has access to `feed-sanity.com` and `www.feed-sanity.com`, where a small script tells our own website that the extension is installed.
- Optional host access (`optional_host_permissions` on Chrome and Edge, `optional_permissions` on Firefox): `www.instagram.com`, `www.reddit.com`, `reddit.com`, `sh.reddit.com` and `mail.google.com`, the experimental sites. Feed Sanity calls `permissions.request` for a site's hosts only when the user turns that site on in Settings or the toolbar popup. The Safari build lists every site's hosts in `host_permissions`, since Safari asks the user about each site anyway.
- The content scripts run only on the sites listed above. There is no `tabs`, `cookies`, `webRequest`, `downloads` or `<all_urls>` permission, and no `web_accessible_resources` or `externally_connectable`.

## Scripts in the page's main world

Facebook, X, YouTube, Instagram and Reddit each get a small page-world script, because the data Feed Sanity needs is only visible to the page's own JavaScript. These scripts answer a fixed list of named requests from the content script over a per-page random event channel. There is no generic call or eval path, and nothing they read leaves the device.

- Facebook: reads the video URL and the sponsored flag from React props of a post (for Save and the video scrubber, and to hide ads when the user turns that on). With "Stop automatic feed refreshes" on, it raises the time limits on three of Facebook's own feed modules so the feed stays put when you return to the tab, and restores them when turned off. The Home feed switcher sets the variables Facebook's own feed query uses.
- X: reads the promoted flag and tweet ID from React props. With "Hide ads" on (the default), it wraps `fetch` and `XMLHttpRequest` for the timeline GraphQL endpoints only (`HomeTimeline`, `HomeLatestTimeline`, `UserTweets`, `UserTweetsAndReplies`, `TweetDetail`, `SearchTimeline`, `ListLatestTweetsTimeline`) and removes promoted entries from those responses before X renders them. It does not read or change requests or headers, and it restores the original functions when turned off.
- Instagram: watches feed responses (`/graphql/query`, `/api/v1/feed|clips|media`) read-only, to note which posts are ads and where their videos are. It changes nothing.
- Reddit: reads promoted flags from the page's own JSON and custom elements.
- YouTube: reads ad flags and video details (title, channel, length, watched state) from the page's own card data, and runs a fixed set of player commands for the Watch player options. It does not touch requests.
- Hacker News, Truth Social and Gmail have no page-world script.

## No remote code

The extension runs only the JavaScript in the package: no `eval`, no `new Function`, no remote scripts.

- Themes (`.fstheme.json`) are JSON data. They are parsed against a schema, colors must be hex values, and font names are limited to a safe character set.
- Custom CSS in an imported theme is opt-in, capped at 16 KB, and stripped of `@import`, `url()`, `image-set()` and every other construct that can load an address.
- A theme can include a GLSL fragment shader. GLSL runs on the GPU through WebGL and cannot touch the page, the network or the extension. Importing one is opt-in and labeled "Includes GPU shader". The shader is validated first (16 KB cap, no preprocessor directives, no `while` loops, bounded `for` loops), and a frame-time watchdog switches to a plain gradient if it runs slowly.
- A user can type the address of their own stylesheet under Appearance. Only `https:` addresses load, and settings backups never set it.

## Network requests

The extension makes only these requests, each started by the user:

- Theme import from a URL: a GET with no cookies, to a public `https:` host only, with redirects refused, a 64 KB limit and a content-type check.
- Saving a Facebook, Instagram or Truth Social video: a GET with no cookies, to that site's own media servers only (for Truth Social, `truthsocial.com` and Rumble's CDN, `cdn.rumble.cloud`).
- Links to feed-sanity.com, opened in a new tab.

There is no analytics, telemetry or update check.

## Code and build

The Firefox linter reports nine `UNSAFE_VAR_ASSIGNMENT` warnings for `innerHTML` (one in each of the eight site content scripts and one in the shared UI/theme chunk `chunks/theme-*.js`). They all point at the same few lines of Preact's renderer, the branch that handles the `dangerouslySetInnerHTML` prop. Feed Sanity never passes that prop and never assigns `innerHTML` anywhere else, because Gmail enforces strict Trusted Types and would block it. All UI is built with Preact elements and DOM APIs.

The packages are built with WXT and Vite, which bundle and minify the code. The sources zip and `BUILD.md` give exact build steps (Node.js 26, pnpm 10.33.2, `pnpm install --frozen-lockfile`, then `pnpm zip`). The Chrome and Firefox packages rebuild byte-for-byte from those sources. Source: https://github.com/joejordan/feed-sanity (GPL-3.0-or-later).
