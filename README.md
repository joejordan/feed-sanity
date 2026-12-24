<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/github-readme-hero-dark.svg">
    <img alt="Feed Sanity: Your feed, minus the noise." src="docs/assets/github-readme-hero-light.svg">
  </picture>
</p>

<p align="center">
  <strong>Clean up noisy feeds, control video playback, and restyle your sites from one local-only extension.</strong>
</p>

<p align="center">
  <a href="https://feed-sanity.com">Website</a> ·
  <a href="#supported-sites">Supported sites</a> ·
  <a href="#filtering-and-content-shields">Filtering</a> ·
  <a href="#themes-and-appearance-studio">Live Themes</a> ·
  <a href="#stats-for-nerds-and-diagnostics">Stats for Nerds</a> ·
  <a href="#browsers-and-local-setup">Install</a> ·
  <a href="PRIVACY.md">Privacy</a> ·
  <a href="#for-developers">Developers</a>
</p>

Feed Sanity is an open-source browser extension and userscript for **Facebook**, **X (Twitter)**, **YouTube**, **Hacker News**, and **Truth Social**, with opt-in experimental support for **Instagram**, **Reddit**, and **Gmail**.

It removes ads, algorithmic suggestions, Reels, Shorts, and sidebar distractions, adds better video and reading controls, and lets you restyle every supported site with static palettes or live animated themes. Everything runs locally in your browser, with no account, no remote server, and no analytics.

## One toolbar menu for every site

Clicking the Feed Sanity toolbar icon (or opening the floating overlay in the userscript) opens a compact, site-aware **Quick Control Center**. Switch between three additive starter modes (**Clean**, **Calm**, **Focus**), flip per-site controls, mute a phrase or `@handle` in one line, or swap themes live with an instant Undo toast.

On first install, a full-window **Setup Guide** walks you through choosing your sites, picking a starter mode, and previewing Color or Live Themes live. You can reopen it anytime from **Settings → Setup guide**, or open the full **Settings** page in its own window with `Ctrl K` search across every option.

<table>
  <tr>
    <td align="center" width="50%">
      <img src="docs/assets/screenshot-quick-control-facebook.png" alt="Feed Sanity Quick Control Center on Facebook" width="340">
      <br>
      <sub><b>Facebook</b>: Starter Modes, Home feed picker, Reels &amp; Stories, Read posts, Quick Mute, and live theme rail.</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/assets/screenshot-quick-control-hackernews.png" alt="Feed Sanity Quick Control Center on Hacker News" width="340">
      <br>
      <sub><b>Hacker News</b>: Default front page, reply depth folding, downvoted comments, score/karma toggles, and theme switcher.</sub>
    </td>
  </tr>
</table>

- **Three starter modes**: **Clean** hides ads and suggested items while keeping each site's layout intact. **Calm** adds chronological/following defaults, removes Reels and Shorts, and turns on reply spam shields. **Focus** clears sidebars, Stories, comments, and autoplay.
- **One-line Quick Mute**: Type a keyword, comma-separated phrases, `@handle`, `@channel`, `#hashtag`, `r/subreddit`, `u/user`, or domain to mute matching posts with a reversible peek note.
- **Instant apply and Undo**: Every toggle, filter, and theme takes effect without reloading the page.

## Supported sites

Five core sites are enabled by default. Three experimental sites start switched off and request browser host access only when you turn them on under **Settings → Sites** (on Chrome, Edge, Firefox, and Opera; Safari asks per site).

