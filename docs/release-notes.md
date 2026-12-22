# Release notes

Feed Sanity is a multi-site extension and userscript for **Facebook**, **X (Twitter)**, **YouTube**, **Hacker News**, and **Truth Social**, with experimental support for **Instagram**, **Reddit**, and **Gmail**.

Nothing has been published to stores yet. The version in `package.json` is `1.0.0`, and this document reflects `master` as of 2026-11-27.

## Summary

- **Eight sites on one architecture**: Facebook, X, YouTube, Hacker News, and Truth Social are on by default; Instagram, Reddit, and Gmail are experimental and start switched off. All are built from one TypeScript codebase into a Firefox MV2 extension, a Chrome MV3 extension, a Safari MV3 extension, and a single-file userscript.
- **Quick Control Center & Standalone Settings**: Toolbar popup (and draggable userscript overlay) with Starter Modes (`Default`, `Clean`, `Focus`, `Minimal`), per-site toggles, Quick Mute, quick theme swatches, `My Themes` strip, polarity toggle, `Apply to all sites`, and instant-apply Undo toasts, synced live with the full-window standalone Settings page.
- **Unified 3-tier theming (`ThemeDocumentV1`)**: Canonical `.fstheme.json` theme documents (file or HTTPS URL import) powering `My Themes`, curated `Live Themes`, static `Color Themes`, 10 animated backdrop engines, surface finishes, click FX, Tier 2 declarative multi-layer scenes, Tier 3 opt-in sandboxed GLSL fragment shaders, an adaptive CSSOM compiler, and an on-demand WCAG contrast/layout auto-healer.
- **Facebook**: Post detection, post filters (hide, keep, style, replace text, mark read, with optional notes in place of hidden posts), hide suggested posts and ads, Hide Reels bar and Hide Stories bar across all feeds, read posts (a read button on each post, Shift+Click to mark everything above, Undo, and a floating read bar), Home feed switcher, stop automatic feed refreshes, video scrubber, click-to-pause, video download, story controls, and a custom stylesheet option.
- **Cross-site cleanup & video tools**: Default-to-Following feeds, clutter removal, filter rules, and video controls/downloads across the other sites.
- **Verification**: 1,087 unit tests across 125 test files and 71 Playwright end-to-end tests pass alongside strict TypeScript checks, Biome lint, Firefox MV2 smoke tests, and all four build targets.

## Architecture & core platform

### Site adapters & runtime performance

- Each site lives under `src/sites/<site>/` with its own adapter, feature list, and `theme-mapping.ts`. `src/core/` stays completely site-agnostic.
- A single shared `PageWatcher` (`MutationObserver`) and `DomEnvironment` (`onShadowRoot`, `shadowWatcherOf`) coordinate DOM tracking across features and Shadow DOM roots without polling timers or mutation storms.
- Every feature runs inside a disposable `Scope` so toggling options or enabling/disabling sites takes effect immediately without reloading the page. A feature that throws repeatedly is isolated and marked failed while all other features continue running.
- Navigation is tracked across SPAs via URL comparison and the Navigation API.
- Strict **Trusted Types** compliance across the entire codebase (zero `innerHTML` / `outerHTML` / `insertAdjacentHTML` / `dangerouslySetInnerHTML`) so Gmail's strict CSP never blocks injection or UI updates.
- UI components use React types compiled against Preact (`preact/compat`) inside isolated Shadow DOM roots.

### Locators, bridge & diagnostics

- Facebook selectors are defined as named fallback locators in `src/facebook/selectors.ts` and can be overridden live from the Options dialog without waiting for a release.
- A small page-world bridge script exposes strictly named, validated readers (such as video media URLs and ad signals) over a per-page randomized event channel.
- The Diagnostics panel shows build info, page state, feature status/errors, tracked items, and selector match counts, and copies a sanitized bug report with no personal data.

## Theming system (`ThemeDocumentV1` / `.fstheme.json`)

Every built-in Color Theme, curated Live Theme, user customization, and imported file uses the single canonical `ThemeDocumentV1` format (legacy v0 theme and storage layers have been removed):

