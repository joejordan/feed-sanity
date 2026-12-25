# Privacy Policy

**Feed Sanity does not collect, transmit, sell, or share any personal data.**

## What Feed Sanity reads

To filter and restyle a page, Feed Sanity reads what that page shows: post and comment text, author names, Gmail inbox rows (sender, subject, snippet and labels) and similar page content. It reads this in your browser, while the page is open, and keeps none of it.

To keep separate settings for each account you use on a site, Feed Sanity reads the site's own account ID from the page (for example Facebook's `c_user` cookie, or the `/mail/u/0` number in a Gmail address) and uses it only to name its local storage keys.

## What Feed Sanity stores

All settings, filter rules, saved themes (`My Themes`), Stats for Nerds counters, and read-post state are stored **exclusively on your own device** using the browser's local extension storage (`browser.storage.local` / `chrome.storage.local`, or your userscript manager's local storage). Read-post state is a list of post IDs and the time you marked each one, and it expires after the number of days you set.

- No external servers, analytics, telemetry, crash reporters, or remote config endpoints are contacted.
- No personal data leaves your browser.
- Exported backups (`.json`), themes (`.fstheme.json`), and Diagnostics reports are created locally only when you explicitly click Export or Copy.

## Diagnostics & Bug Reports

Diagnostics reports (`fs-diag-v2`) are generated **100% locally in your browser** only when you open **Settings → Diagnostics** and click **Copy report** or **Download JSON** (nothing is ever uploaded automatically, and the **Open GitHub issue** link never includes report data in its URL).

Every report applies a strict local privacy scrubber before you even preview or copy it:

- **Stripped automatically**: URLs, query parameters, email addresses, IP addresses, usernames/handles, long numeric/post IDs, custom keyword/filter lists (replaced with character/line counts), custom CSS bodies (replaced with byte length), and custom theme names.
- **Pinpoint Element forensics**: When you choose to pinpoint a broken element, Feed Sanity records only structural metadata (tag names, ARIA roles/states, allowlisted generic UI labels like `"sponsored"`, computed colors/contrast, CSS rules, and allowlisted ad-schema key names — **never** post text, messages, names, images, or link URLs).
- **Preview before sharing**: You can inspect the exact scrubbed report before copying or pasting it into GitHub.

## Network requests

Feed Sanity makes no network requests of its own except these, each of which starts with something you do:

- **Importing a theme from a URL.** When you paste an `https://` address and click Import, Feed Sanity downloads that one file. The request carries no cookies and goes only to public addresses, and the file is checked before anything in it is used.
- **Saving a video.** When you click Save on a Facebook, Instagram, or Truth Social video, Feed Sanity downloads the video file from that site's own media servers (including Rumble's CDN, `cdn.rumble.cloud`, for Truth Social), without cookies, and hands it to your browser's downloads.
- **A custom stylesheet.** If you type an `https://` stylesheet address under Appearance, the page loads that stylesheet like any other. Settings backups never set this address.
- **Links.** The website and support links open feed-sanity.com in a new tab when you click them. If you pick a donation amount in the Setup Guide, the link includes that amount. You pay on the website, so Feed Sanity never sees your payment details.

If you use the userscript, your userscript manager checks this project's GitHub Releases page for updates on its own schedule.

## Permissions

Feed Sanity requests only the minimal permissions required to run locally:

- **`storage`**: Saves your preferences, filter rules, and themes locally in your browser.
- **`scripting`** *(limited to the supported sites below and `feed-sanity.com`)*: Starts Feed Sanity in supported tabs that are already open when the extension installs, updates or reloads, or when you allow it on a new site, so you don't have to reload them. Once you allow an optional experimental site, it registers that site's packaged content scripts so they load on its pages. On Safari it also registers Feed Sanity's page-world scripts at `document_start`, because Safari does not support `world: "MAIN"` content scripts in `manifest.json`. It only runs files that ship with the extension.

Feed Sanity also runs a tiny read-only presence script on `feed-sanity.com` so the official website can detect that Feed Sanity is installed in your browser, show your installed version, and offer shortcuts to open Settings or the Setup Guide. It sends no data over the network and never reads page content on `feed-sanity.com`.

Feed Sanity only works on eight sites: Facebook (`facebook.com`), X (`x.com` and `twitter.com`), YouTube (`youtube.com`), Instagram (`www.instagram.com`), Reddit (`www.reddit.com`, `reddit.com` and `sh.reddit.com`), Gmail (`mail.google.com`), Hacker News (`news.ycombinator.com`), and Truth Social (`truthsocial.com`). It never asks for access to any other site.

On Chrome, Edge and Firefox, installing Feed Sanity gives it access to its core sites: Facebook, X, YouTube, Hacker News and Truth Social. The experimental sites (Instagram, Reddit and Gmail) start paused, and Feed Sanity asks for access to one only when you turn it on under **Sites**. If you say no, the site stays off. You can take access away again in your browser's extension settings, and Feed Sanity stops loading on that site. On Safari, Safari asks you to allow each site.

A paused experimental site gets no filtering, theming or other page changes until you turn it on.

## Contact

Questions or privacy concerns can be filed in the project issue tracker:
<https://github.com/joejordan/feed-sanity/issues>

Security problems should be reported privately as described in [SECURITY.md](SECURITY.md).