| Site | Status | Highlights |
| --- | --- | --- |
| **Facebook** | Core | Hide feed &amp; right-rail ads (via React data) and suggested posts, hide Reels &amp; Stories bars, Home feed switcher + restored post composer, Read posts (Shift+Click batch mark &amp; floating bar), keep scrolled-past posts mounted, stop auto-refresh, Content Shields, custom rules, video scrubber, click-to-pause, stop autoplay, and video/story downloads*. |
| **X (Twitter)** | Core | Default to Following, strip Promoted posts before render, hide suggested topics, Grok, X Premium, Explore, and right sidebar, Content Shields for posts &amp; replies, custom rules, video scrubber, stop autoplay, and custom playback speed stepper. |
| **YouTube** | Core | Default Home to Subscriptions, hide feed &amp; banner ads, auto-mute &amp; dim video ads, hide Shorts &amp; redirect `/shorts/` to Watch, auto-skip Shorts ads, hide Mixes, watched videos, AI Ask, merch, sidebar, comments, and Live Chat; Watch controls (speed up to 4x, quality up to 4K, Theater mode, disable Up Next); Live Chat &amp; comment filters. |
| **Hacker News** | Core | Filter stories by keyword, domain, author, points, comments, or age; hide YC jobs, Ask HN, and Show HN from mixed lists; hide downvoted comments and fold deep reply trees locally; `[OP]` badges; default front page; open external links in new tab; wide layout; hide scores, karma, votes, ranks, footer, or reply box; keyboard navigation (`j`/`k`/`o`/`c`/`x`). |
| **Truth Social** | Core | Hide ads, boosted posts, Truth+ &amp; Live TV promos, Ask Perplexity, avatar carousel, Trending Topics, Suggested Groups, sidebar, Messages dock, and sign-up nags; filter ReTruths, quotes, and group cross-posts; post &amp; reply Content Shields; default Home tab &amp; reply sort (`Newest`, `Oldest`, `Controversial`); `OP` badges; wide feed; keyboard navigation; video scrubber, stop autoplay, and MP4 downloads*. |
| **Instagram** | Experimental | Default to Following, hide sponsored &amp; suggested posts, remove Reels, Explore, and Threads nav tabs, post &amp; comment Content Shields, custom rules, video scrubber, click-to-pause, stop autoplay, and video downloads*. |
| **Reddit** | Experimental | Hide promoted &amp; recommended posts, app/signup promos, right sidebar, Recent Posts, and Games nav; post &amp; comment Content Shields (including GIF/meme/emoji replies); custom rules; video scrubber, click-to-pause, stop autoplay; full Shadow DOM theming. |
| **Gmail** | Experimental | Hide Promotions/Social inbox ads, Ask Gemini triggers, Chat &amp; Meet rail, right add-ons strip, and category tabs; custom thread rules (hide, highlight, dim, keep VIP senders); floating inbox filter dock; iframe theming; strict Trusted Types CSP compliance. |

<sub>* Video and story download buttons are left out of the Safari App Store build to comply with Apple App Review Guidelines.</sub>

## Filtering and Content Shields

Feed Sanity separates one-click noise blocking from fine-grained rules so you can start fast and tighten anything later:

<p align="center">
  <img src="docs/assets/screenshot-filtering-shields.png" alt="Feed Sanity Content Shields and Custom Filters in Settings" width="880">
</p>

- **Quick Shields**: Turn off ads, sponsored boosts, algorithmic suggestions, and site clutter with single switches. On Facebook, X, YouTube, Instagram, and Reddit, Feed Sanity reads page-world data directly, so ad detection keeps working when visible labels change.
- **Content Shields**: Choose a preset (**Clean**, **Anti-Spam**, **Text-First**) or tune individual shields separately for **Feed Posts** and **Replies / Comments**. Filter media-only or all-media items, external or all links, tag-only posts, `@mention` spam, emoji-only or high-emoji spam, short posts below a minimum word count, and per-scope muted word lists.
- **Custom Filter Rules**: Build visual multi-condition rules matching text, author, channel, domain, subreddit, hashtags, points, age, or selectors. Start from per-site **Recipes**, test rules live before saving, and choose actions: hide (silently or behind a collapsible note), keep visible (allowlist), highlight with CSS, replace text, or mark read.
- **Floating Filter Dock**: While you scroll a feed, comment thread, Gmail inbox, or YouTube Live Chat, a compact lower-right pill displays live hidden counts, lets you pause filtering temporarily, and exposes quick shield toggles.

## Themes and Appearance Studio

Every supported site shares one theming engine backed by `.fstheme.json` files and CSS Cascade Layers. Change colors, fonts, card spacing, or full animated scenes on a single site, or broadcast one look everywhere with **Apply to all sites**.

<p align="center">
  <img src="docs/assets/screenshot-appearance-studio.png" alt="Feed Sanity Appearance Studio showing all 13 built-in Live Themes" width="880">
</p>

### Built-in Live Themes

Feed Sanity includes **13 Live Themes** that pair color palettes with animated backgrounds, surface finishes, and click effects:

<table>
  <tr>
    <td align="center" width="50%">
      <img src="docs/assets/screenshot-scene-event-horizon.png" alt="Event Horizon WebGL gravitational black hole Live Theme" width="430">
      <br>
      <sub><b>Event Horizon</b> (WebGL shader): Gravitational black hole with Black Hole, Quasar Jet, and Solar Eclipse modes, Prism surfaces, and Supernova bursts.</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/assets/screenshot-scene-rainforest-canopy.png" alt="Rainforest Canopy Live Theme with sunbeams and foliage" width="430">
      <br>
      <sub><b>Rainforest Canopy</b>: Swaying monstera, palm, and fern canopy with leaf-traced sunbeams, fireflies, dappled cards, and dawn-to-night lighting.</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <img src="docs/assets/screenshot-scene-coral-lagoon.png" alt="Coral Lagoon Live Theme with turquoise water caustics and sandy shoreline" width="430">
      <br>
      <sub><b>Coral Lagoon</b>: Sunlit aerial island cove with underwater caustics, foaming surf, palm shadows, a gliding manta ray, real lunar tide, and Sea Glass cards.</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/assets/screenshot-scene-christmas-eve.png" alt="Christmas Eve Live Theme with snowy lit neighborhood" width="430">
      <br>
      <sub><b>Christmas Eve</b>: Layered snowy neighborhood with parallax depth, timed house lights, a passing train and cars, a sleigh over the moon, and Snowcap cards.</sub>
    </td>
  </tr>
</table>

The full lineup also includes **Luminous Tide** (Tier 3 WebGL moonlit shoreline with pointer-reactive bioluminescent surf and real lunar phase), **Sweet Shop** (spinning lollipops and an interactive gumball pile you can push with the pointer), **Deep Space** (generated nebula sky with pointer-linked constellations and meteors), **Phosphor Rain**, **Miami Coast**, **Prism Dream**, **Velvet Silk**, **Midnight Grid**, and **Blueprint Studio**.

### Full studio controls and authoring (`ThemeSpec` v2)

- **23 static Color Themes &amp; palette editor**: Dark and light presets without motion, 9 individual color token pickers, accent ribbon controls (edge, thickness, angle), dark/light polarity flip, and opt-in hover preview.
- **Mix-and-match effects**: Combine **12 animated backdrop engines**, **9 surface finishes** (`Glass`, `Gradient`, `Neon`, `Prism`, `Moonlit`, `Dappled`, `Sea Glass`, `Candy Glaze`, `Snowcap`) plus `Solid`, and **11 click effects** (`Ripple`, `Sparks`, `Glyphs`, `Glow`, `Supernova`, `Tide`, `Petals`, `Seafoam`, `Stardust`, `Sprinkles`, `Snowflakes`).
- **Motion comfort**: Switch Live FX between **Full** and **Calm** (turns click FX off, slows motion, and disables pointer reactivity), freeze scenes with Motion Pause, and rely on automatic `prefers-reduced-motion` and background-tab pausing.
- **Layout, typography &amp; My Themes**: Adjust cross-site density, card corner radius, avatar shape, max feed width, header style, and card borders; pick from 4 typography presets or a custom font stack; save, rename, export, or import `.fstheme.json` files (by file or HTTPS URL) in **My Themes**.
- **Adaptive compiler &amp; Theme Health**: Remaps host stylesheets across Shadow DOM and same-origin iframes, notices host Dark Mode conflicts on Facebook and X, and runs an on-demand WCAG contrast and layout audit with **Auto-Heal**.
- **Live Theme Workbench**: Build and live-preview custom `.fstheme.json` themes directly inside **Settings → Appearance → Live Theme Workbench (ThemeSpec v2)** across three tiers: Tier 1 pure CSS tokens and portable `@fs-*` selectors, Tier 2 coalesced Canvas 2D scenes and custom tuners, and Tier 3 multi-pass WebGL 2 ping-pong shaders with an explicit trust prompt before any shader runs. See [docs/themes.md](docs/themes.md) and [docs/schemas/fstheme.schema.json](docs/schemas/fstheme.schema.json).

## Stats for Nerds and Diagnostics

Feed Sanity tracks your cleanup totals locally so you can see how much noise each platform sends your way, and nothing leaves your browser.

<table>
  <tr>
    <td align="center" width="50%">
      <img src="docs/assets/screenshot-nerd-stats.png" alt="Stats for Nerds dashboard with rank progression, totals, and Platform Noise Leaderboard" width="430">
      <br>
      <sub><b>Stats for Nerds</b>: Lifetime hidden items, ads blocked, feed signal purity, XP &amp; ranks, and Platform Noise Leaderboard.</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/assets/screenshot-scroll-odometer.png" alt="Scroll-Odometer with absurd unit conversions and 14-Day Sanity EKG" width="430">
      <br>
      <sub><b>Scroll-Odometer &amp; 14-Day EKG</b>: Distance scrolled in miles/km or absurd units (bananas, raccoons, CVS receipts, Titanics), peak scroll speed, ad spacing, and daily activity.</sub>
    </td>
  </tr>