- **CSS Cascade Layers**: All injected host and Shadow DOM theme sheets use a deterministic cascade order (`@layer fs-user, fs-reveal-shell, fs-healer, fs-finish, fs-reveal, fs-mapping, fs-adaptive`) with O(1) class-bucketed selectors and automatic backdrop shell reveal (`[data-fs-shell]` + `--fs-reveal-canvas`).
- **My Themes & Apply to all sites**: Save customized or imported themes into a shared cross-site library, rename/export/delete them, and broadcast any theme live to all open tabs and future site loads via **Apply to all sites**.
- **Live Themes**: Curated one-click full-scene themes led by two Tier 3 WebGL flagships. **Luminous Tide** is a moonlit shoreline with bioluminescent surf: the water glows under the pointer and along its wake, in rings around each click, and across the whole surf while you scroll, and a click on the sky sends a shooting star. The moon shows its real phase, the sky can follow your clock or hold at night, dusk, or dawn, and the theme pairs with the Moonlit surface finish and Tide click effect. **Event Horizon** is the other (gravitational-lensing black hole with *Black Hole* / *Quasar Jet* / *Solar Eclipse* modes, overlapping 4-click gravitational shockwaves, pointer-tracked Prism specular surfaces, and Supernova click bursts). **Rainforest Canopy** is a jungle clearing seen from the forest floor, built on the `jungle-canopy` backdrop engine. Monstera, palm, banana, and fern leaves frame the corners of the viewport and sway in the breeze. Each sunbeam is traced back to the canopy and lit only where it passes between those leaves, so the beams move as the leaves do. Pollen drifts in the light by day and fireflies blink at dusk and night, both passing behind the closest leaves, and they glow brighter near the pointer. A click shakes a ring of pollen loose, and scrolling rustles the leaves. The time of day holds at misty dawn, sunlit morning, golden hour, firefly dusk, or moonlit night, or follows your clock. The theme pairs with the Dappled surface finish and Petals click effect. **Coral Lagoon** is a sunlit aerial tropical island cove built on the `coral-shoreline` backdrop engine: warm coral sand with shells and starfish curves along the beach while crystal-clear turquoise water carries refracted underwater caustics, lacy foaming swash waves, glistening wet-sand memory, swaying coconut palm shadows, submerged coral reef heads, and a gliding manta ray with an offset seabed shadow, shifting across sunrise, sunlit lagoon, mango sunset, moonlit cove, or your local clock alongside the real lunar spring/neap tide. It pairs with the Sea Glass (`caustic`) surface finish and Seafoam click effect. **Deep Space** is a nebula sky built on the `nebula` backdrop engine (shown as *Nebula* under Customize Effects). Blue and rose gas clouds, dark dust lanes, and a galaxy band with a gold core sit behind three depths of colored stars. The brightest stars carry diffraction spikes. A planet's lit horizon rises from the lower left, and meteors cross now and then. Stars near the pointer link into constellations, and a click sends a ring of starlight outward. The sky is generated once and reused, so each frame only draws that image, the stars, and a few sprites. The theme has its own indigo palette and pairs with the Glass surface finish and the Stardust click effect. **Christmas Eve** is a neighborhood on a snowy night, built on the `snowy-lane` backdrop engine (shown as *Snowy Lane* under Customize Effects). The scene has depth: a wooded ridge with a railway along it, a hillside of small houses with a church and a water tower, a street seen over the back gardens, and the near street, where a brick house with a tree in its front window and a farmhouse with a porch and a garage stand at either side of the feed. The layers slide past one another as the pointer moves, and snow falls between them in three depths. Wind follows the pointer, so a quick sweep sends the snow sideways. Colored bulbs run along the eaves and come on house by house when the theme starts, in a pattern you choose (twinkle, chase, slow fade, or steady). They step along with each character you type and flash outward from a click. Smoke rises from the chimneys, a television flickers upstairs, and somebody walks past a front window. A train crosses the ridge every few minutes, and a car comes down the road with its headlights in the snow. Windows go dark as it gets late by your clock, though some stay lit all night. A sleigh crosses the moon every five minutes or so for most of the year, more often each day of December, and about once a minute on Christmas Eve. The theme draws two things in front of the page: frost in the bottom corners of the screen and a few large snowflakes close to the glass. Neither takes clicks, and the top of the page stays clear. It has an evergreen palette with holly red and candle gold, sets a serif face, and pairs with the Snowcap surface finish and the Snowflakes click effect. **Sweet Shop** is a light theme built on the `penny-candy` backdrop engine (*Penny Candy*). Lollipops, peppermints, wrapped sweets, gumdrops, and jelly beans drift up a striped wall and lean away from the pointer. The lollipops and peppermints spin faster while you scroll and coast to a stop afterwards. Along the bottom is a pile of gumballs that behave like real ones: a click throws five into the air, typing drops them in one at a time, and the pointer pushes the pile aside. When the floor is full the pile bursts and a new one pours in. Both scenes only count characters as they are typed into a text field and never read what was typed. The theme has a strawberry and raspberry palette, sets a rounded face, and pairs with the Candy Glaze surface finish and the Sprinkles click effect. All seven sit alongside *Phosphor Rain*, *Miami Coast*, *Prism Dream*, *Velvet Silk*, *Midnight Grid*, and *Blueprint Studio*.
- **Color Themes & Palette Tools**: Static light and dark presets, 9 individual palette token overrides (including secondary surface, muted text, borders, and danger), accent ribbon position/thickness/angle controls, one-click dark/light polarity flipping, typography presets & sanitized custom font stacks, inline custom CSS, external HTTPS stylesheets, and opt-in live hover preview (off by default under Appearance).
- **Customize Effects**: 12 built-in canvas/CSS backdrop engines (`digital-rain`, `sunset-horizon`, `aurora`, `silk`, `nebula`, `cyber-grid`, `prism-beams`, `dot-spotlight`, `jungle-canopy`, `coral-shoreline`, `penny-candy`, `snowy-lane`) with declarative per-engine parameter tuners, tunable surface finishes (`glass`, `gradient`, `neon`, `prism`, `moonlit`, `dappled`, `caustic`, `glaze`, `snowcap`), tunable click FX (`ripple`, `spark`, `matrix-burst`, `glow-pulse`, `supernova`, `tide`, `petals`, `seafoam`, `stardust`, `sprinkles`, `snowflakes`), background-tab pause, and `prefers-reduced-motion` support. `jungle-canopy` takes its greens, light, and motes from the active palette, so any theme can use it, and it has tuners for time of day, sunbeams, foliage, mist, fireflies and pollen, and breeze. `nebula` takes its gas colors from the active palette too, and it has tuners for star density, nebula glow, the planet horizon, cursor constellations, and shooting stars. `coral-shoreline` adapts to both light and dark palettes with tuners for time of day, water caustics, tide level, surf & foam, trade wind, palm shadows, and lagoon wildlife. `dappled` lays static pools of sunlight across cards with a green glow from the opposite corner, `caustic` (Sea Glass) adds refracted coastal caustic washes and pearlescent sea-glass rims, `petals` scatters a dewdrop ring and a few petals from each press, `seafoam` pops sunlit surf spray rings and buoyant glossy sea-bubbles, and `stardust` flares an eight-point star from each press and leaves a few drifting motes. `snowy-lane` has tuners for snowfall, wind, the light pattern, life on the street (the train, the cars, and the people indoors), sleigh sightings, snow in front of the page, and frost on the glass, and on a light palette it becomes a snowy morning. `penny-candy` has tuners for floating sweets, the sprinkle drizzle, wallpaper stripes, the gumball pile, and spinning on scroll. `glaze` (Candy Glaze) drips icing along the top edge of cards and gives buttons a gummy shine. `snowcap` piles a drift of snow on the top edge of cards, with candlelight from below. The drift stands a few pixels above the card and sags unevenly over the edge, with blue shading underneath. Icicles taper to a point and hang from its lowest parts, and cards next to each other show different stretches of the drift. `sprinkles` spins a peppermint and throws sprinkles that fall under gravity, and `snowflakes` shakes loose a puff of snow and seven six-armed flakes. For theme authors, a surface finish can now repeat a gradient as a small tile (`tile: { size, repeat, position }`), which is how the icing and the snow are drawn. A finish can also use a `conic` gradient for shapes that taper, such as icicles, lay its gradients out from the outer edge of the border (`gradientsUnderBorder`), set the color of the top border on its own (`borderTop`), and shift its tiles from one card to the next (`tileStagger`). Click effects have three new particle shapes (`sprinkle`, `swirl`, `flake`) and two new motions (`pop-fall`, `twirl`).
- **Tier 2 Declarative Scene Layers**: Themes can define multi-layer animated backgrounds (`gradient`, `grid`, `stars`, `rain`, `orbs`, `waves`, `scanlines`) purely in `.fstheme.json` data.
- **Tier 3 Opt-In GLSL Shaders**: Themes can bundle a WebGL fragment shader with built-in GLSL helpers (`rot2`, `gauss`, `fbm`, `hsv2rgb`), 4-slot overlapping click shockwaves (`u_clicks[4]`), local time-of-day (`u_dayPhase`), lunar phase computed from the clock (`u_moonPhase`), smoothed pointer velocity for wakes and motion-reactive scenes (`u_pointerVel`), extended palette uniforms (`u_border`, `u_danger`), `enum` / `number` / `color` / `boolean` declarative params, static safety validation, and an explicit trust confirmation before running.
- **Adaptive Compiler & Theme Health**: Automatically rewrites host stylesheet rules (including Shadow DOM CSSOM and SPA polarity switches) and provides an on-demand WCAG contrast and layout audit with one-click Auto-Heal.
- **Host Display Notices**: When visiting Facebook's or X's native Dark Mode / Display settings while a Feed Sanity theme is active, an inline notice reminds you that Feed Sanity is controlling appearance and links straight to Appearance settings.

