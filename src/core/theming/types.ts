import type { PageWatcher, WatchHandlers } from '../page-watcher';
import type { ThemeEffectsConfig } from '../theme-effects/model';
import type { CompiledTheme, LayoutTokens, SiteId } from '../theme-engine/types';
import { OWN_ATTR } from '../surface';

/** Canonical WAI-ARIA loading spinner / progressbar scope (excluding Feed Sanity's own UI). */
export const LOADER_SCOPE = `:is([role="progressbar"], [aria-valuetext*="Loading" i], [role="status"][aria-label*="Loading" i], svg[aria-label*="Loading" i]):not([${OWN_ATTR}], [${OWN_ATTR}] *)`;

/**
 * Deterministic CSS Cascade Layer order (CSS Cascading Level 5).
 * Because `!important` layer precedence runs earliest -> highest, declaring this
 * exact header in every injected stylesheet guarantees strict precedence
 * regardless of selector specificity or stylesheet insertion order:
 *   user custom CSS > backdrop transparent shell > contrast healer >
 *   surface finishes > backdrop reveal > curated site mapping > Layer 1 adaptive.
 */
export const THEME_LAYER_ORDER =
  '@layer fs-user, fs-reveal-shell, fs-healer, fs-finish, fs-reveal, fs-brand, fs-mapping, fs-adaptive;';

/** Maximum accepted byte size for imported `.fstheme.json` files and URL payloads (matches `MAX_THEME_SPEC_BYTES`). */
export const MAX_THEME_FILE_BYTES = 64 * 1024;

export type ThemeLayerName =
  | 'fs-user'
  | 'fs-reveal-shell'
  | 'fs-healer'
  | 'fs-finish'
  | 'fs-reveal'
  | 'fs-brand'
  | 'fs-mapping'
  | 'fs-adaptive';

/** Wraps non-empty CSS rules in a named Feed Sanity cascade layer. */
export function wrapThemeLayer(layer: ThemeLayerName, body: string): string {
  const trimmed = body.trim();
  return trimmed ? `@layer ${layer} {\n${trimmed}\n}` : '';
}

/** Prefixes non-empty layered CSS blocks with `THEME_LAYER_ORDER`. */
export function withThemeLayerOrder(blocks: readonly string[]): string {
  const nonEmpty = blocks.filter((b) => b.length > 0);
  if (nonEmpty.length === 0) {
    return '';
  }
  return `${THEME_LAYER_ORDER}\n\n${nonEmpty.join('\n\n')}`;
}

/**
 * Formats site `rootSelectors` for either the light document or an open ShadowRoot
 * (mapping `:root` -> `:host` and ensuring `:host` is present per CSS Scoping Level 1).
 */
export function formatRootSelectors(
  rootSelectors: readonly string[] | undefined,
  {
    shadow = false,
    fallback = ':root',
  }: { readonly shadow?: boolean; readonly fallback?: string } = {},
): string {
  if (!shadow) {
    return rootSelectors && rootSelectors.length > 0 ? rootSelectors.join(', ') : fallback;
  }
  const mapped = (rootSelectors && rootSelectors.length > 0 ? rootSelectors : [':root']).map(
    (sel) => {
      const trimmed = sel.trim();
      if (trimmed === ':root') {
        return ':host';
      }
      if (trimmed.startsWith(':root')) {
        return `:host(${trimmed.slice(5)})`;
      }
      return trimmed;
    },
  );
  if (!mapped.includes(':host')) {
    mapped.unshift(':host');
  }
  return mapped.join(', ');
}

/**
 * Text-entry `<input>` selector that deliberately excludes checkboxes, radios,
 * range sliders, switches, and buttons so painting input backgrounds never
 * obscures transparent host switch/checkbox overlays (e.g. X Snooze Topics).
 */
export const TEXT_INPUT_SELECTOR =
  'input:not([type="checkbox"], [type="radio"], [type="range"], [type="hidden"], [type="file"], [type="submit"], [type="button"], [role="switch"])';

