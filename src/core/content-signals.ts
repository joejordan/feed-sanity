// Site-agnostic content-signal classification, built-in content shield state,
// presets, and plain-English summary helpers.
//
// Designed as a reusable core layer so any social feed adapter (Truth Social
// first, then X, Facebook, Instagram, Reddit) can share one clean mental model
// for media (photos + videos), external/internal links, tag-only posts,
// @mention spam thresholds, emoji spam, and minimum written word length.

import {
  classifyEmojiText,
  countWrittenWords,
  DEFAULT_EMOJI_SPAM_MAX,
  isEmojiOnlyText,
  normalizeEmojiSpamMax,
} from './emoji';
import { Listeners } from './listeners';
import { createLogger } from './log';
import { resolveDataOwner } from './saved';

export const DEFAULT_MENTION_SPAM_MAX = 4;

export type MediaFilterMode = 'allow' | 'media-only' | 'all';
export type LinkFilterMode = 'allow' | 'external' | 'all';
export type EmojiFilterMode = 'allow' | 'emoji-only' | 'limit';
export type ContentShieldPresetId = 'clean' | 'anti-spam' | 'text-first';
export type UrlScopeKind = 'internal' | 'external' | 'ignored';
export type ContentShieldCapability =
  | 'media'
  | 'links'
  | 'tagOnly'
  | 'mentions'
  | 'emojis'
  | 'minWords';

const ALL_CONTENT_SHIELD_CAPABILITIES: readonly ContentShieldCapability[] = [
  'media',
  'links',
  'tagOnly',
  'mentions',
  'emojis',
  'minWords',
];

export const LIVE_CHAT_SHIELD_CAPABILITIES: readonly ContentShieldCapability[] = [
  'emojis',
  'minWords',
];

/** True when `capabilities` is omitted (all shields enabled) or includes `cap`. */
export function hasShieldCapability(
  capabilities: readonly ContentShieldCapability[] | undefined,
  cap: ContentShieldCapability,
): boolean {
  return capabilities === undefined || capabilities.includes(cap);
}

function isFullCapabilitySet(
  capabilities: readonly ContentShieldCapability[] | undefined,
): boolean {
  if (capabilities === undefined) {
    return true;
  }
  return ALL_CONTENT_SHIELD_CAPABILITIES.every((cap) => capabilities.includes(cap));
}

/** Neutralizes shield dimensions outside `capabilities` while preserving supported settings. */
export function projectContentShieldState(
  state: ContentShieldState,
  capabilities?: readonly ContentShieldCapability[],
): ContentShieldState {
  if (isFullCapabilitySet(capabilities)) {
    return state;
  }
  return {
    mediaMode: hasShieldCapability(capabilities, 'media') ? state.mediaMode : 'allow',
    linkMode: hasShieldCapability(capabilities, 'links') ? state.linkMode : 'allow',
    hideTagOnly: hasShieldCapability(capabilities, 'tagOnly') ? state.hideTagOnly : false,
    limitMentions: hasShieldCapability(capabilities, 'mentions') ? state.limitMentions : false,
    maxMentions: hasShieldCapability(capabilities, 'mentions')
      ? state.maxMentions
      : DEFAULT_MENTION_SPAM_MAX,
    emojiMode: hasShieldCapability(capabilities, 'emojis') ? state.emojiMode : 'allow',
    maxEmojis: hasShieldCapability(capabilities, 'emojis')
      ? state.maxEmojis
      : DEFAULT_EMOJI_SPAM_MAX,
    minWords: hasShieldCapability(capabilities, 'minWords') ? state.minWords : 0,
  };
}

export interface ContentShieldState {
  readonly mediaMode: MediaFilterMode;
  readonly linkMode: LinkFilterMode;
  readonly hideTagOnly: boolean;
  readonly limitMentions: boolean;
  readonly maxMentions: number;
  readonly emojiMode: EmojiFilterMode;
  readonly maxEmojis: number;
  readonly minWords: number;
}

export interface ContentSignalsInput {
  /** Post/reply/message body with @mentions, #hashtags, and inline URLs already excluded. */
  readonly writtenText: string;
  /** Optional count of custom emote `<img>` elements already counted outside `writtenText`. */
  readonly extraEmojiCount?: number;
  readonly hasImage: boolean;
  readonly hasVideo: boolean;
  readonly isQuoted: boolean;
  readonly hasLinkCard: boolean;
  readonly externalLinkCount: number;
  readonly internalLinkCount: number;
  readonly mentionCount: number;
  readonly hashtagCount: number;
}

