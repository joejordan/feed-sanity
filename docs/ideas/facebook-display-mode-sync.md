# Design: Match Facebook's display mode to the theme

> **Status:** Built 2026-11-29 after a manual DevTools test confirmed the approach the same
> day. Not yet checked on live Facebook.
> Background and probe data: "Nested mode wrappers on popups and comments" in
> `docs/facebook-notes.md`.

## Problem

Facebook sets light or dark mode per subtree. Every popup layer, menu, comment, comment box
and Messenger row carries its own `.__fb-light-mode` or `.__fb-dark-mode` class, and Facebook's
CSS re-declares its whole colour token set on each one. Feed Sanity sets its palette at the
root. When the theme's polarity differs from Facebook's own mode, the mismatch comes back at
every one of those boundaries.

So far we have patched one boundary at a time with selectors: the Reels theater attribute, the
Stories stage and chrome rules, the light-layer mirror and the dialog mirror. That works when
Facebook is light, because a nested `.__fb-dark-mode` under a light page is always forced dark.
It cannot work when Facebook is dark and the theme is light. Then the wrappers that follow the
page and the ones Facebook forces dark (Reels controls, photo viewer icons, Messenger message
rows) share the same class and the same owner components, and even their React props look the
same. Each caller decides on its own whether to pass a fixed mode. No selector can split them,
and a route-based rule misses docked Messenger chats.

## Idea

Make Facebook render in the theme's polarity, so its own mode never disagrees with the
palette we apply on top. When the two match, the classes become unambiguous again:

- A wrapper in the page's mode followed the page, so it gets the theme.
- A wrapper in the opposite mode was forced by Facebook, so it keeps its own look.

Forced wrappers stay correct by themselves, because they pass a fixed `theme` to
`CometTheme`.

## How Facebook's mode works

Read from the module source on 2026-11-29:

- `makeCometDarkModeStateProvider` holds the setting in `useState(getDarkModeSetting)` and
  hands the display mode down through `BaseThemeDisplayModeContext`. Every wrapper that
  follows the page reads it through `useCurrentDisplayMode()`.
- The provider's `setDarkModeSetting` sets that state and then calls
  `CometDarkMode.saveDarkModeSetting`, which commits `CometSetDarkModeSettingMutation` to the
  account. Facebook's toggle, keyboard shortcut and settings page all go through it.
- `CometDarkModeRootClass.updateDarkModeRootClass(setting)` sets the `<html>` class.

The approach takes the first half of `setDarkModeSetting` without the second: dispatch the
provider's own state setter and update the `<html>` class, and never call anything that saves.

The DevTools test confirmed this: popups, comments, the photo viewer, Reels and docked
Messenger chats all switched together, the forced controls stayed correct, and after a reload
the account still read `DISABLED`.

## Design

### Page world: `set-display-mode` action

`src/facebook/display-mode-page.ts` is a `PageAction` beside `keep-feed-posts` in the
Facebook page world. Its input is `{ mode: 'light' | 'dark' | null }`.

1. Find the provider. Read `CometDarkModeContext` from the module registry, start from the
   banner or `[role="main"]`, and walk up its fiber to that context's provider
   (`findContextProviderFiber` in `src/engines/react`). The first function component above it
   is the state provider. Its setting state is the first hook whose value is one of
   `DISABLED`, `ENABLED`, `USE_SYSTEM` or `UNDECLARED` and that has a `queue.dispatch`, read
   from the committed fiber tree. The provider mounts after hydration, so the action retries
   every 250 ms for up to 15 s rather than watching the document.
2. Apply. Dispatch the explicit setting (`ENABLED` or `DISABLED`) when the provider holds
   anything else, including `USE_SYSTEM`, so an OS change mid-session can't undo it. Call
   `updateDarkModeRootClass` with the same value, then stamp `data-fs-fb-mode-sync` on
   `<html>`.
3. Hold. Subscribe to `CometDarkMode.onDarkModeChange`. If the user saves a different
   setting while a theme is active (settings page, profile menu or keyboard shortcut), their
   choice still saves as usual, and the action re-applies the theme's mode on top.
4. Restore. For `mode: null`, or when the page world is disposed, remove the stamp and
   unsubscribe. If the action switched anything, dispatch `getDarkModeSetting()`, which is
   the account value because we never touch it, and restore the `<html>` class. If it didn't,
   leave Facebook alone, because on routes that force dark mode the root class isn't ours.