## Per-site features

### Facebook

- **Post filters**: Keyword hiding, full rule engine (text, element, weekday and age conditions; hide, keep visible, CSS, class, text replace), live re-filtering on post updates, hide suggested posts (on by default), hide ads via page-world React data (on by default), and an optional hidden-post placeholder toggle under Quick Shields.
- **Read posts**: A read button in each post's header (with a fallback spot when a post has no header row), Shift+Click to mark a post and everything above it as read, compact read notes with Show and Mark unread, a floating read bar with Show/Hide read and Undo, and read history that expires after a set number of days.
- **Feeds & stability**: Home feed menu (Home, Friends, Favorites, Groups, Pages, Most recent), always-on **Hide Reels bar** and **Hide Stories bar** toggles across all feeds, and stop automatic feed refreshes / stale-session redirects.
- **Videos & stories**: Bottom video scrubber, click-to-pause (double-click opens viewer), one-click `.mp4` download, story scrubber/pause/download, and keeping stories playing while hovering the story list.
- **Appearance**: Full Meta Comet variable mapping, adaptive dark/light support, backdrop reveal, and themed progress/loading throbbers.

### X (Twitter)

- Default to Following feed, hide clutter (Grok, Premium upsells, Trends/Who to follow), custom feed filters, video scrubber/controls, customizable video playback speed with popup stepper, and full theming + Display notice.