export interface ContentSignals {
  readonly hasImage: boolean;
  readonly hasVideo: boolean;
  readonly hasMedia: boolean;
  /** True when the item attaches image(s) or video(s) with zero written words or links. */
  readonly isMediaOnly: boolean;
  readonly externalLinkCount: number;
  readonly internalLinkCount: number;
  readonly hasExternalLink: boolean;
  readonly hasInternalLink: boolean;
  readonly hasAnyLink: boolean;
  readonly mentionCount: number;
  readonly hashtagCount: number;
  /** True when the item contains only #hashtags and/or @mentions with zero written words, media, quotes, or links. */
  readonly isTagOnly: boolean;
  readonly emojiCount: number;
  /** True when the item contains only Unicode emoji(s) with no written words, tags, media, quotes, or links. */
  readonly isEmojiOnly: boolean;
  /** Count of written alphanumeric words (excluding @mentions, #hashtags, inline URLs, and emojis). */
  readonly wordCount: number;
}

export type ContentHideReason =
  | 'media-only'
  | 'media'
  | 'external-link'
  | 'internal-link'
  | 'tag-only'
  | 'mention-spam'
  | 'emoji-only'
  | 'emoji-spam'
  | 'short';

export interface ContentShieldPreset {
  readonly id: ContentShieldPresetId;
  readonly label: string;
  readonly description: string;
  readonly state: ContentShieldState;
}

export const DEFAULT_CONTENT_SHIELD_STATE: ContentShieldState = {
  mediaMode: 'allow',
  linkMode: 'allow',
  hideTagOnly: false,
  limitMentions: false,
  maxMentions: DEFAULT_MENTION_SPAM_MAX,
  emojiMode: 'allow',
  maxEmojis: DEFAULT_EMOJI_SPAM_MAX,
  minWords: 0,
};

export const CONTENT_SHIELD_PRESETS: readonly ContentShieldPreset[] = [
  {
    id: 'clean',
    label: 'Clean',
    description: 'Allow all organic content; rely on ads and custom rules only.',
    state: DEFAULT_CONTENT_SHIELD_STATE,
  },
  {
    id: 'anti-spam',
    label: 'Anti-Spam',
    description: 'Hide media-only, tag-only, emoji-only, and > 4 @mention spam.',
    state: {
      mediaMode: 'media-only',
      linkMode: 'allow',
      hideTagOnly: true,
      limitMentions: true,
      maxMentions: DEFAULT_MENTION_SPAM_MAX,
      emojiMode: 'emoji-only',
      maxEmojis: DEFAULT_EMOJI_SPAM_MAX,
      minWords: 0,
    },
  },
  {
    id: 'text-first',
    label: 'Text-First',
    description: 'Written commentary only: hide all media, links, tag spam, and filler.',
    state: {
      mediaMode: 'all',
      linkMode: 'all',
      hideTagOnly: true,
      limitMentions: true,
      maxMentions: 3,
      emojiMode: 'limit',
      maxEmojis: DEFAULT_EMOJI_SPAM_MAX,
      minWords: 3,
    },
  },
];

function formatShieldClauses(
  state: ContentShieldState,
  capabilities?: readonly ContentShieldCapability[],
  minWordsUnit = 'words',
): string[] {
  const clauses: string[] = [];
  if (state.mediaMode !== 'allow' && hasShieldCapability(capabilities, 'media')) {
    clauses.push(state.mediaMode === 'media-only' ? 'media-only' : 'all photos & videos');
  }
  if (state.linkMode !== 'allow' && hasShieldCapability(capabilities, 'links')) {
    clauses.push(state.linkMode === 'external' ? 'external links' : 'all links');
  }
  if (state.hideTagOnly && hasShieldCapability(capabilities, 'tagOnly')) {
    clauses.push('tag-only');
  }
  if (state.limitMentions && hasShieldCapability(capabilities, 'mentions')) {
    clauses.push(`> ${state.maxMentions} @mentions`);
  }
  if (state.emojiMode !== 'allow' && hasShieldCapability(capabilities, 'emojis')) {
    clauses.push(state.emojiMode === 'emoji-only' ? 'emoji-only' : `> ${state.maxEmojis} emojis`);
  }
  if (state.minWords > 0 && hasShieldCapability(capabilities, 'minWords')) {
    clauses.push(`< ${state.minWords} ${minWordsUnit}`);
  }
  return clauses;
}

/**
 * Returns built-in Content Shield presets projected onto `capabilities`.
 * Full-capability scopes receive `CONTENT_SHIELD_PRESETS` verbatim; subset scopes
 * (such as Live Chat) receive projected states and capability-accurate descriptions.
 */