5. Answer `true` when the mode is in place and `false` while still retrying. Any lookup
   failure leaves the page exactly as it is today.

The action must never call `setDarkModeSetting`, `onDarkModeToggle` or
`saveDarkModeSetting`. A unit test with spies on all three enforces this.

### Content side

- `SiteAdapter` has an optional `createHostModeSync(page)` hook that returns a
  `HostModeSync` (`set(scheme)`, `dispose()`). `ensureRuntime` in `src/core/site.ts` feeds it
  from the theme controller's `onPaletteSchemeChange`, which reports the effective theme's
  `palette.colorScheme`, or `null` for Site Default or a paused site.
- Facebook's implementation (`src/facebook/display-mode.ts`) follows the effective theme,
  including Appearance previews, with a 150 ms debounce. Each switch re-renders Facebook once,
  as its own toggle does, so rapid previewing doesn't trigger one re-render per hover.
- The page world sets and clears the stamp itself, so the stamp always matches what was
  actually applied, including retries and re-applies.

### CSS

- Add the dark counterpart of today's light mirror, gated on the stamp:
  `html.__fb-dark-mode[data-fs-fb-mode-sync="dark"]:not([data-fs-fb-stories="1"]) body .__fb-dark-mode`.
  It only exists when we aligned Facebook to a dark theme. If the sync fails, the CSS behaves
  exactly as it did before. On a synced dark page, nested dark wrappers also stop counting as
  forced-dark theaters (`FB_NESTED_DARK_THEATER`), and dialogs and the wrappers inside them
  keep an opaque surface under Studio Backdrops.
- Keep the light mirror, the dialog backdrop rule, the theater rules and the Stories rules.
  Once the sync has run in the wild, check whether the light-theme theater variables
  (`FB_DARK_THEATER_VARS`) are now redundant with Facebook's native forced-dark tokens.

### Facebook's Dark mode settings page

The settings page shows the theme's mode, not the saved one. The existing notice
(`src/features/facebook-display-notice.ts`) already says that the Feed Sanity theme overrides
Facebook's display settings and that Site Default brings them back, so it needs no change.

## Known limits

- Page load: Facebook boots in the account's mode, and the switch happens once the
  provider mounts. The cached theme CSS already covers the root, and no popups are open yet,
  so this should barely show. If it does, a second phase could seed
  `CometDarkModeSetting.initialSetting` through the module observer. That risks a mismatch
  with the server-rendered markup, so it's out of scope here.
- Prerendered hidden subtrees update when they're next shown, as they do with
  Facebook's own toggle.
- Code that reads `getDarkModeSetting()` directly sees the account value.
  The test found no visible surface that does, but a Facebook release could add one.
- If the OS mode changes mid-session, Facebook may offer "Switch
  Facebook to always match system setting?". It only saves if the user presses Yes, and the
  action then re-applies.
- If the user picks the account's own saved setting from Facebook's controls while a theme is
  active, `saveDarkModeSetting` returns early without notifying anyone, so the tab takes that
  setting and the theme's mode isn't re-applied until the next theme change or reload.
  Catching it would need patching Facebook's code paths before they load.
- Routes with `theme.forceDarkMode` still force dark, so the Stories rules stay.
- When the extension is disabled or updated, the old page world restores the account setting
  as it is disposed.

## Tests

- Page-world unit tests use a fake module registry and fiber tree, covering provider
  discovery, matching-mode no-op, apply, re-apply on `onDarkModeChange`, restore and the
  not-found path. Spy on every saving function.
- Content-side tests check that the sender debounces, skips repeats and resends after a
  failed request. Kernel and controller tests check that the hook fires with the right scheme
  on apply, preview, Site Default and pause.
- Theming tests check that the gated dark mirror appears in the compiled CSS, matches only with
  the stamp, and leaves forced-dark wrappers alone under light themes.
- The live check runs through the `live-facebook-check` skill. It covers a post popup, the photo
  viewer, a Reel and a docked chat in both account modes, both theme polarities and Site
  Default, and ends with a reload to confirm `CometDarkModeSetting.initialSetting` is unchanged.

## Decisions

1. The action re-applies when the user changes Facebook's own Dark mode setting while a
   theme is active, so the mismatch bugs can't come back.
2. It follows live Appearance previews, debounced.
3. Instagram's markup uses the same mode classes, but its toggles have their own problems.
   Whether its mode runs through the same modules is still to be checked, and it isn't part
   of this design.
