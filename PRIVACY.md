# Privacy Policy

**Feed Sanity does not collect, transmit, sell, or share any personal data.**

## What Feed Sanity reads

To filter and restyle a page, Feed Sanity reads what that page shows: post and comment text, author names, Gmail inbox rows (sender, subject, snippet and labels) and similar page content. It reads this in your browser, while the page is open, and keeps none of it.

To keep separate settings for each account you use on a site, Feed Sanity reads the site's own account ID from the page (for example Facebook's `c_user` cookie, or the `/mail/u/0` number in a Gmail address) and uses it only to name its local storage keys.

## What Feed Sanity stores

All settings, filter rules, saved themes (`My Themes`), and read-post state are stored **exclusively on your own device** using the browser's local extension storage (`browser.storage.local` / `chrome.storage.local`, or your userscript manager's local storage). Read-post state is a list of post IDs and the time you marked each one, and it expires after the number of days you set.

- No external servers, analytics, telemetry, crash reporters, or remote config endpoints are contacted.
- No personal data leaves your browser.
- Exported backups (`.json`), themes (`.fstheme.json`), and Diagnostics reports are created locally only when you explicitly click Export or Copy, and Diagnostics reports automatically scrub URLs, handles, and numeric IDs.

## Network requests

Feed Sanity makes no network requests of its own except these, each of which starts with something you do:

- **Importing a theme from a URL.** When you paste an `https://` address and click Import, Feed Sanity downloads that one file. The request carries no cookies and goes only to public addresses, and the file is checked before anything in it is used.
- **Saving a video.** When you click Save on a Facebook or Instagram video, Feed Sanity downloads the video file from that site's own servers, without cookies, and hands it to your browser's downloads.
- **A custom stylesheet.** If you type an `https://` stylesheet address under Appearance, the page loads that stylesheet like any other. Settings backups never set this address.
- **Links.** The website and support links open feed-sanity.com in a new tab when you click them.

If you use the userscript, your userscript manager checks this project's GitHub Releases page for updates on its own schedule.

## Permissions

Feed Sanity requests only the minimal permissions required to run locally:

- **`storage`**: Saves your preferences, filter rules, and themes locally in your browser.
- **`scripting`** *(limited to the supported sites below)*: Starts Feed Sanity in supported tabs that are already open when the extension installs, updates or reloads, or when you allow it on a new site, so you don't have to reload them. Once you allow Instagram, Reddit or Gmail, it registers that site's packaged content scripts so they load on its pages. On Safari it also registers Feed Sanity's page-world scripts at `document_start`, because Safari does not support `world: "MAIN"` content scripts in `manifest.json`. It only runs files that ship with the extension.

Feed Sanity only works on five sites: Facebook (`facebook.com`), X (`x.com` and `twitter.com`), Instagram (`www.instagram.com`), Reddit (`www.reddit.com`, `reddit.com` and `sh.reddit.com`) and Gmail (`mail.google.com`). It never asks for access to any other site.

On Chrome, Edge and Firefox, installing Feed Sanity gives it access to Facebook and X only. Instagram, Reddit and Gmail are experimental sites that start paused, and their access is optional: your browser asks you for it when you turn one of them on under **Sites → Show experimental sites**. If you say no, the site stays off. You can take access away again in your browser's extension settings, and Feed Sanity stops loading on that site. On Safari, Safari asks you to allow each site.

A paused experimental site gets no filtering, theming or other page changes until you turn it on.

## Contact

Questions or privacy concerns can be filed in the project issue tracker:
<https://github.com/joejordan/feed-sanity/issues>

Security problems should be reported privately as described in [SECURITY.md](SECURITY.md).
