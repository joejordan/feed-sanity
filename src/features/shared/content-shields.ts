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
import {
  DEFAULT_CONTENT_SHIELD_STATE,
  DEFAULT_MENTION_SPAM_MAX,
  evaluateContentShields,
  hasActiveContentShields,
  normalizeContentShieldState,
  sameContentShieldState,
} from '../../core/content-signals';
import { DEFAULT_EMOJI_SPAM_MAX } from '../../core/emoji';
import { watchOptionScope } from '../../core/options';
import { parseKeywords } from './apply-filter-outcome';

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

/** Builds a single-scope `ContentShieldsConfig` (defaults to `'posts'` for feed-only sites). */
export function singleScopeShieldsConfig(
  siteName: string,
  keys: ContentShieldOptionKeys,
  label = 'Posts',
  meta?: {
    readonly id?: string;
    readonly nounSingular?: string;
    readonly nounPlural?: string;
  },
): ContentShieldsConfig {
  return {
    siteName,
    scopes: [
      {
        id: meta?.id ?? 'posts',
        label,
        nounSingular: meta?.nounSingular ?? 'post',
        nounPlural: meta?.nounPlural ?? 'posts',
        keys,
      },
    ],
  };
}

/** Builds a two-scope (`Feed Posts` + thread `Comments`/`Replies`) `ContentShieldsConfig`. */
export function dualScopeShieldsConfig(opts: {
  readonly siteName: string;
  readonly postKeys: ContentShieldOptionKeys;
  readonly threadScopeId: 'comments' | 'replies';
  readonly threadLabel: string;
  readonly threadNounSingular: string;
  readonly threadNounPlural: string;
  readonly threadKeys: ContentShieldOptionKeys;
  readonly matchPrimaryKey: string;
}): ContentShieldsConfig {
  return {
    siteName: opts.siteName,
    scopes: [
      {
        id: 'posts',
        label: 'Feed Posts',
        nounSingular: 'post',
        nounPlural: 'posts',
        keys: opts.postKeys,
      },
      {
        id: opts.threadScopeId,
        label: opts.threadLabel,
        nounSingular: opts.threadNounSingular,
        nounPlural: opts.threadNounPlural,
        keys: opts.threadKeys,
        matchPrimaryKey: opts.matchPrimaryKey,
        matchPrimaryLabel: 'Use the same shields as Feed Posts',
      },
    ],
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

/**
 * Generates standard `OptionSpec` entries for a thread scope (comments/replies):
 * the optional hidden `matchPrimaryKey` toggle, all `ContentShieldOptionKeys`
 * specs, and the inline filter bar toggle under `'Comments' / 'Thread Reading Aids'`.
 */
export function buildThreadShieldOptionSpecs(opts: {
  readonly keys: ContentShieldOptionKeys;
  readonly matchPrimaryKey?: string;
  readonly showFilterBarKey: string;
  readonly nounSingular: string;
  readonly nounPlural: string;
  readonly matchDescription?: string;
  readonly barTitle: string;
  readonly barDescription: string;
}): Record<string, OptionSpec> {
  return {
    ...(opts.matchPrimaryKey
      ? {
          [opts.matchPrimaryKey]: {
            section: 'Filtering',
            group: 'Content shields',
            hiddenInList: true,
            title: `Use the same shields as Feed Posts for ${opts.nounPlural}`,
            description:
              opts.matchDescription ??
              `Automatically mirror your Feed Posts content shields onto ${opts.nounPlural} instead of tuning them separately.`,
            keywords: [opts.nounPlural, 'posts', 'mirror', 'sync', 'same', 'shields'],
            default: false,
          },
        }
      : {}),
    ...buildContentShieldOptionSpecs(opts.keys, {
      section: 'Filtering',
      group: 'Content shields',
      nounSingular: opts.nounSingular,
      nounPlural: opts.nounPlural,
    }),
    [opts.showFilterBarKey]: {
      section: 'Comments',
      group: 'Thread Reading Aids',
      title: opts.barTitle,
      description: opts.barDescription,
      keywords: ['bar', 'banner', 'reveal', 'toggle', opts.nounPlural, 'toolbar', 'dock'],
      default: true,
    },
  };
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

/** Builds an option-patch record representing `state` under `keys`. */
function contentShieldPatch(
  keys: ContentShieldOptionKeys,
  state: ContentShieldState,
): Record<string, OptionValue> {
  return {
    [keys.mediaMode]: state.mediaMode,
    [keys.linkMode]: state.linkMode,
    [keys.hideTagOnly]: state.hideTagOnly,
    [keys.limitMentions]: state.limitMentions,
    [keys.maxMentions]: state.maxMentions,
    [keys.emojiMode]: state.emojiMode,
    [keys.maxEmojis]: state.maxEmojis,
    [keys.minWords]: state.minWords,
  };
}

/**
 * Writes changed fields of `state` (plus optional `extraPatch` keys such as
 * `matchPrimaryKey`) atomically in a single storage write via `options.setMany`.
 */
export async function writeContentShieldState(
  options: Pick<Options, 'setMany'>,
  keys: ContentShieldOptionKeys,
  state: ContentShieldState,
  extraPatch?: Readonly<Record<string, OptionValue>>,
): Promise<void> {
  const patch = contentShieldPatch(keys, state);
  if (extraPatch) {
    Object.assign(patch, extraPatch);
  }
  await options.setMany(patch);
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
 * when not paused, writes through `binding` first, and clears pause state after
 * so filtering evaluates once under the newly written rules.
 */
export function createShieldPatchHandler(
  binding: Pick<ContentShieldScopeBinding, 'getState' | 'writeOwnState'>,
  isPaused: () => boolean,
  clearPaused: () => void,
): (patch: (current: ContentShieldState) => ContentShieldState) => void {
  return (patch) => {
    const cur = binding.getState();
    const next = patch(cur);
    const paused = isPaused();
    const unchanged = sameContentShieldState(cur, next);
    if (!paused && unchanged) {
      return;
    }
    if (!unchanged) {
      void binding.writeOwnState(next);
    }
    clearPaused();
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
  readonly hasActive: () => boolean;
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
  options: Pick<Options, 'get' | 'setMany' | 'watch'>,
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
    hasActive: () =>
      hasActiveContentShields(matchPrimary ? primaryState : ownState) || keywords.length > 0,
    isMatchingPrimary: () => matchPrimary,
    writeOwnState: async (next) => {
      const wasMatching = matchPrimary;
      ownState = next;
      matchPrimary = false;
      let pending: Promise<void>;
      batching = true;
      try {
        pending = writeContentShieldState(
          options,
          config.keys,
          next,
          wasMatching && config.matchPrimaryKey ? { [config.matchPrimaryKey]: false } : undefined,
        );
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
  let lastState = readContentShieldState(options, keys);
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
        const next = readContentShieldState(options, keys);
        if (sameContentShieldState(lastState, next)) {
          return;
        }
        lastState = next;
        handlers.onState(next);
      }),
    );
  }
  return () => {
    for (const stop of stops) {
      stop();
    }
  };
}