/**
 * Canonical text-entry field selectors styled by surface focus rings and stripped inside
 * rounded `searchContainers` so both `<input>` and `<textarea>` search pills behave identically.
 */
export const TEXT_FIELD_SELECTORS: readonly string[] = [TEXT_INPUT_SELECTOR, 'textarea'];

/** Shared search-input selector reused by site `surfaces.searchContainers` declarations. */
export const SEARCH_INPUT_SELECTOR =
  'input:is([type="search"], [role="searchbox"], [aria-label*="Search" i], [placeholder*="Search" i])';

export type ThemeColorScheme = 'dark' | 'light';

export interface ThemePalette {
  readonly colorScheme: ThemeColorScheme;
  /** Main page canvas / wash (`#rrggbb`). */
  readonly background: string;
  /** Elevated card / post / modal surface (`#rrggbb`). */
  readonly surface: string;
  /** Secondary surface for inputs, comments, and muted chips (`#rrggbb`). */
  readonly surfaceAlt: string;
  /** Primary readable text (`#rrggbb`). */
  readonly text: string;
  /** Secondary metadata / timestamp text (`#rrggbb`). */
  readonly textMuted: string;
  /** Hairline dividers and card borders (`#rrggbb`). */
  readonly border: string;
  /** Primary accent for links, active indicators, and primary buttons (`#rrggbb`). */
  readonly accent: string;
  /** Optional secondary decorative accent for gradients and live scenes (falls back to `danger`). */
  readonly accentSecondary?: string;
  /** Text rendered on top of `accent` fills (`#rrggbb`). */
  readonly accentText: string;
  /** Destructive / error indicator (`#rrggbb`). */
  readonly danger: string;
}

/** Declarative edge accent ribbon compiled safely onto host and Feed Sanity UI chrome. */
export interface ThemeRibbonSpec {
  readonly enabled: boolean;
  /** 1..8 validated `#rrggbb` or `'transparent'` gradient stops. */
  readonly stops: readonly string[];
  /** Linear gradient angle in degrees (`0..360`, default `90`). */
  readonly angle?: number;
  /** Ribbon thickness in CSS pixels (`1..6`, default `3`). */
  readonly height?: number;
  readonly position?: 'top' | 'bottom';
}

/** One soft radial ambient glow spot rendered behind static themes (skipped when a live backdrop runs). */
export interface ThemeAmbientGlowSpot {
  readonly color: string;
  /** Opacity (`0.02..0.3`). */
  readonly alpha: number;
  /** Horizontal center (`0..100` percent). */
  readonly x: number;
  /** Vertical center (`0..100` percent). */
  readonly y: number;
  /** Horizontal ellipse radius (`20..90` percent, default `60`). */
  readonly radiusX?: number;
  /** Vertical ellipse radius (`20..80` percent, default `42`). */
  readonly radiusY?: number;
}

export interface ThemeAmbientGlowSpec {
  readonly enabled: boolean;
  readonly spots: readonly ThemeAmbientGlowSpot[];
}

/** Declarative visual niceties (ribbons, ambient glows) shared across built-in and exported themes. */
export interface ThemeChromeConfig {
  readonly ribbon?: ThemeRibbonSpec;
  readonly ambientGlow?: ThemeAmbientGlowSpec;
}

/**
 * Resolved user theme separated into color overrides (`palette`, null when
 * keeping the site's native colors), typography (`fontFamily`), and `customCss`.
 * Keeping these orthogonal ensures picking a font or custom CSS on Site Default
 * never forces dark-mode colors onto the host.
 */
