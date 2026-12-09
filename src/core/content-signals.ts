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
  /** Post/reply body with @mentions, #hashtags, and inline URLs already excluded. */
  readonly writtenText: string;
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
  const { unicodeCount: emojiCount, hasOtherText } = classifyEmojiText(
    input.writtenText,
    Number.POSITIVE_INFINITY,
  );
  const wordCount = countWrittenWords(input.writtenText, emojiCount === 0);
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
): ContentHideReason | null {
  if (state.mediaMode === 'all' && signals.hasMedia) {
    return signals.isMediaOnly ? 'media-only' : 'media';
  }
  if (state.mediaMode === 'media-only' && signals.isMediaOnly) {
    return 'media-only';
  }
  if (state.linkMode === 'external' && signals.hasExternalLink) {
    return 'external-link';
  }
  if (state.linkMode === 'all' && signals.hasAnyLink) {
    return signals.hasExternalLink ? 'external-link' : 'internal-link';
  }
  if (state.hideTagOnly && signals.isTagOnly) {
    return 'tag-only';
  }
  if (state.limitMentions && signals.mentionCount > state.maxMentions) {
    return 'mention-spam';
  }
  if (state.emojiMode === 'emoji-only' && signals.isEmojiOnly) {
    return 'emoji-only';
  }
  if (state.emojiMode === 'limit' && signals.emojiCount > state.maxEmojis) {
    return 'emoji-spam';
  }
  if (state.minWords > 0 && signals.wordCount < state.minWords) {
    return 'short';
  }
  return null;
}

/** True when at least one content shield in `state` is active. */
export function hasActiveContentShields(state: ContentShieldState): boolean {
  return countActiveContentShields(state) > 0;
}

/** Counts how many distinct shield dimensions are currently enabled in `state`. */
export function countActiveContentShields(state: ContentShieldState): number {
  let count = 0;
  if (state.mediaMode !== 'allow') {
    count++;
  }
  if (state.linkMode !== 'allow') {
    count++;
  }
  if (state.hideTagOnly) {
    count++;
  }
  if (state.limitMentions) {
    count++;
  }
  if (state.emojiMode !== 'allow') {
    count++;
  }
  if (state.minWords > 0) {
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

function sameEffectiveShieldState(a: ContentShieldState, b: ContentShieldState): boolean {
  return (
    a.mediaMode === b.mediaMode &&
    a.linkMode === b.linkMode &&
    a.hideTagOnly === b.hideTagOnly &&
    a.limitMentions === b.limitMentions &&
    (!a.limitMentions || a.maxMentions === b.maxMentions) &&
    a.emojiMode === b.emojiMode &&
    (a.emojiMode !== 'limit' || a.maxEmojis === b.maxEmojis) &&
    a.minWords === b.minWords
  );
}

/** Returns the matching preset id when `state` equals a built-in preset, else `'custom'`. */
export function detectContentShieldPreset(
  state: ContentShieldState,
): ContentShieldPresetId | 'custom' {
  for (const preset of CONTENT_SHIELD_PRESETS) {
    if (sameEffectiveShieldState(state, preset.state)) {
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
): string {
  const clauses: string[] = [];
  if (state.mediaMode === 'media-only') {
    clauses.push('media-only');
  } else if (state.mediaMode === 'all') {
    clauses.push('all photos & videos');
  }
  if (state.linkMode === 'external') {
    clauses.push('external links');
  } else if (state.linkMode === 'all') {
    clauses.push('all links');
  }
  if (state.hideTagOnly) {
    clauses.push('tag-only');
  }
  if (state.limitMentions) {
    clauses.push(`> ${state.maxMentions} @mentions`);
  }
  if (state.emojiMode === 'emoji-only') {
    clauses.push('emoji-only');
  } else if (state.emojiMode === 'limit') {
    clauses.push(`> ${state.maxEmojis} emojis`);
  }
  if (state.minWords > 0) {
    clauses.push(`< ${state.minWords} words`);
  }
  if (mutedWordCount > 0) {
    clauses.push(`${mutedWordCount} muted ${mutedWordCount === 1 ? 'word' : 'words'}`);
  }
  if (clauses.length === 0) {
    return `Allowing all organic ${nounPlural}. Pick a preset or tune any shield below.`;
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