</table>

- **Stats for Nerds**: Includes evolving mastery trophies, a copyable thermal-printer **Nerd Receipt**, and per-site or full reset controls.
- **Diagnostics (`fs-diag-v2`)**: Inspect running features, error counts, and selector health under **Settings → Diagnostics**. Use **Pinpoint element** to inspect a leaked ad or misstyled box (with a 3-second delay for open menus), patch broken selectors live via locator overrides without waiting for a release, and export a locally scrubbed Markdown or JSON bug report that automatically strips URLs, handles, emails, post text, and custom mute lists.

## Privacy by design

Feed Sanity has no account system, no backend server, and no analytics. Your settings, filter rules, `My Themes`, read-post IDs, and Stats for Nerds stay in local browser storage.

Core sites request host permissions limited to those five domains, while experimental sites start disabled and ask for optional runtime access on Chrome, Edge, Firefox, and Opera only if you turn them on. Network requests happen only when you start one: importing a theme from an HTTPS URL, saving a video, configuring an HTTPS custom stylesheet, or opening `feed-sanity.com`. All code follows strict Trusted Types CSP rules, with zero use of `innerHTML`, `outerHTML`, `insertAdjacentHTML`, or `dangerouslySetInnerHTML`.

Read [PRIVACY.md](PRIVACY.md) for the full policy, [docs/verifying-downloads.md](docs/verifying-downloads.md) to verify release checksums, and [SECURITY.md](SECURITY.md) to report a security issue.

## Browsers and local setup

One TypeScript codebase builds four targets:

- **Chrome / Edge / Brave / Opera (Manifest V3)**: `.output/chrome-mv3`
- **Firefox (Manifest V2, desktop 140+ / Android 142+)**: `.output/firefox-mv2`
- **Safari (Manifest V3, Safari 17+ / macOS 14+ Xcode wrapper)**: `.output/safari-mv3` and `.output/safari-xcode`
- **Userscript (Tampermonkey, Violentmonkey, Greasemonkey)**: `.output/userscript/feed-sanity.user.js`

To build and load the unpacked extension locally (requires Node 26 and pnpm 10):

```sh
pnpm install
pnpm build
```

- **Chrome / Chromium**: Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, and select `.output/chrome-mv3`.
- **Firefox**: Open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on...**, and select `.output/firefox-mv2/manifest.json` (or run `pnpm dev` for live reload).
- **Safari (Safari 18.4+)**: Load `.output/safari-mv3` via **Develop → Add Temporary Extension...**, or run `pnpm build:safari-xcode -- --open` (macOS 14+ / Safari 17+) to build and open the signed Safari app wrapper.
- **Userscript**: Install `.output/userscript/feed-sanity.user.js` in your userscript manager.

After rebuilding, reload the unpacked extension and refresh open tabs. For reproducible release builds, store packaging, and Safari Xcode options, see [BUILD.md](BUILD.md).

## For developers

### Project layout

| Path | What lives there |
| --- | --- |
| `src/entrypoints/` | Browser entrypoints: per-site `*.content.ts` &amp; `*-page-world.content.ts`, Safari unlisted page-world scripts, `background.ts`, `popup/`, `options/`, `onboarding/`, and `website-detector.content.ts`. |
| `src/core/` | Site-agnostic platform: feature registry, options store, `PageWatcher`, `DomEnvironment`, filter engine, `theming/`, `theme-effects/`, `theme-engine/` (`ThemeSpec` v2), and `nerd-stats/`. |
| `src/sites/` | Per-site adapters (`facebook`, `x`, `youtube`, `hackernews`, `truthsocial`, `instagram`, `reddit`, `gmail`) with each site's `theme-mapping.ts`, content shields, filter schema, and features. |
| `src/facebook/` | Facebook DOM layer: fallback locators, post detection, read history, and React page-world bridge readers. |
| `src/features/` | Shared filter/media/dock primitives (`shared/`) and Facebook features (`post-filters`, `read-posts`, `home-feed`, `keep-feed-posts`, `stop-feed-refresh`, `video-*`, `custom-stylesheet`). |
| `src/ui/` | Preact-backed Shadow DOM UI: primitives, Options dialog, `appearance/` studio, `popup/` Quick Control Center, `onboarding/` Setup Guide, `filters/` Content Shields &amp; rule editor, and `nerd-stats/`. |
| `src/diagnostics/` | Diagnostics v2 telemetry collector, privacy scrubber, Pinpoint Element forensics, locator override editor, and triage logic. |
| `src/data/` | Backup &amp; Reset JSON export/import and per-site data cleanup. |
| `src/platform/` | Extension vs. userscript implementations of storage, messaging, optional site permissions, badges, downloads, and store policy. |
| `e2e/` | Playwright end-to-end tests running the built Chrome extension and userscript against local site fixtures, plus Firefox BiDi and Safari smoke runners. |