export interface ResolvedTheme {
  readonly palette: ThemePalette | null;
  readonly fontFamily?: string;
  readonly customCss?: string;
  /** Cross-site declarative spatial layout tokens (`density`, `cardRadius`, `feedWidth`, etc.). */
  readonly layout?: LayoutTokens;
  /** Declarative chrome niceties (edge ribbon, static ambient glow). */
  readonly chrome?: ThemeChromeConfig;
  /** Optional Creative Studio live backdrop, surface finish, and click effects. */
  readonly effects?: ThemeEffectsConfig;
  /** Optional compiled unified `ThemeSpec` v2 runtime (multi-pass shaders, resources, signals, materials). */
  readonly engineTheme?: CompiledTheme;
}

export interface ThemePreset {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly palette: ThemePalette;
  /** Optional multi-color dot strip shown on the preset card (defaults to 4 palette tokens). */
  readonly swatches?: readonly string[];
  /** Optional CSS gradient shown on compact circular quick-theme swatches. */
  readonly swatchGradient?: string;
  /** Declarative chrome niceties (edge ribbon & soft static ambient glow). */
  readonly chrome?: ThemeChromeConfig;
}

export const THEME_FONT_STACKS = {
  default: '',
  system: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
  rounded: 'ui-rounded, "SF Pro Rounded", "Trebuchet MS", "Segoe UI", system-ui, sans-serif',
  serif: 'Georgia, Cambria, "Times New Roman", Times, serif',
  mono: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
} as const;

export type ThemeFontId = keyof typeof THEME_FONT_STACKS;

/** Type guard verifying `value` is a known built-in `ThemeFontId`. */
export function isThemeFontId(value: unknown): value is ThemeFontId {
  return typeof value === 'string' && Object.hasOwn(THEME_FONT_STACKS, value);
}

export const THEME_DATA_KEY = 'theme';

export interface BackdropRevealMetrics {
  readonly columnAlpha: number;
  readonly cardAlpha: number;
  readonly blurPx: number;
}

export interface SurfaceRevealMetrics extends BackdropRevealMetrics {
  readonly popupAlpha: number;
  readonly hostScheme: ThemeColorScheme;
  readonly surfaceBg: string;
}

/**
 * Declarative per-site surface contract compiled centrally by `surfaces.ts`.
 * Separating outer shells, columns, safe leaf cards, translucent panels, and
 * opaque popups prevents stacking-context and `backdrop-filter` traps across sites.
 */
