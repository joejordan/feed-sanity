// Reusable option-spec builder, state reader/writer, and reactive watcher for
// site-agnostic Content Shields (media, links, tag-only, @mentions, emojis, min words).

import type {
  ContentHideReason,
  ContentShieldState,
  ContentSignals,
  EmojiFilterMode,
  LinkFilterMode,
  MediaFilterMode,
} from '../../core/content-signals';
import type { OptionSpec, Options, OptionValue } from '../../core/options';
import type { Scope } from '../../core/scope';
import type { FilterableItem, ItemEvaluationResult } from './item-filters';
import {
  DEFAULT_CONTENT_SHIELD_STATE,
  DEFAULT_MENTION_SPAM_MAX,
  evaluateContentShields,
  getContentShieldTracker,
  hasActiveContentShields,
  normalizeContentShieldState,
  sameContentShieldState,
} from '../../core/content-signals';
import { DEFAULT_EMOJI_SPAM_MAX } from '../../core/emoji';
import { watchOptionScope } from '../../core/options';
import { parseKeywords } from './apply-filter-outcome';
import { DEFAULT_MAX_TALLY_IDS, trimFifo } from './page-tally';

export interface ContentShieldOptionKeys {
  readonly mediaMode: string;
  readonly linkMode: string;
  readonly hideTagOnly: string;
  readonly limitMentions: string;
  readonly maxMentions: string;
  readonly emojiMode: string;
  readonly maxEmojis: string;
  readonly minWords: string;
  readonly keywords?: string;
}

export interface ContentShieldScopeConfig {
  readonly id: string;
  readonly label: string;
  readonly nounSingular: string;
  readonly nounPlural: string;
  readonly keys: ContentShieldOptionKeys;
  /** Optional boolean option key allowing this scope to inherit the primary scope's shields. */
  readonly matchPrimaryKey?: string;
  readonly matchPrimaryLabel?: string;
}

export interface ContentShieldsConfig {
  readonly siteName: string;
  readonly scopes: readonly ContentShieldScopeConfig[];
}

export interface ModeChoice<T extends string> {
  readonly value: T;
  readonly label: string;
}

/** Upper bound for the minimum written-words shield control shared by Settings and quick popovers. */
export const MAX_MIN_WORDS_CAP = 50;

export const MEDIA_MODE_CHOICES: readonly ModeChoice<MediaFilterMode>[] = [
  { value: 'allow', label: 'Allow' },
  { value: 'media-only', label: 'Media-only' },
  { value: 'all', label: 'All media' },
];

export const LINK_MODE_CHOICES: readonly ModeChoice<LinkFilterMode>[] = [
  { value: 'allow', label: 'Allow' },
  { value: 'external', label: 'External' },
  { value: 'all', label: 'All links' },
];

export const EMOJI_MODE_CHOICES: readonly ModeChoice<EmojiFilterMode>[] = [
  { value: 'allow', label: 'Allow' },
  { value: 'emoji-only', label: 'Emoji-only' },
  { value: 'limit', label: 'Limit' },
];

/** Builds a single-scope `'posts'` `ContentShieldsConfig` for sites without separate reply scopes. */
export function singleScopeShieldsConfig(
  siteName: string,
  keys: ContentShieldOptionKeys,
  label = 'Posts',
): ContentShieldsConfig {
  return {
    siteName,
    scopes: [
      {
        id: 'posts',
        label,
        nounSingular: 'post',
        nounPlural: 'posts',
        keys,
      },
    ],
  };
}

export interface ShieldScopeTally {
  readonly set: (element: HTMLElement, id: string | null | undefined, hidden: boolean) => void;
  readonly unmount: (element: HTMLElement) => void;
  readonly clear: () => void;
  readonly flush: () => void;
  readonly controllerHooks: <Item extends FilterableItem, BuiltIn>(
    isShield: (result: ItemEvaluationResult<BuiltIn>) => boolean,
  ) => {
    readonly onEvaluated: (item: Item, result: ItemEvaluationResult<BuiltIn>) => void;
    readonly onForgotten: (item: Item) => void;
    readonly onClearTally: () => void;
    readonly onFlush: () => void;
  };
}