export function getContentShieldPresets(
  capabilities?: readonly ContentShieldCapability[],
  nounPlural = 'messages',
): readonly ContentShieldPreset[] {
  if (isFullCapabilitySet(capabilities)) {
    return CONTENT_SHIELD_PRESETS;
  }
  return CONTENT_SHIELD_PRESETS.map((preset) => {
    const projected = projectContentShieldState(preset.state, capabilities);
    const clauses = formatShieldClauses(projected, capabilities, 'written words');
    let description: string;
    if (clauses.length === 0) {
      description = `Allow all ${nounPlural}; rely on muted words only.`;
    } else if (clauses.length === 1) {
      description = `Hide ${clauses[0]} ${nounPlural}.`;
    } else {
      description = `Hide ${nounPlural} with ${clauses.slice(0, -1).join(', ')} or ${clauses.at(-1)}.`;
    }
    return {
      ...preset,
      description,
      state: projected,
    };
  });
}

const MEDIA_MODES: ReadonlySet<string> = new Set<MediaFilterMode>(['allow', 'media-only', 'all']);
const LINK_MODES: ReadonlySet<string> = new Set<LinkFilterMode>(['allow', 'external', 'all']);
const EMOJI_MODES: ReadonlySet<string> = new Set<EmojiFilterMode>(['allow', 'emoji-only', 'limit']);

export function parseMediaFilterMode(raw: unknown): MediaFilterMode {
  return typeof raw === 'string' && MEDIA_MODES.has(raw) ? (raw as MediaFilterMode) : 'allow';
}

export function parseLinkFilterMode(raw: unknown): LinkFilterMode {
  return typeof raw === 'string' && LINK_MODES.has(raw) ? (raw as LinkFilterMode) : 'allow';
}

export function parseEmojiFilterMode(raw: unknown): EmojiFilterMode {
  return typeof raw === 'string' && EMOJI_MODES.has(raw) ? (raw as EmojiFilterMode) : 'allow';
}

export function normalizeNonNegativeInt(value: unknown, fallback: number): number {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? Math.max(0, Math.floor(value)) : fallback;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) {
      return fallback;
    }
    const num = Number(trimmed);
    return Number.isFinite(num) ? Math.max(0, Math.floor(num)) : fallback;
  }
  return fallback;
}

export function normalizeMentionSpamMax(value: unknown): number {
  return normalizeNonNegativeInt(value, DEFAULT_MENTION_SPAM_MAX);
}

export function normalizeMinWords(value: unknown): number {
  return normalizeNonNegativeInt(value, 0);
}

/** Normalizes any raw `ContentShieldState` record into validated canonical values. */
export function normalizeContentShieldState(
  raw: Partial<Record<keyof ContentShieldState, unknown>>,
): ContentShieldState {
  return {
    mediaMode: parseMediaFilterMode(raw.mediaMode),
    linkMode: parseLinkFilterMode(raw.linkMode),
    hideTagOnly: raw.hideTagOnly === true,
    limitMentions: raw.limitMentions === true,
    maxMentions: normalizeMentionSpamMax(raw.maxMentions),
    emojiMode: parseEmojiFilterMode(raw.emojiMode),
    maxEmojis: normalizeEmojiSpamMax(
      normalizeNonNegativeInt(raw.maxEmojis, DEFAULT_EMOJI_SPAM_MAX),
    ),
    minWords: normalizeMinWords(raw.minWords),
  };
}

function normalizeHost(hostname: string): string {
  return hostname
    .trim()
    .toLowerCase()
    .replace(/^www\./, '');
}

interface NormalizedHostSpec {
  readonly baseUrl: string;
  readonly hosts: readonly string[];
  readonly suffixes: readonly string[];
}

const hostArraySpecCache = new WeakMap<readonly string[], NormalizedHostSpec | null>();
const hostStringSpecCache = new Map<string, NormalizedHostSpec | null>();
const EMPTY_STRING_SET: ReadonlySet<string> = new Set();

function resolveHostSpec(internalHostnames: string | readonly string[]): NormalizedHostSpec | null {
  if (typeof internalHostnames === 'string') {
    if (hostStringSpecCache.has(internalHostnames)) {
      return hostStringSpecCache.get(internalHostnames) ?? null;
    }
    const normalized = normalizeHost(internalHostnames);
    const spec = normalized
      ? { baseUrl: `https://${normalized}/`, hosts: [normalized], suffixes: [`.${normalized}`] }
      : null;
    if (hostStringSpecCache.size < 64) {
      hostStringSpecCache.set(internalHostnames, spec);
    }
    return spec;
  }
  if (hostArraySpecCache.has(internalHostnames)) {
    return hostArraySpecCache.get(internalHostnames) ?? null;
  }
  const hosts: string[] = [];
  const suffixes: string[] = [];
  for (const host of internalHostnames) {
    const normalized = normalizeHost(host);
    if (normalized) {
      hosts.push(normalized);
      suffixes.push(`.${normalized}`);
    }
  }
  const baseHost = hosts[0];
  const spec = baseHost ? { baseUrl: `https://${baseHost}/`, hosts, suffixes } : null;
  hostArraySpecCache.set(internalHostnames, spec);
  return spec;
}