export interface SurfaceSelectors {
  /** Optional explicit semantic outer landmarks made transparent during active backdrops (layout ancestor wrappers are marked automatically via `data-fs-shell`). */
  readonly transparentShell?: readonly string[];
  /** Optional extra semantic anchors whose ancestor wrappers up to `<body>` should be marked with `data-fs-shell` (in addition to `main`, `[role="main"]`, columns, and cards). */
  readonly shellAnchors?: readonly string[];
  /** Primary reading columns painted at `columnAlpha` (never given `backdrop-filter`). */
  readonly columns?: readonly string[];
  /** Optional opacity multiplier applied to `columnAlpha` (defaults to `1`). */
  readonly columnAlphaScale?: number;
  /** Safe leaf cards painted at `cardAlpha` — the ONLY surfaces eligible for `backdrop-filter`. */
  readonly leafCards?: readonly string[];
  /** Translucent non-leaf panels/navs/posts painted at `cardAlpha` without `backdrop-filter`. */
  readonly softSurfaces?: readonly string[];
  /** Overlay/modal portal scopes (e.g. `[role="dialog"]`, `#layers`) that re-bind `--fs-reveal-canvas` and stop backdrop shell walks without painting opaque full-viewport curtains. */
  readonly overlayScopes?: readonly string[];
  /** Confirmed floating popup cards/menus/listboxes kept crisp at `>= 0.96` opacity (never `backdrop-filter`). */
  readonly popups?: readonly string[];
  /** Primary accent CTA buttons eligible for gradient/neon surface finishes. */
  readonly primaryCtas?: readonly string[];
  /** Feed post cards eligible for subtle neon hover accents. */
  readonly feedCards?: readonly string[];
  /**
   * Controls how `material.feedHover` adapts to `feedCards` geometry:
   * - `'card'` (default): padded multi-line feed cards that accept left-edge bars and top accents.
   * - `'row'`: full-width compact table-row feeds (e.g. Gmail `tr[role="row"]`) whose controls sit
   *   flush against the top and left edges; collapses overlines and side stripes into a single
   *   crisp `2px` bottom inset underline plus subtle upward bottom glow.
   * - `'link'`: link-list feeds (e.g. Hacker News `.titleline > a`) where hover highlights should
   *   underline only the hovered link text (`text-decoration`) rather than the enclosing row/div.
   */
  readonly feedHoverStyle?: 'card' | 'row' | 'link';
  /**
   * Link selectors targeted when `feedHoverStyle === 'link'` (e.g. `['.titleline > a']`).
   * Falls back to `${feedCard} a` when omitted.
   */
  readonly feedHoverLinks?: readonly string[];
  /**
   * Optional extra selectors representing a hovered feed card when a host SPA mounts
   * a floating hover portal outside the card (e.g. an inline video preview overlay
   * that steals native `:hover`). Compiled alongside `feedCards:hover` in `feedHover`.
   */
  readonly feedHoverStates?: readonly string[];
  /**
   * Renders `material.feedHover` inset shadows on a non-interactive `::after` overlay
   * (`position: absolute; inset: 0; pointer-events: none; z-index: 2`) instead of on
   * the card box itself so vertical/top hover highlights stay consistently visible above
   * flush edge-to-edge thumbnails and inline media previews without overwriting resting
   * card shadows. Keep unset for table rows (e.g. Gmail `tr[role="row"]`) or cards whose
   * host CSS already uses `::after`.
   */
  readonly feedHoverOverlay?: boolean;
  /**
   * Optional selectors for active floating media preview portals mounted outside `feedCards`
   * (e.g. an inline hover video player anchored over a card's upper media box). When
   * `feedHoverOverlay` is enabled, top/side (`y >= 0`) inset hover shadows are mirrored onto
   * these portals' `::after` overlay (with `var(--fs-layout-card-radius, ${feedCardRadius}px)`
   * top corners when `feedCardRadius` is set, else top-only inherited corners) so vertical and top
   * hover bars stay uninterrupted above playing previews without duplicating bottom-edge
   * (`y < 0`) underlines.
   */
  readonly feedHoverPortalSelectors?: readonly string[];
  /**
   * Mirrors top-edge card trim gradients (such as Snowcap snow drifts/icicles and Candy Glaze
   * icing scallops/drips) onto a non-interactive `::before` strip (`z-index: 1`,
   * `pointer-events: none`) along the upper edge of matching `leafCards` (and active
   * `feedHoverPortalSelectors`) so trims drape gently above flush top thumbnails and inline
   * video previews without covering badges or intercepting clicks.
   *
   * Pass `true` to target every card in `feedCards ∩ leafCards`, or an explicit list of
   * `leafCards` selectors (e.g. vertical top-thumbnail cards) so horizontal side-by-side cards
   * keep trims in their host `background-image` behind titles at `y = 0`. Keep unset for cards
   * whose host CSS already owns `::before` or that have no flush top media.
   */
  readonly feedCardTopTrimOverlay?: boolean | readonly string[];
  /**
   * Optional fallback `border-radius` (in CSS pixels) applied non-importantly to `feedCards`
   * during Studio backdrops and Surface Finishes when host card wrappers default to `0px`
   * around rounded media thumbnails (yields to explicit host radii and `layout.cardRadius`;
   * also supplies the top-corner radius for `feedHoverPortalSelectors` and `feedCardTopTrimOverlay`
   * pseudo-element overlays).
   */
  readonly feedCardRadius?: number;
  /**
   * Optional host-owned hover halo/overlay selectors inside feed cards that conflict
   * with Surface Finishes (suppressed via `display: none !important` when a Surface
   * Finish runs without a color palette).
   */
  readonly feedHoverSuppressSelectors?: readonly string[];
  /** Search bar pill/containers styled under neon focus/surface finishes. */
  readonly searchContainers?: readonly string[];
  /** Optional site CSS custom property overrides applied during active backdrops. */
  readonly revealCssVars?: (
    palette: ThemePalette | null,
    metrics: SurfaceRevealMetrics,
  ) => Readonly<Record<string, string>>;
  /** Optional site-specific backdrop-reveal CSS (e.g. X React Native Web exclusions). */
  readonly extraRevealCss?: (palette: ThemePalette | null, metrics: SurfaceRevealMetrics) => string;
}