/**
 * Tracks cumulative per-scope Content Shield hidden counts (migrating temporary
 * element keys to stable item IDs so virtualized unmounts preserve page counts)
 * and publishes updates to `ContentShieldTracker`.
 */
export function createShieldScopeTally(
  data: object,
  scope: Scope,
  scopeId = 'posts',
  maxIds = DEFAULT_MAX_TALLY_IDS,
): ShieldScopeTally {
  const tracker = getContentShieldTracker(data);
  const hidden = new Set<string | HTMLElement>();
  const cap = Math.max(1, maxIds);

  const flush = (): void => {
    if (!scope.disposed) {
      tracker.setScopeCount(scopeId, hidden.size);
    }
  };

  scope.add(() => {
    hidden.clear();
    tracker.clearScope(scopeId);
  });

  const set = (element: HTMLElement, id: string | null | undefined, isHidden: boolean): void => {
    const stableId = id || null;
    const key: string | HTMLElement = stableId ?? element;
    if (stableId !== null) {
      hidden.delete(element);
    }
    if (isHidden) {
      hidden.add(key);
      trimFifo(hidden, cap);
    } else {
      hidden.delete(key);
    }
  };

  const unmount = (element: HTMLElement): void => {
    hidden.delete(element);
  };

  const clear = (): void => {
    hidden.clear();
  };

  return {
    set,
    unmount,
    clear,
    flush,
    controllerHooks: (isShield) => ({
      onEvaluated: (item, result) => {
        const stableId = !result.ephemeral && item.id ? item.id : null;
        const shieldHidden = isShield(result);
        if (shieldHidden || item.pending !== true || stableId === null) {
          set(item.element, stableId, shieldHidden);
        }
      },
      onForgotten: (item) => {
        unmount(item.element);
      },
      onClearTally: clear,
      onFlush: flush,
    }),
  };
}

/** Builds canonical `ContentShieldOptionKeys` from a prefix like `'ts_posts'` or `'ts_replies'`. */
export function contentShieldKeys(prefix: string, keywordsKey?: string): ContentShieldOptionKeys {
  return {
    mediaMode: `${prefix}_media_mode`,
    linkMode: `${prefix}_link_mode`,
    hideTagOnly: `${prefix}_hide_tag_only`,
    limitMentions: `${prefix}_limit_mentions`,
    maxMentions: `${prefix}_max_mentions`,
    emojiMode: `${prefix}_emoji_mode`,
    maxEmojis: `${prefix}_emoji_spam_max`,
    minWords: `${prefix}_min_words`,
    ...(keywordsKey ? { keywords: keywordsKey } : {}),
  };
}

/**
 * Generates standard `hiddenInList: true` `OptionSpec` entries for one content
 * shield scope so values persist in standard `Options`, sync live across tabs,
 * and participate in Backup & Reset while rendering cleanly inside `ContentShields`.
 */
