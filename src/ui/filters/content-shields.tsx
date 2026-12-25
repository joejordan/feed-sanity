// Unified, site-agnostic Content Shields control panel rendered at the top of
// the Filtering section for sites opting into `ContentShieldsConfig`.

import { useCallback, useEffect, useId, useMemo, useState, useSyncExternalStore } from 'react';
import type {
  ContentShieldCapability,
  ContentShieldPreset,
  ContentShieldState,
  ContentShieldTracker,
  EmojiFilterMode,
  LinkFilterMode,
  MediaFilterMode,
} from '../../core/content-signals';
import type { Options } from '../../core/options';
import type {
  ContentShieldScopeConfig,
  ContentShieldsConfig,
} from '../../features/shared/content-shields';
import {
  countActiveContentShields,
  detectContentShieldPreset,
  getContentShieldPresets,
  hasShieldCapability,
  summarizeContentShields,
} from '../../core/content-signals';
import { parseKeywords } from '../../features/shared/apply-filter-outcome';
import {
  EMOJI_MODE_CHOICES,
  LINK_MODE_CHOICES,
  listContentShieldOptionKeys,
  MAX_EMOJIS_CAP,
  MAX_MIN_WORDS_CAP,
  MEDIA_MODE_CHOICES,
  readContentShieldKeywords,
  readContentShieldState,
  writeContentShieldState,
} from '../../features/shared/content-shields';
import {
  Badge,
  Disclosure,
  SegmentedControl,
  SettingCard,
  SettingRow,
  Switch,
  UiIcon,
} from '../primitives';
import { watchOptionChanges } from '../use-option-value';

const MAX_MENTIONS_CAP = 20;
const KEYWORDS_PLACEHOLDER = 'crypto\nairdrop\nclick here';
const NOOP = () => undefined;

function pluralize(count: number, singular: string, plural: string): string {
  return count === 1 ? singular : plural;
}

function mediaDescription(mode: MediaFilterMode, singular: string, plural: string): string {
  if (mode === 'media-only') {
    return `Hiding ${plural} with only photos or videos and zero written words.`;
  }
  if (mode === 'all') {
    return `Hiding every ${singular} that attaches a photo or video.`;
  }
  return `Allowing ${plural} with photos or videos.`;
}

function linkDescription(mode: LinkFilterMode, plural: string, siteName: string): string {
  if (mode === 'external') {
    return `Hiding ${plural} linking to outside websites (keeps internal ${siteName} links).`;
  }
  if (mode === 'all') {
    return `Hiding ${plural} with any external or internal link or link card.`;
  }
  return `Allowing ${plural} with inline URLs or link preview cards.`;
}

function emojiDescription(mode: EmojiFilterMode, maxEmojis: number, plural: string): string {
  if (mode === 'emoji-only') {
    return `Hiding ${plural} made up solely of emojis or emotes with no written words.`;
  }
  if (mode === 'limit') {
    return `Hiding ${plural} with more than ${maxEmojis} ${pluralize(maxEmojis, 'emoji or emote', 'emojis or emotes')}.`;
  }
  return `Allowing emoji reactions and emoji-heavy ${plural}.`;
}

interface ScopeSnapshot {
  readonly scope: ContentShieldScopeConfig;
  readonly isInheriting: boolean;
  readonly effectiveState: ContentShieldState;
  readonly mutedCount: number;
  readonly activeCount: number;
}

function readScopeSnapshot(
  scope: ContentShieldScopeConfig,
  options: Options,
  primaryState: ContentShieldState,
): ScopeSnapshot {
  const isInheriting =
    scope.matchPrimaryKey !== undefined && options.get(scope.matchPrimaryKey) === true;
  const effectiveState = isInheriting
    ? primaryState
    : readContentShieldState(options, scope.keys, scope.capabilities);
  const mutedCount = readContentShieldKeywords(options, scope.keys).length;
  const activeCount =
    countActiveContentShields(effectiveState, scope.capabilities) + (mutedCount > 0 ? 1 : 0);
  return { scope, isInheriting, effectiveState, mutedCount, activeCount };
}