export interface AdaptiveThemeMappingOptions {
  /** Enables Layer 1 (live stylesheet/token compiler) + Layer 2 (viewport contrast/polarity self-healer). */
  readonly enabled?: boolean;
  /** Optional site brand hex colors (e.g. `['#1d9bf0']`) automatically remapped to `palette.accent`. */
  readonly brandColors?: readonly string[];
  /** Selectors whose subtrees represent media/photos and must never be recolored. */
  readonly mediaPreserveSelectors?: readonly string[];
  /**
   * Optional OKLCH chroma ceiling for classifying tinted host surface grays as neutral
   * (defaults to `0.045`). Raise modestly (e.g. `0.065`) only for sites whose dark-mode
   * grays carry an intentional slate/indigo tint above `0.045`.
   */
  readonly neutralMaxChroma?: number;
}

export interface ExtraCssContext {
  readonly hostScheme: ThemeColorScheme;
}

/** Declarative mapping from semantic `ThemePalette` tokens onto a host site's CSS architecture. */
export interface SiteThemeMapping {
  /** Optional canonical site identifier enabling per-site `ThemeSpec` `css.sites[siteId]` overrides. */
  readonly siteId?: SiteId;
  /** Selectors where CSS variable declarations apply (e.g. `[':root', '.__fb-dark-mode']`). */
  readonly rootSelectors: readonly string[];
  /** Standard CSS custom properties receiving `#rrggbb` or `rgb(...)` values. */
  readonly colorVars?: Readonly<Record<string, (palette: ThemePalette) => string>>;
  /** Bare `R, G, B` triplet variables (such as Instagram's `--ig-*` variables). */
  readonly rgbTripletVars?: Readonly<Record<string, (palette: ThemePalette) => string>>;
  /** Optional host-specific CSS rules (e.g. X.com inline body / column surfaces). */
  readonly extraCss?: (palette: ThemePalette, ctx?: ExtraCssContext) => string;
  /** Optional host-specific CSS rules injected into discovered open `ShadowRoot`s. */
  readonly shadowExtraCss?: (palette: ThemePalette, ctx?: ExtraCssContext) => string;
  /** Declarative surface selectors compiled centrally for backdrop reveal and surface finishes. */
  readonly surfaces?: SurfaceSelectors;
  /** Opt-in automatic stylesheet compiler + real-time contrast/polarity self-healer. */
  readonly adaptive?: AdaptiveThemeMappingOptions;
}

function scanTopLevelSelector(
  selector: string,
  visit: (ch: string, index: number) => boolean | void,
): void {
  let parenDepth = 0;
  let bracketDepth = 0;
  let quote: string | null = null;
  for (let i = 0; i < selector.length; i++) {
    const ch = selector[i] ?? '';
    if (ch === '\\') {
      i++;
      continue;
    }
    if (quote) {
      if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '(') {
      parenDepth++;
    } else if (ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1);
    } else if (ch === '[') {
      bracketDepth++;
    } else if (ch === ']') {
      bracketDepth = Math.max(0, bracketDepth - 1);
    } else if (parenDepth === 0 && bracketDepth === 0 && visit(ch, i)) {
      return;
    }
  }
}