export function buildContentShieldOptionSpecs(
  keys: ContentShieldOptionKeys,
  meta: {
    readonly section: string;
    readonly group: string;
    readonly nounSingular: string;
    readonly nounPlural: string;
  },
): Record<string, OptionSpec> {
  const { section, group, nounSingular, nounPlural } = meta;
  const base = { section, group, hiddenInList: true } as const;
  const specs: Record<string, OptionSpec> = {
    [keys.mediaMode]: {
      ...base,
      title: `Photos & videos (${nounPlural})`,
      description: `Control whether ${nounPlural} with photos or videos are allowed, hidden when media-only, or hidden completely.`,
      keywords: ['image', 'images', 'photo', 'video', 'videos', 'media', 'meme', nounPlural],
      default: DEFAULT_CONTENT_SHIELD_STATE.mediaMode,
      choices: MEDIA_MODE_CHOICES,
    },
    [keys.linkMode]: {
      ...base,
      title: `Links (${nounPlural})`,
      description: `Hide ${nounPlural} containing external links or any internal/external link.`,
      keywords: ['link', 'links', 'url', 'external', 'internal', 'card', nounPlural],
      default: DEFAULT_CONTENT_SHIELD_STATE.linkMode,
      choices: LINK_MODE_CHOICES,
    },
    [keys.hideTagOnly]: {
      ...base,
      title: `Hide tag-only ${nounPlural}`,
      description: `Hide ${nounPlural} containing only #hashtags or @mentions with no written text.`,
      keywords: ['tag', 'tags', 'hashtag', 'hashtags', 'mention', 'spam', nounPlural],
      default: DEFAULT_CONTENT_SHIELD_STATE.hideTagOnly,
    },
    [keys.limitMentions]: {
      ...base,
      title: `Block @mention spam (${nounPlural})`,
      description: `Hide ${nounPlural} tagging more than the allowed number of accounts.`,
      keywords: ['mention', 'mentions', 'at', 'spam', 'spammer', 'tag', nounPlural],
      default: DEFAULT_CONTENT_SHIELD_STATE.limitMentions,
    },
    [keys.maxMentions]: {
      ...base,
      title: `Max @mentions per ${nounSingular}`,
      description: `Hide ${nounPlural} tagging more than this many accounts (default ${DEFAULT_MENTION_SPAM_MAX}).`,
      keywords: ['mention', 'mentions', 'at', 'limit', 'max', 'threshold', nounPlural],
      default: DEFAULT_MENTION_SPAM_MAX,
    },
    [keys.emojiMode]: {
      ...base,
      title: `Emojis (${nounPlural})`,
      description: `Hide emoji-only ${nounPlural} or ${nounPlural} exceeding the allowed emoji limit.`,
      keywords: ['emoji', 'emojis', 'spam', 'icons', nounPlural],
      default: DEFAULT_CONTENT_SHIELD_STATE.emojiMode,
      choices: EMOJI_MODE_CHOICES,
    },
    [keys.maxEmojis]: {
      ...base,
      title: `Max emojis per ${nounSingular}`,
      description: `Hide ${nounPlural} containing more than this many Unicode emojis (default ${DEFAULT_EMOJI_SPAM_MAX}).`,
      keywords: ['emoji', 'spam', 'limit', 'max', 'threshold', nounPlural],
      default: DEFAULT_EMOJI_SPAM_MAX,
    },
    [keys.minWords]: {
      ...base,
      title: `Minimum written words per ${nounSingular}`,
      description: `Hide ${nounPlural} with fewer than this many written words (ignores @mentions, #hashtags, links, and emojis; 0 disables).`,
      keywords: ['words', 'short', 'filler', 'length', 'quality', nounPlural],
      default: 0,
    },
  };
  if (keys.keywords) {
    specs[keys.keywords] = {
      ...base,
      title: `Muted words (${nounPlural})`,
      description: `One word or phrase per line (case-insensitive). Hides matching ${nounPlural}.`,
      keywords: ['mute', 'words', 'keywords', 'blocklist', nounPlural],
      default: '',
      multiline: true,
    };
  }
  return specs;
}

/** Reads a canonical `ContentShieldState` snapshot from `options` using `keys`. */
export function readContentShieldState(
  options: Pick<Options, 'get'>,
  keys: ContentShieldOptionKeys,
): ContentShieldState {
  return normalizeContentShieldState({
    mediaMode: options.get(keys.mediaMode),
    linkMode: options.get(keys.linkMode),
    hideTagOnly: options.get(keys.hideTagOnly),
    limitMentions: options.get(keys.limitMentions),
    maxMentions: options.get(keys.maxMentions),
    emojiMode: options.get(keys.emojiMode),
    maxEmojis: options.get(keys.maxEmojis),
    minWords: options.get(keys.minWords),
  });
}

/** Reads and parses the optional muted-keywords list for `keys`. */
export function readContentShieldKeywords(
  options: Pick<Options, 'get'>,
  keys: ContentShieldOptionKeys,
): string[] {
  return keys.keywords ? parseKeywords(String(options.get(keys.keywords) ?? '')) : [];
}