interface LiveHiddenBadgeProps {
  readonly tracker: ContentShieldTracker | undefined;
  readonly scopeId: string;
}

function LiveHiddenBadge({ tracker, scopeId }: LiveHiddenBadgeProps) {
  const subscribe = useCallback(
    (listener: () => void) => (tracker ? tracker.onChange(listener) : NOOP),
    [tracker],
  );
  const getCount = useCallback(
    () => (tracker?.hasReported(scopeId) ? tracker.countFor(scopeId) : null),
    [tracker, scopeId],
  );
  const hiddenCount = useSyncExternalStore(subscribe, getCount);
  if (hiddenCount === null) {
    return null;
  }
  return <Badge tone={hiddenCount > 0 ? 'accent' : 'neutral'}>{hiddenCount} hidden here</Badge>;
}

interface CompactStepperProps {
  readonly label?: string;
  readonly ariaLabel: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly zeroLabel?: string;
  readonly onChange: (next: number) => void;
}

function CompactStepper({
  label,
  ariaLabel,
  value,
  min,
  max,
  zeroLabel,
  onChange,
}: CompactStepperProps) {
  const display = value === 0 && zeroLabel ? zeroLabel : String(value);
  return (
    <div className="cs-stepper" role="group" aria-label={ariaLabel}>
      {label && <span className="cs-stepper-label">{label}</span>}
      <button
        type="button"
        className="cs-stepper-btn"
        aria-label={`Decrease ${ariaLabel}`}
        disabled={value <= min}
        onClick={() => onChange(Math.max(min, value - 1))}
      >
        −
      </button>
      <span
        className="cs-stepper-val"
        data-muted={value === 0 && zeroLabel ? 'true' : undefined}
        aria-live="polite"
      >
        {display}
      </span>
      <button
        type="button"
        className="cs-stepper-btn"
        aria-label={`Increase ${ariaLabel}`}
        disabled={value >= max}
        onClick={() => onChange(Math.min(max, value + 1))}
      >
        +
      </button>
    </div>
  );
}

interface MutedWordsDrawerProps {
  readonly optionKey: string;
  readonly options: Options;
  readonly nounPlural: string;
  readonly notify?: ((message: string, onUndo?: () => void) => void) | undefined;
}

function MutedWordsDrawer({ optionKey, options, nounPlural, notify }: MutedWordsDrawerProps) {
  const saved = String(options.get(optionKey) ?? '');
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(saved);
  const count = useMemo(() => parseKeywords(saved).length, [saved]);
  const dirty = draft !== saved;

  useEffect(() => {
    setDraft(saved);
  }, [saved]);

  const commit = () => {
    if (!dirty) {
      return;
    }
    const previous = saved;
    void options.set(optionKey, draft);
    notify?.(`Updated muted words for ${nounPlural}`, () => {
      void options.set(optionKey, previous);
    });
  };

  return (
    <Disclosure
      label={`Muted words (${nounPlural})`}
      badge={count > 0 ? <Badge tone="accent">{count}</Badge> : undefined}
      open={open}
      onToggle={() => setOpen((was) => !was)}
      jumpId="shield:keywords"
    >
      <div className="cs-keywords-wrap">
        <p className="cs-keywords-hint">
          One word or phrase per line (case-insensitive). Matching {nounPlural} are hidden
          automatically.
        </p>
        <textarea
          className="field cs-keywords-input"
          aria-label={`Muted words for ${nounPlural}`}
          placeholder={KEYWORDS_PLACEHOLDER}
          value={draft}
          onInput={(event) => setDraft(event.currentTarget.value)}
          onChange={(event) => setDraft(event.currentTarget.value)}
          onBlur={commit}
        />
        <div className="cs-keywords-actions">
          <span className="cs-keywords-count">
            {count === 0
              ? 'None configured'
              : `${count} ${pluralize(count, 'entry', 'entries')} saved`}
          </span>
          {dirty && (
            <button type="button" className="button primary" onClick={commit}>
              Save words
            </button>
          )}
        </div>
      </div>
    </Disclosure>
  );
}