function hasTopLevelComma(selector: string): boolean {
  let found = false;
  scanTopLevelSelector(selector, (ch) => {
    if (ch === ',') {
      found = true;
      return true;
    }
  });
  return found;
}

/**
 * Splits `mediaPreserveSelectors` into self-or-ancestor selectors (`S`),
 * strict-ancestor container bases (`S` stripped from `S *` not already in `self`),
 * and the deduplicated union `allBases`.
 */
export function splitMediaPreserveSelectors(selectors?: readonly string[]): {
  readonly self: readonly string[];
  readonly strictChildren: readonly string[];
  readonly allBases: readonly string[];
} {
  if (!selectors || selectors.length === 0) {
    return { self: [], strictChildren: [], allBases: [] };
  }
  const selfSet = new Set<string>();
  const strictBases: string[] = [];
  for (const raw of selectors) {
    const trimmed = raw.trim();
    if (!trimmed) {
      continue;
    }
    if (trimmed.endsWith(' *') && !hasTopLevelComma(trimmed)) {
      const base = trimmed.slice(0, -2).trim();
      if (base && !/[>+~]$/.test(base)) {
        strictBases.push(base);
        continue;
      }
    }
    selfSet.add(trimmed);
  }
  const self = [...selfSet];
  const strictChildren = [...new Set(strictBases.filter((base) => !selfSet.has(base)))];
  return { self, strictChildren, allBases: [...self, ...strictChildren] };
}

const DYNAMIC_PRESERVE_ATTR_RE = /\[\s*(data-fs-[a-z0-9_-]+)(?:\s*=[^\]]*)?\s*\]/gi;
const ROOT_COMPOUND_RE = /^(?:html|:root)(?:$|[.#[:])/i;

function lastCompoundSelector(selector: string): string {
  let lastCombinator = -1;
  scanTopLevelSelector(selector, (ch, index) => {
    if (ch === ' ' || ch === '\t' || ch === '>' || ch === '+' || ch === '~') {
      lastCombinator = index;
    }
  });
  return selector.slice(lastCombinator + 1).trim();
}

/**
 * Extracts Feed Sanity element-level preserve marker attributes (`data-fs-*`)
 * from the target compound of `mediaPreserveSelectors`, excluding root-only
 * `html[...]` / `:root[...]` flags already synced on route changes.
 */
export function extractDynamicPreserveAttrs(selectors?: readonly string[]): readonly string[] {
  const { allBases } = splitMediaPreserveSelectors(selectors);
  if (allBases.length === 0) {
    return [];
  }
  const attrs = new Set<string>();
  for (const base of allBases) {
    const tail = lastCompoundSelector(base);
    if (!tail || ROOT_COMPOUND_RE.test(tail)) {
      continue;
    }
    for (const match of tail.matchAll(DYNAMIC_PRESERVE_ATTR_RE)) {
      const name = match[1]?.toLowerCase();
      if (name) {
        attrs.add(name);
      }
    }
  }
  return [...attrs];
}

/**
 * Watches dynamic element-level `data-fs-*` preserve marker attributes on a
 * shared `PageWatcher`, skipping the synchronous initial replay of already-marked
 * elements so callers that just synced the document do not schedule duplicate work.
 */
export function watchDynamicPreserveAttrs(
  watcher: Pick<PageWatcher, 'watch'>,
  attrs: readonly string[],
  handlers: WatchHandlers,
): (() => void) | undefined {
  if (attrs.length === 0) {
    return undefined;
  }
  let initializing = true;
  const stop = watcher.watch(
    attrs.map((attr) => `[${attr}]`).join(', '),
    {
      ...(handlers.added
        ? {
            added: (el) => {
              if (!initializing) {
                handlers.added?.(el);
              }
            },
          }
        : {}),
      ...(handlers.changed ? { changed: handlers.changed } : {}),
      ...(handlers.removed ? { removed: handlers.removed } : {}),
    },
    { attributes: attrs },
  );
  initializing = false;
  return stop;
}