### Commands

```sh
pnpm dev                   # run in Firefox and reload on change
pnpm dev:chrome            # run in Chrome and reload on change
pnpm dev:safari            # rebuild the Safari MV3 extension on change
pnpm dev:safari:app        # watch src/ and incrementally sync the Safari Xcode app (macOS)
pnpm check                 # typecheck, Biome lint, and Vitest unit tests
pnpm format                # format and auto-fix with Biome
pnpm build                 # build Firefox MV2, Chrome MV3, Safari MV3, and userscript
pnpm build:safari-xcode    # wrap and build the Safari Xcode app at .output/safari-xcode (macOS)
pnpm zip                   # package browser zips (including Firefox AMO sources zip)
pnpm test:e2e              # build Chrome extension + userscript and run Playwright E2E suite
pnpm test:firefox          # run Firefox MV2 WebDriver BiDi smoke test
pnpm test:safari:manifest  # verify Safari MV3 manifest and unlisted MAIN-world scripts
pnpm check:stores          # verify built packages, manifests, and store assets across all stores
pnpm generate:store-assets # generate 24-bit opaque store screenshots and promo tiles
pnpm diag:inspect          # inspect a pasted/saved fs-diag-v2 JSON report from the CLI
```

### Adding a feature

Create `src/features/<name>/index.ts` (or `src/sites/<site>/features/<name>.ts` for a site-specific feature):

```ts
import { defineFeature } from '../../facebook/feature';

export default defineFeature({
  id: 'my_feature',
  options: {
    my_feature_enabled: {
      section: 'Feed & Reading',
      title: 'My feature',
      description: 'What it does.',
      default: false,
    },
  },
  setup({ options, log, page }) {
    options.watch('my_feature_enabled', (enabled) => {
      log.debug('enabled:', enabled);
    });
    page.posts.onAdd((post) => {
      log.debug('post', post.number, post.id, post.element);
    });
  },
});
```

Register it in `src/features/index.ts` or the site's adapter. A feature that throws during setup is isolated, logged, and marked failed without stopping other features.

### UI, Trusted Types, and CSS Cascade Layers

- **UI**: Written against React's types and aliased to [Preact](https://preactjs.com) (`preact/compat`) in builds and tests (`@testing-library/preact`). Every on-page UI mounts inside its own Shadow DOM via `mount()` in `src/ui/mount.tsx` so host CSS never bleeds in and keystrokes never trigger site shortcuts.
- **Trusted Types**: `innerHTML`, `outerHTML`, `insertAdjacentHTML`, and `dangerouslySetInnerHTML` are never used anywhere in the codebase.
- **CSS Cascade Layers**: Every injected host and shadow theme sheet declares the exact layer order:
  `@layer fs-user, fs-reveal-shell, fs-healer, fs-finish, fs-reveal, fs-brand, fs-mapping, fs-adaptive;`

### Code style and docs

- **Biome** formats and lints the codebase (`pnpm format`, `pnpm lint`): 2-space indent, single quotes, semicolons, 100-column lines, kebab-case file names.
- **Conventional Commits** are enforced via `commitlint` (body lines `<= 100` characters).
- Additional docs: [Theme authoring guide (`ThemeSpec` v2)](docs/themes.md), [Build &amp; release guide](BUILD.md), [Release notes](docs/release-notes.md), [Release pipeline setup](docs/release/setup.md), [Facebook live-check notes](docs/facebook-notes.md), and [Post-release roadmap ideas](docs/ideas/custom-layouts-and-open-theme-platform.md).

## Disclaimer and license

Feed Sanity is an independent project and is not affiliated with or endorsed by Meta, X Corp., Google, Y Combinator, Truth Social, or Reddit.

Feed Sanity is free software, licensed under the GNU General Public License, version 3 or (at your option) any later version (`GPL-3.0-or-later`). See [LICENSE](LICENSE).