export interface ContentShieldsProps {
  readonly config: ContentShieldsConfig;
  readonly options: Options;
  readonly shieldTracker?: ContentShieldTracker | undefined;
  readonly notify?: ((message: string, onUndo?: () => void) => void) | undefined;
}

export function ContentShields({ config, options, shieldTracker, notify }: ContentShieldsProps) {
  const primaryScope = config.scopes[0];
  const [activeScopeId, setActiveScopeId] = useState(() => primaryScope?.id ?? '');
  const [, bumpRevision] = useState(0);
  const idPrefix = useId();

  const watchedKeys = useMemo(() => {
    const keys: string[] = [];
    for (const scope of config.scopes) {
      keys.push(...listContentShieldOptionKeys(scope.keys, scope.capabilities));
      if (scope.matchPrimaryKey) {
        keys.push(scope.matchPrimaryKey);
      }
    }
    return keys;
  }, [config]);

  useEffect(
    () => watchOptionChanges(options, watchedKeys, () => bumpRevision((n) => n + 1)),
    [options, watchedKeys],
  );

  const activeScopeConfig =
    config.scopes.find((scope) => scope.id === activeScopeId) ?? primaryScope;
  const presets = useMemo(
    () =>
      activeScopeConfig
        ? getContentShieldPresets(activeScopeConfig.capabilities, activeScopeConfig.nounPlural)
        : [],
    [activeScopeConfig],
  );

  if (!primaryScope) {
    return null;
  }

  const primaryState = readContentShieldState(
    options,
    primaryScope.keys,
    primaryScope.capabilities,
  );
  const snapshots = config.scopes.map((scope) => readScopeSnapshot(scope, options, primaryState));
  const activeSnapshot =
    snapshots.find((entry) => entry.scope.id === activeScopeId) ?? snapshots[0];
  if (!activeSnapshot) {
    return null;
  }

  const {
    scope: activeScope,
    isInheriting,
    effectiveState,
    mutedCount,
    activeCount,
  } = activeSnapshot;
  const activeCapabilities = activeScope.capabilities;
  const supports = (cap: ContentShieldCapability): boolean =>
    hasShieldCapability(activeCapabilities, cap);
  const activePreset = detectContentShieldPreset(effectiveState, activeCapabilities);
  const summaryText = summarizeContentShields(
    effectiveState,
    activeScope.nounPlural,
    mutedCount,
    activeCapabilities,
  );

  const setOption = (key: string, value: boolean | number | string) => {
    void options.set(key, value);
  };

  const writeOpts = activeCapabilities ? { capabilities: activeCapabilities } : undefined;

  const applyPreset = (preset: ContentShieldPreset) => {
    const previous = readContentShieldState(options, activeScope.keys, activeCapabilities);
    void writeContentShieldState(options, activeScope.keys, preset.state, writeOpts);
    notify?.(`Applied ${preset.label} shields to ${activeScope.label}`, () => {
      void writeContentShieldState(options, activeScope.keys, previous, writeOpts);
    });
  };

  const handleCustomizeFromPrimary = () => {
    if (!activeScope.matchPrimaryKey) {
      return;
    }
    const matchKey = activeScope.matchPrimaryKey;
    const prevReplyState = readContentShieldState(options, activeScope.keys, activeCapabilities);
    void writeContentShieldState(options, activeScope.keys, primaryState, {
      ...writeOpts,
      extraPatch: { [matchKey]: false },
    });
    notify?.(`Copied ${primaryScope.label} shields into ${activeScope.label}`, () => {
      void writeContentShieldState(options, activeScope.keys, prevReplyState, {
        ...writeOpts,
        extraPatch: { [matchKey]: true },
      });
    });
  };

  const tagOnlyId = `${idPrefix}-tag-only`;
  const limitMentionsId = `${idPrefix}-limit-mentions`;
  const matchPrimaryId = `${idPrefix}-match-primary`;

  return (
    <div className="cs-root" data-fs-jump-id="shield:root">
      <div className="cs-top">
        <div className="cs-title-group">
          <h3 className="fr-subheading">Content shields</h3>
          {!isInheriting && activePreset === 'custom' && <Badge tone="accent">Custom</Badge>}
          {isInheriting && <Badge tone="neutral">Synced</Badge>}
        </div>

        {snapshots.length > 1 && (
          <div className="fs-segmented" role="group" aria-label="Shield scope">
            {snapshots.map(({ scope, activeCount: scopeActive }) => (
              <button
                key={scope.id}
                type="button"
                className="fs-segmented-btn cs-scope-tab"
                aria-pressed={activeScope.id === scope.id}
                onClick={() => setActiveScopeId(scope.id)}
              >
                <span>{scope.label}</span>
                {scopeActive > 0 && <span className="cs-scope-pill">{scopeActive}</span>}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="cs-summary" data-active={activeCount > 0 ? 'true' : undefined}>
        <div className="cs-summary-lead">
          <UiIcon name="shield" size={15} className="cs-summary-icon" />
          <p className="cs-summary-text">{summaryText}</p>
        </div>
        <LiveHiddenBadge tracker={shieldTracker} scopeId={activeScope.id} />
      </div>

      {!isInheriting && (
        <div
          className="cs-presets"
          role="group"
          aria-label={`Shield presets for ${activeScope.label}`}
          data-fs-jump-id="shield:presets"
        >
          {presets.map((preset) => (
            <button
              key={preset.id}
              type="button"
              className="cs-preset"
              aria-pressed={activePreset === preset.id}
              onClick={() => applyPreset(preset)}
            >
              <span className="cs-preset-head">
                <span className="cs-preset-name">{preset.label}</span>
                {activePreset === preset.id && <UiIcon name="check" size={13} />}
              </span>
              <p className="cs-preset-desc">{preset.description}</p>
            </button>
          ))}
        </div>
      )}

      <SettingCard>
        {activeScope.matchPrimaryKey && (
          <SettingRow
            title={activeScope.matchPrimaryLabel ?? `Use the same shields as ${primaryScope.label}`}
            description={
              isInheriting
                ? `${activeScope.label} automatically mirror your ${primaryScope.label} shields.`
                : `Turn on to mirror ${primaryScope.label} shields instead of tuning ${activeScope.nounPlural} separately.`
            }
            htmlFor={matchPrimaryId}
            jumpId="shield:match-primary"
          >
            <Switch
              id={matchPrimaryId}
              checked={isInheriting}
              onChange={(checked) => {
                if (activeScope.matchPrimaryKey) {
                  setOption(activeScope.matchPrimaryKey, checked);
                }
              }}
            />
          </SettingRow>
        )}

        {isInheriting ? (
          <div className="cs-inherited-note">
            <span>
              Want stricter rules for {activeScope.nounPlural} without changing {primaryScope.label}
              ?
            </span>
            <button type="button" className="button" onClick={handleCustomizeFromPrimary}>
              Customize {activeScope.nounPlural} separately
            </button>
          </div>
        ) : (
          <>
            {supports('media') && (
              <SettingRow
                title="Photos & Videos"
                description={mediaDescription(
                  effectiveState.mediaMode,
                  activeScope.nounSingular,
                  activeScope.nounPlural,
                )}
                jumpId="shield:media"
              >
                <SegmentedControl
                  options={MEDIA_MODE_CHOICES}
                  value={effectiveState.mediaMode}
                  ariaLabel={`Photos and videos filter for ${activeScope.label}`}
                  onChange={(next) => setOption(activeScope.keys.mediaMode, next)}
                />
              </SettingRow>
            )}

            {supports('links') && (
              <SettingRow
                title="Links"
                description={linkDescription(
                  effectiveState.linkMode,
                  activeScope.nounPlural,
                  config.siteName,
                )}
                jumpId="shield:links"
              >
                <SegmentedControl
                  options={LINK_MODE_CHOICES}
                  value={effectiveState.linkMode}
                  ariaLabel={`Links filter for ${activeScope.label}`}
                  onChange={(next) => setOption(activeScope.keys.linkMode, next)}
                />
              </SettingRow>
            )}

            {supports('tagOnly') && (
              <SettingRow
                title={`Hide tag-only ${activeScope.nounPlural}`}
                description={`Hide ${activeScope.nounPlural} containing only #hashtags or @mentions with zero written words.`}
                htmlFor={tagOnlyId}
                jumpId="shield:tag-only"
              >
                <Switch
                  id={tagOnlyId}
                  checked={effectiveState.hideTagOnly}
                  onChange={(checked) => setOption(activeScope.keys.hideTagOnly, checked)}
                />
              </SettingRow>
            )}

            {supports('mentions') && (
              <SettingRow
                title="Block @mention spam"
                description={
                  effectiveState.limitMentions
                    ? `Hiding ${activeScope.nounPlural} tagging more than ${effectiveState.maxMentions} ${pluralize(effectiveState.maxMentions, 'account', 'accounts')}.`
                    : `Hide ${activeScope.nounPlural} tagging too many accounts at once.`
                }
                htmlFor={limitMentionsId}
                jumpId="shield:mentions"
              >
                <div className="cs-row-control">
                  {effectiveState.limitMentions && (
                    <CompactStepper
                      label="Max @"
                      ariaLabel={`Maximum @mentions per ${activeScope.nounSingular}`}
                      value={effectiveState.maxMentions}
                      min={0}
                      max={MAX_MENTIONS_CAP}
                      onChange={(next) => setOption(activeScope.keys.maxMentions, next)}
                    />
                  )}
                  <Switch
                    id={limitMentionsId}
                    checked={effectiveState.limitMentions}
                    onChange={(checked) => setOption(activeScope.keys.limitMentions, checked)}
                  />
                </div>
              </SettingRow>
            )}

            {supports('emojis') && (
              <SettingRow
                title="Emojis"
                description={emojiDescription(
                  effectiveState.emojiMode,
                  effectiveState.maxEmojis,
                  activeScope.nounPlural,
                )}
                jumpId="shield:emojis"
              >
                <div className="cs-row-control">
                  {effectiveState.emojiMode === 'limit' && (
                    <CompactStepper
                      label="Max"
                      ariaLabel={`Maximum emojis per ${activeScope.nounSingular}`}
                      value={effectiveState.maxEmojis}
                      min={0}
                      max={MAX_EMOJIS_CAP}
                      onChange={(next) => setOption(activeScope.keys.maxEmojis, next)}
                    />
                  )}
                  <SegmentedControl
                    options={EMOJI_MODE_CHOICES}
                    value={effectiveState.emojiMode}
                    ariaLabel={`Emoji filter for ${activeScope.label}`}
                    onChange={(next) => setOption(activeScope.keys.emojiMode, next)}
                  />
                </div>
              </SettingRow>
            )}

            {supports('minWords') && (
              <SettingRow
                title="Minimum written words"
                description={
                  effectiveState.minWords > 0
                    ? `Hiding ${activeScope.nounPlural} with fewer than ${effectiveState.minWords} written ${pluralize(effectiveState.minWords, 'word', 'words')} (ignores @mentions, #hashtags, links & emojis).`
                    : `Off — allow short ${activeScope.nounPlural} of any length.`
                }
                jumpId="shield:min-words"
              >
                <CompactStepper
                  ariaLabel={`Minimum written words per ${activeScope.nounSingular}`}
                  value={effectiveState.minWords}
                  min={0}
                  max={MAX_MIN_WORDS_CAP}
                  zeroLabel="Off"
                  onChange={(next) => setOption(activeScope.keys.minWords, next)}
                />
              </SettingRow>
            )}
          </>
        )}

        {activeScope.keys.keywords && (
          <MutedWordsDrawer
            key={activeScope.keys.keywords}
            optionKey={activeScope.keys.keywords}
            options={options}
            nounPlural={activeScope.nounPlural}
            notify={notify}
          />
        )}
      </SettingCard>
    </div>
  );
}