### YouTube

- Hide feed ads, Mixes, watched videos, Shorts, and AI clutter, Watch player and Live Chat controls, and full theming.

### Hacker News

- Story filters (keyword, domain, author, points, comments, age), hide YC job posts and downvoted comments, collapse deep replies, `[OP]` badges, front page choice, wider layout, keyboard navigation, and full theming. The site's CSP blocks external stylesheets, so custom CSS has to be typed into Appearance.

### Truth Social

- Hide ads, Truth+ promos, and sidebar clutter, post and reply filters (media, links, tags, mentions, emoji spam), default Home tab and reply sort, `OP` badges, video controls, video download, and full theming. The site's CSP blocks external stylesheets here too.

### Instagram (experimental)

- Default to Following feed, hide clutter (suggested posts, Reels/Threads/Explore upsells), feed filters, video controls, video download, and full theming.

### Reddit (experimental)

- Hide clutter (promoted posts, sidebar clutter, app prompts), feed filters, video controls, and full theming (including Shadow DOM Web Components).

### Gmail (experimental)

- Hide clutter, thread filters, full theming, and strict Trusted Types CSP compatibility.

## Verification & known gaps

- **Automated checks**: Strict TypeScript (`tsc --noEmit`), Biome lint/format, 1,138 Vitest unit tests (happy-dom), Firefox MV2 + Chrome MV3 + Safari MV3 + Userscript builds, 69 Playwright E2E tests, and Firefox MV2 BiDi smoke tests pass.
- **Known gaps**:
  - Firefox runtime testing (the page-world bridge requires Firefox 128+).
  - Video ads inside Reels are not filtered yet.
  - Post-release roadmap items (layout presets, open theme creator platform) are tracked in [ideas/custom-layouts-and-open-theme-platform.md](ideas/custom-layouts-and-open-theme-platform.md).
