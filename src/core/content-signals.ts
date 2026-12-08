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

/**
 * Classifies an anchor `href` against `currentHostname` as `'internal'` (same
 * site or subdomain, including root-relative paths like `/@user/posts/1`),
 * `'external'` (other `http:`/`https:` host), or `'ignored'` (non-navigable
 * schemes like `mailto:`, `javascript:`, `#fragment`, or empty strings).
 */
export function classifyUrl(
  rawHref: string | null | undefined,
  currentHostname: string,
): { readonly kind: UrlScopeKind; readonly resolvedUrl: string | null } {
  const trimmed = (rawHref ?? '').trim();
  if (!trimmed || trimmed.startsWith('#')) {
    return { kind: 'ignored', resolvedUrl: null };
  }
  const siteHost = normalizeHost(currentHostname);
  if (!siteHost) {
    return { kind: 'ignored', resolvedUrl: null };
  }
  try {
    const parsed = new URL(trimmed, `https://${siteHost}/`);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { kind: 'ignored', resolvedUrl: null };
    }
    const targetHost = normalizeHost(parsed.hostname);
    const isInternal = targetHost === siteHost || targetHost.endsWith(`.${siteHost}`);
    return {
      kind: isInternal ? 'internal' : 'external',
      resolvedUrl: parsed.href,
    };
  } catch {
    return { kind: 'ignored', resolvedUrl: null };
  }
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

function sameShieldState(a: ContentShieldState, b: ContentShieldState): boolean {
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
  readonly #states = new Map<string, ContentShieldState>();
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
    const removedCount = this.#counts.delete(scopeId);
    const removedState = this.#states.delete(scopeId);
    if (!removedCount && !removedState) {
      return;
    }
    this.#notify();
  }

  stateFor(scopeId: string): ContentShieldState | undefined {
    return this.#states.get(scopeId);
  }

  setScopeState(scopeId: string, state: ContentShieldState): void {
    const prev = this.#states.get(scopeId);
    if (prev && sameShieldState(prev, state)) {
      return;
    }
    this.#states.set(scopeId, state);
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
