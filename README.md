<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/github-readme-hero-dark.svg">
  <img alt="Feed Sanity: Your feed, minus the noise." src="docs/assets/github-readme-hero-light.svg">
</picture>

# Feed Sanity

A multi-site browser extension and userscript for filtering, tidying, and theming **Facebook**, **X (Twitter)**, **YouTube**, **Hacker News**, and **Truth Social**. Support for **Instagram**, **Reddit**, and **Gmail** is experimental and starts switched off.

It is built on a site-adapter platform that produces a Firefox MV2 extension, a Chrome MV3 extension, a Safari MV3 extension, and a single-file userscript for Greasemonkey, Tampermonkey, and Violentmonkey.

## What's built

### Multi-site filtering, feeds, and video tools

- **Quick Control Center**: Clicking the toolbar icon (or opening the userscript overlay) opens a compact site-aware control center with one-click Starter Modes (`Default`, `Clean`, `Focus`, `Minimal`), per-site feature toggles, Quick Mute, quick theme swatches, `My Themes` switching, polarity flip, and `Apply to all sites`. Every change applies immediately with an Undo toast.
- **Cross-site Filter Rules**: Build keyword, author, domain, or selector filters to hide, highlight, or tag posts and threads across supported sites, with live hit counts and zero-reload updates.
- **Facebook**:
  - Post detection, post filters (hide, keep visible, add CSS, add class, replace text, optional hidden-post notes), Read posts (with Shift+Click batch marking, Undo, and a floating read bar), and a custom stylesheet URL.
  - Hide suggested posts and ads (detected via Facebook's page-world React data rather than text heuristics), Hide Reels bar and Hide Stories bar across all feeds, Home feed switcher (Home, Friends, Favorites, Groups, Pages, Most recent), stop automatic feed refreshes and stale-session redirects, video scrubber, click-to-pause, video download, and story playback improvements.
- **X (Twitter)**: Default to Following feed, hide clutter (Grok, Premium upsells, sidebar widgets, Who to follow), feed filters, video scrubber/controls, and customizable playback speed.
- **YouTube**: Hide feed ads, Mixes, watched videos, Shorts, and AI clutter, plus Watch player and Live Chat controls.
- **Hacker News**: Filter stories by keyword, domain, author, points, comments, or age, hide job posts and downvoted comments, collapse deep replies, mark the original poster's comments, and hide clutter.
- **Truth Social**: Hide ads, Truth+ promos, and sidebar clutter, filter posts and replies (media-only, emoji spam, tag spam), pick the default Home tab and reply sort, and add video controls and video download.
- **Instagram** (experimental): Default to Following feed, hide clutter (Reels/Explore/Threads upsells, suggestions), feed filters, video controls, and video download.
- **Reddit** (experimental): Hide clutter (promoted items, sidebar noise, app prompts), feed filters, and video controls.
- **Gmail** (experimental): Hide clutter (sidebar/banner distractions, promotions noise) and thread filters. Strict Trusted Types CSP compliance throughout.
- **Diagnostics**: Inspect active features, error counts, post tracking, selector health, and copy a sanitized report with no personal data.

### Unified 3-tier theming system (`ThemeDocumentV1`)

Every supported site shares a single theming engine backed by canonical `.fstheme.json` (`ThemeDocumentV1`) documents and CSS Cascade Layers (`@layer fs-user, fs-reveal-shell, fs-healer, fs-finish, fs-reveal, fs-mapping, fs-adaptive`):

- **My Themes & Cross-Site Sync**: Save customized or imported themes to a personal library, rename/export/delete entries, and broadcast any theme across every site with **Apply to all sites**.
- **Live Themes & Color Themes**: Curated full-scene Live Themes (led by two Tier 3 WebGL flagships: **Luminous Tide**, a moonlit shoreline whose surf glows wherever the pointer, a click, or scrolling disturbs it, with the moon in its real phase and an optional sky that follows your clock, and **Event Horizon** with *Black Hole*, *Quasar Jet*, and *Solar Eclipse* modes; **Rainforest Canopy**, a jungle clearing framed by monstera, palm, and banana leaves where sunbeams filter through swaying foliage and pollen or fireflies drift from dawn to moonlit night; **Coral Lagoon**, a sunlit aerial island cove with crystal turquoise water, refracted Voronoi-style caustics, lacy swash foam, glistening wet sand, swaying coconut palm shadows, submerged coral reef heads, and a gliding manta ray with its offset seabed shadow, modulated by the local clock and lunar spring/neap tide; **Deep Space**, a nebula sky with glowing gas clouds around a galaxy core, a planet's lit horizon, meteors, and stars that link into constellations near the pointer; **Christmas Eve**, a neighborhood on a snowy night drawn in layers that slide past one another as the pointer moves, where colored lights come on house by house, a tree stands in a front window, a train runs along the far ridge, cars pass on the road, windows go dark as it gets late by your clock, and a sleigh crosses the moon more often as the 25th gets closer; and **Sweet Shop**, a daylight sweet shop where lollipops and peppermints spin up as you scroll and a pile of gumballs falls, stacks, and can be shoved aside with the pointer; alongside *Phosphor Rain*, *Miami Coast*, *Prism Dream*, *Velvet Silk*, *Midnight Grid*, and *Blueprint Studio*) plus light and dark static Color Themes, 9 live palette token pickers, accent ribbon geometry controls (edge, thickness, angle), light/dark polarity flipping, typography presets & custom font stacks, and opt-in live hover preview.
- **Customize Effects**: Mix 12 built-in animated backdrop engines (including palette-adaptive `jungle-canopy` and `coral-shoreline`, the layered `snowy-lane` neighborhood with its train, passing cars, and snow that falls in front of the page, and the `penny-candy` sweet shop with its gumball pile), tunable surface finishes (`glass`, `gradient`, `neon`, pointer-tracked specular `prism`, top-lit `moonlit` with an accent underglow, sun-dappled `dappled`, Sea Glass `caustic`, icing-dripped `glaze`, and snow-and-icicle `snowcap`), tunable click FX (`ripple`, `spark`, `matrix-burst`, `glow-pulse`, `supernova`, `tide`, `petals`, `seafoam`, `stardust`, `sprinkles`, `snowflakes`), motion pause, and automatic `prefers-reduced-motion` and background-tab throttling.
- **Tier 2 Declarative Scene Layers**: Compose multi-layer custom animated scenes (`gradient`, `grid`, `stars`, `rain`, `orbs`, `waves`, `scanlines`) directly inside a `.fstheme.json` file with zero custom code.
- **Tier 3 Opt-In GLSL Shaders**: Import `.fstheme.json` themes with custom WebGL fragment shaders featuring built-in GLSL helpers (`rot2`, `gauss`, `fbm`, `hsv2rgb`), 4-slot overlapping click shockwaves (`u_clicks[4]`), time-of-day (`u_dayPhase`), lunar phase (`u_moonPhase`), pointer velocity (`u_pointerVel`), enum/number/color/boolean tuners, and explicit user trust gating before execution.
- **Adaptive Compiler & WCAG Auto-Healer**: Automatically maps host stylesheets, handles SPA dark/light polarity flips and Shadow DOM sheets, and runs on-demand WCAG contrast and layout audits.

For what is planned after the initial release (including site layout presets and a broader theme creator platform), see [docs/ideas/custom-layouts-and-open-theme-platform.md](docs/ideas/custom-layouts-and-open-theme-platform.md). For full history and details, see [docs/release-notes.md](docs/release-notes.md). Notes from live checks of Facebook's pages are in [docs/facebook-notes.md](docs/facebook-notes.md).

## Layout

| Path                             | What lives there                                                                                                                        |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `src/entrypoints/`               | Browser entrypoints: per-site `*.content.ts` & `*-page-world.content.ts`, Safari unlisted page-world scripts, `background.ts`, and `popup/`. |
| `src/core/`                      | Site-agnostic framework: feature registry, options store, `PageWatcher`, `DomEnvironment`, filter engine, `theming/`, `theme-effects/`. |
| `src/sites/`                     | Per-site adapters (`facebook`, `x`, `youtube`, `hackernews`, `truthsocial`, `instagram`, `reddit`, `gmail`) with each site's `theme-mapping.ts` and site-specific features.     |
| `src/facebook/`                  | Facebook DOM layer: locators, post detection, and React bridge readers.                                                                 |
| `src/features/<name>/`           | Shared and Facebook features (`post-filters`, `read-posts`, `home-feed`, `video-*`, `display-notice`, `custom-stylesheet`), with tests. |
| `src/ui/`                        | Preact-backed Shadow DOM UI: primitives, Options dialog, `appearance/` studio, `popup/` Quick Control Center, filter rule editor.       |
| `src/diagnostics/`               | Diagnostics panel and sanitized bug-report exporter.                                                                                    |
| `src/platform/`                  | Extension vs. userscript implementations of storage, messaging, badges, and downloads.                                                  |
| `e2e/`                           | Playwright end-to-end tests running the built Chrome extension and userscript against site fixtures.                                    |

## Getting started

Developed with Node 26 and pnpm 10.

```sh
pnpm install
pnpm dev                  # run in Firefox and reload on change
pnpm dev:chrome           # run in Chrome and reload on change
pnpm dev:safari           # rebuild the Safari MV3 extension on change
pnpm check                # typecheck, lint, and unit tests
pnpm build                # builds .output/firefox-mv2, .output/chrome-mv3, .output/safari-mv3, and .output/userscript
pnpm build:safari-xcode   # wrap and build the Safari Xcode app at .output/safari-xcode (macOS)
pnpm zip                  # packages release zips (including Firefox AMO sources zip)
pnpm test:e2e             # build Chrome extension + userscript and run Playwright E2E suite
pnpm test:firefox         # run Firefox MV2 WebDriver BiDi smoke test against .output/firefox-mv2
pnpm test:safari:manifest # verify Safari MV3 manifest, unlisted MAIN-world scripts, and zero bleed
```

For reproducible release builds (including Firefox AMO review steps and Safari Xcode builds), see [BUILD.md](BUILD.md). For data handling and permissions, see [PRIVACY.md](PRIVACY.md). To check that a downloaded package is genuine, see [docs/verifying-downloads.md](docs/verifying-downloads.md), and to report a security problem, see [SECURITY.md](SECURITY.md). The release pipeline and store setup are described in [docs/release/setup.md](docs/release/setup.md).

To load the unpacked Chrome extension locally, open `chrome://extensions`, enable Developer Mode, and load `.output/chrome-mv3`. On macOS Safari 18.4+, you can load `.output/safari-mv3` temporarily via **Develop → Add Temporary Extension...**, or run `pnpm build:safari-xcode -- --open` to build and open the signed Safari app wrapper. After rebuilding, reload the extension and refresh open tabs.

## Adding a feature

Create `src/features/<name>/index.ts` (or `src/sites/<site>/features/<name>.ts` for a site-specific feature):

```ts
import { defineFeature } from '../../facebook/feature';

export default defineFeature({
  id: 'my_feature',
  options: {
    my_feature_enabled: {
      section: 'General',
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

## UI & Trusted Types

The UI is written against React's types and aliased to [Preact](https://preactjs.com) (`preact/compat`) in both builds and tests (`@testing-library/preact`). Every on-page UI mounts inside its own Shadow DOM via `mount()` in `src/ui/mount.tsx` so host CSS never bleeds in and keystrokes never trigger site shortcuts.

All code follows strict **Trusted Types** compliance (required by Gmail's CSP): `innerHTML`, `outerHTML`, `insertAdjacentHTML`, and `dangerouslySetInnerHTML` are never used.

## Code style & commits

- **Biome** formats and lints the codebase (`pnpm format`, `pnpm lint`): 2-space indent, single quotes, semicolons, 100-column lines, kebab-case file names.
- **Conventional Commits** are enforced via `commitlint` (body lines `<= 100` characters).

## License

Feed Sanity is free software, licensed under the GNU General Public License, version 3 or (at your option) any later version (`GPL-3.0-or-later`). See [LICENSE](LICENSE).