/**
 * Classifies an anchor `href` against one or more `internalHostnames` as
 * `'internal'` (same site or subdomain, including root-relative paths like
 * `/@user/posts/1`), `'external'` (other `http:`/`https:` host), or `'ignored'`
 * (non-navigable schemes like `mailto:`, `javascript:`, `#fragment`, or empty).
 */
export function classifyUrl(
  rawHref: string | null | undefined,
  internalHostnames: string | readonly string[],
): { readonly kind: UrlScopeKind; readonly resolvedUrl: string | null } {
  const trimmed = (rawHref ?? '').trim();
  if (!trimmed || trimmed.startsWith('#')) {
    return { kind: 'ignored', resolvedUrl: null };
  }
  const spec = resolveHostSpec(internalHostnames);
  if (!spec) {
    return { kind: 'ignored', resolvedUrl: null };
  }
  try {
    const parsed = new URL(trimmed, spec.baseUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { kind: 'ignored', resolvedUrl: null };
    }
    const targetHost = normalizeHost(parsed.hostname);
    let isInternal = false;
    for (let i = 0; i < spec.hosts.length; i++) {
      if (targetHost === spec.hosts[i] || targetHost.endsWith(spec.suffixes[i]!)) {
        isInternal = true;
        break;
      }
    }
    return {
      kind: isInternal ? 'internal' : 'external',
      resolvedUrl: parsed.href,
    };
  } catch {
    return { kind: 'ignored', resolvedUrl: null };
  }
}