/** Writes changed fields of `state` to `options` using `keys`, skipping unchanged values. */
export async function writeContentShieldState(
  options: Pick<Options, 'get' | 'set'>,
  keys: ContentShieldOptionKeys,
  state: ContentShieldState,
): Promise<void> {
  const entries: readonly (readonly [string, OptionValue])[] = [
    [keys.mediaMode, state.mediaMode],
    [keys.linkMode, state.linkMode],
    [keys.hideTagOnly, state.hideTagOnly],
    [keys.limitMentions, state.limitMentions],
    [keys.maxMentions, state.maxMentions],
    [keys.emojiMode, state.emojiMode],
    [keys.maxEmojis, state.maxEmojis],
    [keys.minWords, state.minWords],
  ];
  const writes: Promise<void>[] = [];
  for (const [key, value] of entries) {
    if (options.get(key) !== value) {
      writes.push(options.set(key, value));
    }
  }
  await Promise.all(writes);
}

export type ContentShieldHideReason = ContentHideReason | 'keyword';

const CONTENT_HIDE_REASON_SET: ReadonlySet<string> = new Set<ContentHideReason>([
  'media-only',
  'media',
  'external-link',
  'internal-link',
  'tag-only',
  'mention-spam',
  'emoji-only',
  'emoji-spam',
  'short',
]);

/** Returns true when `reason` came from a Content Shield (or muted keywords when `includeKeyword` is true). */
export function isContentShieldReason(reason: string | null, includeKeyword = true): boolean {
  if (reason === null) {
    return false;
  }
  return CONTENT_HIDE_REASON_SET.has(reason) || (includeKeyword && reason === 'keyword');
}

/**
 * Builds a patch handler for in-page filter bars/docks that skips no-op writes
 * when not paused, clears pause state on any edit, and writes through `binding`.
 */
export function createShieldPatchHandler(
  binding: ContentShieldScopeBinding,
  isPaused: () => boolean,
  clearPaused: () => void,
): (patch: (current: ContentShieldState) => ContentShieldState) => void {
  return (patch) => {
    const cur = binding.getState();
    const next = patch(cur);
    if (!isPaused() && sameContentShieldState(cur, next)) {
      return;
    }
    clearPaused();
    void binding.writeOwnState(next);
  };
}

/**
 * Evaluates Content Shields and muted keywords lazily: reads `readSignals()`
 * only when at least one shield is active, and `readLowerText()` only when
 * muted keywords are configured.
 */
export function classifyContentShieldItem(
  state: ContentShieldState,
  keywords: readonly string[],
  readSignals: (() => ContentSignals) | undefined,
  readLowerText: () => string,
): ContentShieldHideReason | null {
  if (readSignals && hasActiveContentShields(state)) {
    const shieldReason = evaluateContentShields(readSignals(), state);
    if (shieldReason !== null) {
      return shieldReason;
    }
  }
  if (keywords.length > 0) {
    const lower = readLowerText();
    if (keywords.some((word) => lower.includes(word))) {
      return 'keyword';
    }
  }
  return null;
}

export interface ContentShieldScopeBinding {
  readonly getState: () => ContentShieldState;
  readonly getKeywords: () => readonly string[];
  readonly isMatchingPrimary: () => boolean;
  /** Writes a shield patch to this scope's own keys, detaching `matchPrimaryKey` if enabled. */
  readonly writeOwnState: (next: ContentShieldState) => Promise<void>;
}

/**
 * Binds a Content Shield scope's option watchers—including optional
 * `matchPrimaryKey` inheritance that subscribes to `primaryKeys` ONLY while
 * inheritance is enabled (zero wasted work when turned off).
 */