const BODY_NON_TEXT_TAGS = new Set(['script', 'style', 'noscript', 'template', 'svg']);
const CHAT_EMOTE_ALT_RE = /^:[a-zA-Z0-9_+-]+:$/;
const PLAIN_TEXT_MENTION_RE = /(^|[\s([{"'])@[\p{L}\p{N}_.-]+/gu;

function stripPlainTextMentions(raw: string): { readonly text: string; readonly count: number } {
  if (!raw.includes('@')) {
    return { text: raw, count: 0 };
  }
  let count = 0;
  const text = raw.replace(PLAIN_TEXT_MENTION_RE, (_match, prefix: string) => {
    count++;
    return prefix;
  });
  return { text, count };
}

function isEmoteLabel(raw: string | null): boolean {
  const trimmed = raw?.trim() ?? '';
  return trimmed.length > 0 && (CHAT_EMOTE_ALT_RE.test(trimmed) || isEmojiOnlyText(trimmed));
}

/**
 * Shared live-chat custom-emote `<img>` heuristic covering YouTube, Kick, and Twitch
 * emote conventions (`.emoji`, `.emote`, `[data-emoji-id]`, `[data-emote-id]`,
 * `:shortcode:` alts, or Unicode-emoji alts/tooltips).
 */
export function isDefaultChatEmojiImage(img: Element): boolean {
  if (
    img.classList.contains('emoji') ||
    img.classList.contains('emote') ||
    img.hasAttribute('data-emoji-id') ||
    img.hasAttribute('data-emote-id')
  ) {
    return true;
  }
  return (
    isEmoteLabel(img.getAttribute('alt')) || isEmoteLabel(img.getAttribute('shared-tooltip-text'))
  );
}

export interface LiveChatSignalsExtractOptions {
  /** Predicate identifying custom emote `<img>` elements (defaults to `isDefaultChatEmojiImage`). */
  readonly isEmojiImage?: (img: Element) => boolean;
  /** Optional attribute whose element subtrees are skipped (e.g. `OWN_ATTR`). */
  readonly skipAttr?: string;
  /** Optional predicate whose matching element subtrees are skipped completely. */
  readonly skipElement?: (el: Element) => boolean;
  /** Optional predicate identifying `@mention` elements excluded from written word counts. */
  readonly isMentionElement?: (el: Element) => boolean;
  /** Whether to descend into open `ShadowRoot`s (defaults to `false`). */
  readonly pierceShadow?: boolean;
}

/**
 * Extracts canonical `ContentSignals` from one live-chat message body element
 * across YouTube, Kick, or Twitch.
 *
 * Returns `null` when `container` has zero visible text and zero element children
 * (e.g. an unhydrated Polymer/React row before message content mounts) so `minWords`
 * never falsely hides unhydrated rows.
 */
export function extractLiveChatMessageSignals(
  container: Element,
  options: LiveChatSignalsExtractOptions = {},
): ContentSignals | null {
  let rawWritten = '';
  let emoteCount = 0;
  let hasNonEmojiImage = false;
  let mentionCount = 0;
  let linkCount = 0;

  if (container.childElementCount === 0 && !(options.pierceShadow && container.shadowRoot)) {
    rawWritten = (container.textContent ?? '').trim();
    if (rawWritten.length === 0) {
      return null;
    }
  } else {
    const isEmojiImg = options.isEmojiImage ?? isDefaultChatEmojiImage;
    const { skipAttr, skipElement, isMentionElement, pierceShadow = false } = options;
    let firstText: string | null = null;
    let writtenParts: string[] | undefined;
    let hasContent = false;

    const walk = (node: Node, isRoot: boolean): void => {
      if (node.nodeType === Node.TEXT_NODE) {
        const trimmed = node.nodeValue?.trim();
        if (trimmed) {
          hasContent = true;
          if (firstText === null) {
            firstText = trimmed;
          } else {
            writtenParts ??= [firstText];
            writtenParts.push(trimmed);
          }
        }
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) {
        return;
      }
      const el = node as Element;
      if (
        !isRoot &&
        (BODY_NON_TEXT_TAGS.has(el.localName) ||
          (skipAttr !== undefined && el.hasAttribute(skipAttr)) ||
          skipElement?.(el) === true)
      ) {
        return;
      }
      const tag = el.localName;
      if (tag === 'img') {
        hasContent = true;
        if (isEmojiImg(el)) {
          emoteCount++;
        } else {
          hasNonEmojiImage = true;
        }
        return;
      }
      if (!isRoot && isMentionElement?.(el)) {
        hasContent = true;
        mentionCount++;
        return;
      }
      if (!isRoot && tag === 'a' && el.hasAttribute('href')) {
        hasContent = true;
        linkCount++;
        return;
      }
      for (let child = el.firstChild; child !== null; child = child.nextSibling) {
        walk(child, false);
      }
      if (pierceShadow && el.shadowRoot) {
        for (let child = el.shadowRoot.firstChild; child !== null; child = child.nextSibling) {
          walk(child, false);
        }
      }
    };

    walk(container, true);

    if (!hasContent) {
      return null;
    }
    rawWritten = writtenParts ? writtenParts.join(' ') : (firstText ?? '');
  }

  const { text: writtenText, count: plainMentionCount } = stripPlainTextMentions(rawWritten);

  return classifyContentSignals({
    writtenText,
    extraEmojiCount: emoteCount,
    hasImage: hasNonEmojiImage,
    hasVideo: false,
    isQuoted: false,
    hasLinkCard: false,
    externalLinkCount: linkCount,
    internalLinkCount: 0,
    mentionCount: mentionCount + plainMentionCount,
    hashtagCount: 0,
  });
}

export interface BodySignalExtractOptions {
  /** Site hostname(s) considered internal (e.g. `['x.com', 'twitter.com']`). */
  readonly internalHosts: string | readonly string[];
  /** Optional custom href unwrapper (e.g. Facebook `/l.php?u=` or Instagram `l.instagram.com/?u=`). */
  readonly resolveHref?: (href: string) => string | null;
  /** Optional attribute whose element subtrees are skipped (e.g. `OWN_ATTR`). */
  readonly skipAttr?: string;
  /** Optional CSS selector whose matching element subtrees are skipped. */
  readonly skipSelector?: string;
  /** Optional predicate whose matching element subtrees are skipped (neither text nor links). */
  readonly skipElement?: (el: Element) => boolean;
  /** Optional `<img alt>` reader for inline emoji images (Twemoji / Facebook emoji `<img>`s). */
  readonly readImgAlt?: (img: HTMLImageElement) => string | null;
  /** Optional custom `#hashtag` anchor classifier (defaults to trimmed text starting with `#`). */
  readonly isHashtagAnchor?: (anchor: HTMLAnchorElement, text: string, href: string) => boolean;
  /** Optional custom `@mention` anchor classifier (defaults to trimmed text starting with `@`). */
  readonly isMentionAnchor?: (anchor: HTMLAnchorElement, text: string, href: string) => boolean;
  /** Optional predicate returning true for wrapper anchors (e.g. Reddit preview links) whose children should be walked instead of treated as links. */
  readonly unwrapAnchor?: (anchor: HTMLAnchorElement, href: string) => boolean;
  /** Whether to descend into open `ShadowRoot`s (defaults to `false`). */
  readonly pierceShadow?: boolean;
}

export interface ExtractedBodySignals {
  readonly writtenText: string;
  readonly mentionCount: number;
  readonly hashtagCount: number;
  readonly externalLinkUrls: ReadonlySet<string>;
  readonly internalLinkUrls: ReadonlySet<string>;
}

/**
 * Walks one or more post body elements to extract `writtenText` (excluding
 * `#hashtags`, `@mentions`, and inline URLs) plus deduplicated tag and link counts.
 */
export function extractBodySignals(
  roots: readonly Element[],
  options: BodySignalExtractOptions,
): ExtractedBodySignals {
  const writtenParts: string[] = [];
  let externalLinkUrls: Set<string> | undefined;
  let internalLinkUrls: Set<string> | undefined;
  let mentionCount = 0;
  let hashtagCount = 0;
  const {
    internalHosts,
    resolveHref,
    skipAttr,
    skipSelector,
    skipElement,
    readImgAlt,
    isHashtagAnchor,
    isMentionAnchor,
    unwrapAnchor,
    pierceShadow = false,
  } = options;
  const visited = roots.length > 1 ? new Set<Element>() : undefined;

  const isSkipped = (el: Element): boolean =>
    BODY_NON_TEXT_TAGS.has(el.localName) ||
    Boolean(skipAttr && el.hasAttribute(skipAttr)) ||
    Boolean(skipSelector && el.matches(skipSelector)) ||
    Boolean(skipElement?.(el));

  const walk = (node: Node, isRoot: boolean): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      const trimmed = node.nodeValue?.trim();
      if (trimmed) {
        writtenParts.push(trimmed);
      }
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) {
      return;
    }
    const el = node as Element;
    if (visited) {
      if (visited.has(el)) {
        return;
      }
      visited.add(el);
    }
    if (isSkipped(el)) {
      return;
    }
    const tag = el.localName;
    if (tag === 'img' && readImgAlt) {
      const alt = readImgAlt(el as HTMLImageElement)?.trim();
      if (alt) {
        writtenParts.push(alt);
      }
      return;
    }
    if (!isRoot && tag === 'a' && el.hasAttribute('href')) {
      const anchor = el as HTMLAnchorElement;
      const href = anchor.getAttribute('href') ?? '';
      if (!unwrapAnchor?.(anchor, href)) {
        const text = (anchor.textContent ?? '').trim();
        const isHashtag = isHashtagAnchor
          ? isHashtagAnchor(anchor, text, href)
          : text.startsWith('#');
        if (isHashtag) {
          hashtagCount++;
          return;
        }
        const isMention = isMentionAnchor
          ? isMentionAnchor(anchor, text, href)
          : text.startsWith('@');
        if (isMention) {
          mentionCount++;
          return;
        }
        const targetHref = resolveHref ? (resolveHref(href) ?? href) : href;
        const { kind, resolvedUrl } = classifyUrl(targetHref, internalHosts);
        if (kind === 'external' && resolvedUrl) {
          externalLinkUrls ??= new Set();
          externalLinkUrls.add(resolvedUrl);
        } else if (kind === 'internal' && resolvedUrl) {
          internalLinkUrls ??= new Set();
          internalLinkUrls.add(resolvedUrl);
        }
        return;
      }
    }
    for (let child = el.firstChild; child !== null; child = child.nextSibling) {
      walk(child, false);
    }
    if (pierceShadow && el.shadowRoot) {
      for (let child = el.shadowRoot.firstChild; child !== null; child = child.nextSibling) {
        walk(child, false);
      }
    }
  };

  for (const root of roots) {
    walk(root, true);
  }

  return {
    writtenText: writtenParts.join(' ').replaceAll(/\s+/g, ' '),
    mentionCount,
    hashtagCount,
    externalLinkUrls: externalLinkUrls ?? EMPTY_STRING_SET,
    internalLinkUrls: internalLinkUrls ?? EMPTY_STRING_SET,
  };
}

/**
 * Computes canonical content-shield signals from a post or reply's extracted
 * entities and pre-stripped `writtenText` (body without @mentions, #hashtags,
 * or inline URLs).
 */
export function classifyContentSignals(input: ContentSignalsInput): ContentSignals {
  const { unicodeCount, hasOtherText } = classifyEmojiText(
    input.writtenText,
    Number.POSITIVE_INFINITY,
  );
  const extraEmojiCount = Math.max(0, input.extraEmojiCount ?? 0);
  const emojiCount = unicodeCount + extraEmojiCount;
  const wordCount = hasOtherText ? countWrittenWords(input.writtenText, unicodeCount === 0) : 0;
  const hasMedia = input.hasImage || input.hasVideo;
  const externalLinkCount = Math.max(0, input.externalLinkCount);
  const internalLinkCount = Math.max(0, input.internalLinkCount);
  const hasExternalLink = externalLinkCount > 0;
  const hasInternalLink = internalLinkCount > 0;
  const hasAnyLink = hasExternalLink || hasInternalLink || input.hasLinkCard;
  const mentionCount = Math.max(0, input.mentionCount);
  const hashtagCount = Math.max(0, input.hashtagCount);
  const hasNonWrittenAttachment = hasMedia || input.isQuoted || hasAnyLink;

  const isMediaOnly = hasMedia && !input.isQuoted && !hasAnyLink && wordCount === 0;
  const isTagOnly =
    (hashtagCount > 0 || mentionCount > 0) && wordCount === 0 && !hasNonWrittenAttachment;
  const isEmojiOnly =
    emojiCount > 0 &&
    wordCount === 0 &&
    hashtagCount === 0 &&
    mentionCount === 0 &&
    !hasNonWrittenAttachment &&
    !hasOtherText;

  return {
    hasImage: input.hasImage,
    hasVideo: input.hasVideo,
    hasMedia,
    isMediaOnly,
    externalLinkCount,
    internalLinkCount,
    hasExternalLink,
    hasInternalLink,
    hasAnyLink,
    mentionCount,
    hashtagCount,
    isTagOnly,
    emojiCount,
    isEmojiOnly,
    wordCount,
  };
}

/** Returns the first matching hide reason for `signals` under `state`, or `null` if allowed. */
export function evaluateContentShields(
  signals: ContentSignals,
  state: ContentShieldState,
  capabilities?: readonly ContentShieldCapability[],
): ContentHideReason | null {
  if (state.mediaMode !== 'allow' && hasShieldCapability(capabilities, 'media')) {
    if (state.mediaMode === 'all' && signals.hasMedia) {
      return signals.isMediaOnly ? 'media-only' : 'media';
    }
    if (state.mediaMode === 'media-only' && signals.isMediaOnly) {
      return 'media-only';
    }
  }
  if (state.linkMode !== 'allow' && hasShieldCapability(capabilities, 'links')) {
    if (state.linkMode === 'external' && signals.hasExternalLink) {
      return 'external-link';
    }
    if (state.linkMode === 'all' && signals.hasAnyLink) {
      return signals.hasExternalLink ? 'external-link' : 'internal-link';
    }
  }
  if (state.hideTagOnly && signals.isTagOnly && hasShieldCapability(capabilities, 'tagOnly')) {
    return 'tag-only';
  }
  if (
    state.limitMentions &&
    signals.mentionCount > state.maxMentions &&
    hasShieldCapability(capabilities, 'mentions')
  ) {
    return 'mention-spam';
  }
  if (state.emojiMode !== 'allow' && hasShieldCapability(capabilities, 'emojis')) {
    if (state.emojiMode === 'emoji-only' && signals.isEmojiOnly) {
      return 'emoji-only';
    }
    if (state.emojiMode === 'limit' && signals.emojiCount > state.maxEmojis) {
      return 'emoji-spam';
    }
  }
  if (
    state.minWords > 0 &&
    signals.wordCount < state.minWords &&
    hasShieldCapability(capabilities, 'minWords')
  ) {
    return 'short';
  }
  return null;
}

/** True when at least one content shield in `state` is active. */
export function hasActiveContentShields(
  state: ContentShieldState,
  capabilities?: readonly ContentShieldCapability[],
): boolean {
  return countActiveContentShields(state, capabilities) > 0;
}

/** Counts how many distinct shield dimensions are currently enabled in `state`. */
export function countActiveContentShields(
  state: ContentShieldState,
  capabilities?: readonly ContentShieldCapability[],
): number {
  let count = 0;
  if (state.mediaMode !== 'allow' && hasShieldCapability(capabilities, 'media')) {
    count++;
  }
  if (state.linkMode !== 'allow' && hasShieldCapability(capabilities, 'links')) {
    count++;
  }
  if (state.hideTagOnly && hasShieldCapability(capabilities, 'tagOnly')) {
    count++;
  }
  if (state.limitMentions && hasShieldCapability(capabilities, 'mentions')) {
    count++;
  }
  if (state.emojiMode !== 'allow' && hasShieldCapability(capabilities, 'emojis')) {
    count++;
  }
  if (state.minWords > 0 && hasShieldCapability(capabilities, 'minWords')) {
    count++;
  }
  return count;
}

/** True when two `ContentShieldState` values have identical fields. */
export function sameContentShieldState(a: ContentShieldState, b: ContentShieldState): boolean {
  return (
    a.mediaMode === b.mediaMode &&
    a.linkMode === b.linkMode &&
    a.hideTagOnly === b.hideTagOnly &&
    a.limitMentions === b.limitMentions &&
    a.maxMentions === b.maxMentions &&
    a.emojiMode === b.emojiMode &&
    a.maxEmojis === b.maxEmojis &&
    a.minWords === b.minWords
  );
}

function sameEffectiveShieldState(
  a: ContentShieldState,
  b: ContentShieldState,
  capabilities?: readonly ContentShieldCapability[],
): boolean {
  return (
    (!hasShieldCapability(capabilities, 'media') || a.mediaMode === b.mediaMode) &&
    (!hasShieldCapability(capabilities, 'links') || a.linkMode === b.linkMode) &&
    (!hasShieldCapability(capabilities, 'tagOnly') || a.hideTagOnly === b.hideTagOnly) &&
    (!hasShieldCapability(capabilities, 'mentions') ||
      (a.limitMentions === b.limitMentions &&
        (!a.limitMentions || a.maxMentions === b.maxMentions))) &&
    (!hasShieldCapability(capabilities, 'emojis') ||
      (a.emojiMode === b.emojiMode && (a.emojiMode !== 'limit' || a.maxEmojis === b.maxEmojis))) &&
    (!hasShieldCapability(capabilities, 'minWords') || a.minWords === b.minWords)
  );
}

/** Returns the matching preset id when `state` equals a built-in preset, else `'custom'`. */
export function detectContentShieldPreset(
  state: ContentShieldState,
  capabilities?: readonly ContentShieldCapability[],
): ContentShieldPresetId | 'custom' {
  for (const preset of CONTENT_SHIELD_PRESETS) {
    if (sameEffectiveShieldState(state, preset.state, capabilities)) {
      return preset.id;
    }
  }
  return 'custom';
}

/** Produces a calm, plain-English summary of active shields for `nounPlural` (e.g. `'posts'`). */
export function summarizeContentShields(
  state: ContentShieldState,
  nounPlural = 'posts',
  mutedWordCount = 0,
  capabilities?: readonly ContentShieldCapability[],
): string {
  const clauses = formatShieldClauses(state, capabilities, 'words');
  if (mutedWordCount > 0) {
    clauses.push(`${mutedWordCount} muted ${mutedWordCount === 1 ? 'word' : 'words'}`);
  }
  if (clauses.length === 0) {
    const scopeLabel = isFullCapabilitySet(capabilities) ? `organic ${nounPlural}` : nounPlural;
    return `Allowing all ${scopeLabel}. Pick a preset or tune any shield below.`;
  }
  return `Hiding ${nounPlural} with ${clauses.join(' · ')}.`;
}

/**
 * Lightweight, site-scoped live counter reporting how many items each content
 * shield scope (`'posts'`, `'replies'`, etc.) is currently hiding on the active
 * tab, shared with `ContentShields` via `WeakMap<object, ContentShieldTracker>`.
 */
export class ContentShieldTracker {
  readonly #counts = new Map<string, number>();
  readonly #listeners = new Listeners(createLogger('content-shields'));
  #version = 0;

  version(): number {
    return this.#version;
  }

  countFor(scopeId: string): number {
    return this.#counts.get(scopeId) ?? 0;
  }

  hasReported(scopeId: string): boolean {
    return this.#counts.has(scopeId);
  }

  #notify(): void {
    this.#version++;
    this.#listeners.emit();
  }

  setScopeCount(scopeId: string, count: number): void {
    const normalized = Math.max(0, Math.floor(count));
    if (this.#counts.get(scopeId) === normalized) {
      return;
    }
    this.#counts.set(scopeId, normalized);
    this.#notify();
  }

  clearScope(scopeId: string): void {
    if (!this.#counts.delete(scopeId)) {
      return;
    }
    this.#notify();
  }

  onChange(listener: () => void): () => void {
    return this.#listeners.add(listener);
  }
}

const shieldTrackersByData = new WeakMap<object, ContentShieldTracker>();

export function getContentShieldTracker(data: object): ContentShieldTracker {
  const owner = resolveDataOwner(data);
  let tracker = shieldTrackersByData.get(owner);
  if (!tracker) {
    tracker = new ContentShieldTracker();
    shieldTrackersByData.set(owner, tracker);
  }
  return tracker;
}