export function bindContentShieldScope(
  options: Pick<Options, 'get' | 'set' | 'watch'>,
  scope: Scope,
  config: {
    readonly keys: ContentShieldOptionKeys;
    readonly matchPrimaryKey?: string;
    readonly primaryKeys?: ContentShieldOptionKeys;
    readonly onChange: () => void;
  },
): ContentShieldScopeBinding {
  let matchPrimary = false;
  let primaryState: ContentShieldState = DEFAULT_CONTENT_SHIELD_STATE;
  let ownState: ContentShieldState = readContentShieldState(options, config.keys);
  let keywords: readonly string[] = readContentShieldKeywords(options, config.keys);
  let batching = false;
  let ready = false;

  const notifyIfReady = (): void => {
    if (ready && !batching && !scope.disposed) {
      config.onChange();
    }
  };

  if (config.matchPrimaryKey && config.primaryKeys) {
    const primaryKeys = config.primaryKeys;
    watchOptionScope(options, scope, config.matchPrimaryKey, (matchScope) => {
      matchPrimary = true;
      primaryState = readContentShieldState(options, primaryKeys);
      matchScope.add(
        watchContentShieldOptions(options, primaryKeys, {
          onState: (next) => {
            primaryState = next;
            notifyIfReady();
          },
        }),
      );
      matchScope.add(() => {
        matchPrimary = false;
        notifyIfReady();
      });
      notifyIfReady();
    });
  }

  scope.add(
    watchContentShieldOptions(options, config.keys, {
      onState: (next) => {
        ownState = next;
        if (!matchPrimary) {
          notifyIfReady();
        }
      },
      onKeywords: (next) => {
        keywords = next;
        notifyIfReady();
      },
    }),
  );

  ready = true;

  return {
    getState: () => (matchPrimary ? primaryState : ownState),
    getKeywords: () => keywords,
    isMatchingPrimary: () => matchPrimary,
    writeOwnState: async (next) => {
      const wasMatching = matchPrimary;
      ownState = next;
      matchPrimary = false;
      let pending: Promise<unknown>;
      batching = true;
      try {
        const writes: Promise<void>[] = [writeContentShieldState(options, config.keys, next)];
        if (wasMatching && config.matchPrimaryKey) {
          writes.push(options.set(config.matchPrimaryKey, false));
        }
        pending = Promise.all(writes);
      } finally {
        batching = false;
      }
      notifyIfReady();
      await pending;
    },
  };
}

/** Lists all option keys belonging to `keys` (for subscriptions / watchers). */
export function listContentShieldOptionKeys(keys: ContentShieldOptionKeys): string[] {
  return [
    keys.mediaMode,
    keys.linkMode,
    keys.hideTagOnly,
    keys.limitMentions,
    keys.maxMentions,
    keys.emojiMode,
    keys.maxEmojis,
    keys.minWords,
    ...(keys.keywords ? [keys.keywords] : []),
  ];
}

/**
 * Watches all shield keys (and optional `keys.keywords`) on `options`, skipping
 * each watcher's synchronous initial emission to avoid 8× startup replay storms.
 * Callers should read initial state once via `readContentShieldState` and
 * `parseKeywords(String(options.get(keys.keywords) ?? ''))`.
 */
export function watchContentShieldOptions(
  options: Pick<Options, 'get' | 'watch'>,
  keys: ContentShieldOptionKeys,
  handlers: {
    readonly onState: (next: ContentShieldState) => void;
    readonly onKeywords?: (next: readonly string[]) => void;
  },
): () => void {
  const stops: Array<() => void> = [];
  for (const key of listContentShieldOptionKeys(keys)) {
    const isKeywordsKey = Boolean(keys.keywords && key === keys.keywords);
    if (isKeywordsKey && !handlers.onKeywords) {
      continue;
    }
    let initialized = false;
    stops.push(
      options.watch(key, (val) => {
        if (!initialized) {
          initialized = true;
          return;
        }
        if (isKeywordsKey) {
          handlers.onKeywords?.(parseKeywords(String(val)));
          return;
        }
        handlers.onState(readContentShieldState(options, keys));
      }),
    );
  }
  return () => {
    for (const stop of stops) {
      stop();
    }
  };
}
