import type {
  ContentShieldCapability,
  ContentShieldPresetId,
  ContentShieldState,
  EmojiFilterMode,
  LinkFilterMode,
  MediaFilterMode,
} from '../../../core/content-signals';
import type { HiddenSummary } from './dom-controls';
import type { DockObstacleContext, DockPlacement } from './placement';
import type {
  ScopeExtraToggleItem,
  ScopeFilterInstrumentConfig,
  ScopeFilterInstrumentController,
  ScopeFilterInstrumentHandlers,
  ScopeFilterInstrumentState,
} from './types';
import {
  DEFAULT_CONTENT_SHIELD_STATE,
  detectContentShieldPreset,
  hasShieldCapability,
} from '../../../core/content-signals';
import { onManagedStyleChange } from '../../../core/dom';
import { OWN_ATTR } from '../../../core/surface';
import { detectConfirmedHostColorScheme } from '../../../core/theming/host-scheme';
import { EMOJI_MODE_CHOICES, MAX_EMOJIS_CAP, MAX_MIN_WORDS_CAP } from '../content-shields';
import {
  buildPopoverPresets,
  CHEVRON_DOWN_PATH,
  CHEVRON_UP_PATH,
  clampNumber,
  createActionButton,
  createChipGroup,
  createSegmentedRow,
  createStatusAnchor,
  createStepperRow,
  createSvgIcon,
  createSwitchRow,
  EMPTY_HIDDEN_SUMMARY,
  formatModeTriggerLabel,
  isDomNode,
  MAX_INLINE_CHIPS,
  POPOVER_LINK_CHOICES,
  POPOVER_MEDIA_CHOICES,
  prefersReducedMotion,
  setAttrIfChanged,
  setBoolAttr,
  setPresenceAttr,
  setTextIfChanged,
  startAnimation,
  summarizeHiddenReasons,
} from './dom-controls';
import { computeDockPlacement, diagnoseDockPlacement } from './placement';
import { acquireFilterBarStyle, SCOPE_FILTER_BAR_STYLE_ID } from './styles';

interface InlineBarRefs {
  readonly root: HTMLDivElement;
  readonly status: ReturnType<typeof createStatusAnchor>;
  readonly chips: ReturnType<typeof createChipGroup>;
  readonly revealBtn: HTMLButtonElement | null;
  readonly modeBtn: HTMLButtonElement;
  readonly modeText: HTMLSpanElement;
}

function createPopoverShieldControls(
  doc: Document,
  opts: {
    readonly tagPrefix: string;
    readonly nounPlural: string;
    readonly capabilities: readonly ContentShieldCapability[] | undefined;
    readonly patchShields: (patch: (current: ContentShieldState) => ContentShieldState) => void;
  },
): {
  readonly presetSection: HTMLDivElement;
  readonly rowsContainer: HTMLDivElement;
  readonly sync: (shields: ContentShieldState, paused: boolean) => void;
} {
  const { tagPrefix, nounPlural, capabilities, patchShields } = opts;
  const supports = (cap: ContentShieldCapability): boolean =>
    hasShieldCapability(capabilities, cap);
  const { choices: presetChoices, stateById: presetStateById } = buildPopoverPresets(
    capabilities,
    nounPlural,
  );
  const presetSection = doc.createElement('div');
  presetSection.className = 'fs-rf-popover-section';
  const presetRow = createSegmentedRow<ContentShieldPresetId>(
    doc,
    tagPrefix,
    'Preset',
    presetChoices,
    (presetId) => {
      const target = presetStateById.get(presetId);
      if (target) {
        patchShields(() => ({ ...target }));
      }
    },
    'radiogroup',
  );
  presetSection.append(presetRow.row);

  const mediaRow = supports('media')
    ? createSegmentedRow<MediaFilterMode>(
        doc,
        tagPrefix,
        'Photos & videos',
        POPOVER_MEDIA_CHOICES,
        (mediaMode) => patchShields((cur) => ({ ...cur, mediaMode })),
      )
    : null;
  const linkRow = supports('links')
    ? createSegmentedRow<LinkFilterMode>(
        doc,
        tagPrefix,
        'Links',
        POPOVER_LINK_CHOICES,
        (linkMode) => patchShields((cur) => ({ ...cur, linkMode })),
      )
    : null;
  const emojiRow = supports('emojis')
    ? createSegmentedRow<EmojiFilterMode>(
        doc,
        tagPrefix,
        'Emojis',
        EMOJI_MODE_CHOICES,
        (emojiMode) => patchShields((cur) => ({ ...cur, emojiMode })),
      )
    : null;
  const maxEmojisRow = emojiRow
    ? createStepperRow(doc, tagPrefix, 'Max emojis', {
        max: MAX_EMOJIS_CAP,
        ariaName: 'maximum emojis',
        ownSuffix: 'emoji-step',
        formatValue: (n) => String(n),
        onStep: (delta) =>
          patchShields((cur) => ({
            ...cur,
            maxEmojis: clampNumber(cur.maxEmojis + delta, 0, MAX_EMOJIS_CAP),
          })),
      })
    : null;
  if (maxEmojisRow) {
    maxEmojisRow.row.hidden = true;
  }
  const tagOnlyRow = supports('tagOnly')
    ? createSwitchRow(doc, `${tagPrefix}-switch`, `Hide tag-only ${nounPlural}`, () =>
        patchShields((cur) => ({ ...cur, hideTagOnly: !cur.hideTagOnly })),
      )
    : null;
  const mentionSpamRow = supports('mentions')
    ? createSwitchRow(doc, `${tagPrefix}-switch`, 'Limit @mention spam', () =>
        patchShields((cur) => ({ ...cur, limitMentions: !cur.limitMentions })),
      )
    : null;
  const minWordsRow = supports('minWords')
    ? createStepperRow(doc, tagPrefix, 'Min written words', {
        max: MAX_MIN_WORDS_CAP,
        ariaName: 'minimum written words',
        onStep: (delta) =>
          patchShields((cur) => ({
            ...cur,
            minWords: clampNumber(cur.minWords + delta, 0, MAX_MIN_WORDS_CAP),
          })),
      })
    : null;

  const rowsContainer = doc.createElement('div');
  rowsContainer.className = 'fs-rf-popover-rows';
  for (const row of [
    mediaRow?.row,
    linkRow?.row,
    emojiRow?.row,
    maxEmojisRow?.row,
    tagOnlyRow?.row,
    mentionSpamRow?.row,
    minWordsRow?.row,
  ]) {
    if (row) {
      rowsContainer.append(row);
    }
  }

  let lastShields: ContentShieldState | undefined;
  let lastPaused: boolean | undefined;

  return {
    presetSection,
    rowsContainer,
    sync: (shields, paused) => {
      if (shields === lastShields && paused === lastPaused) {
        return;
      }
      lastShields = shields;
      lastPaused = paused;
      const matchedPreset = detectContentShieldPreset(shields, capabilities);
      presetRow.setValue(!paused && matchedPreset !== 'custom' ? matchedPreset : null);
      setPresenceAttr(rowsContainer, 'data-paused', paused);
      mediaRow?.setValue(shields.mediaMode);
      linkRow?.setValue(shields.linkMode);
      emojiRow?.setValue(shields.emojiMode);
      if (maxEmojisRow) {
        maxEmojisRow.row.hidden = shields.emojiMode !== 'limit';
        maxEmojisRow.setValue(shields.maxEmojis);
      }
      tagOnlyRow?.setChecked(shields.hideTagOnly);
      mentionSpamRow?.setChecked(shields.limitMentions);
      minWordsRow?.setValue(shields.minWords);
    },
  };
}

/**
 * Mounts the unified Feed Sanity scope filter instrument in either:
 * - `'bar-and-dock'` mode (inline top bar + scroll-morphing lower-right dock), or
 * - `'floating'` mode (compact lower-right dock only, ideal for main feeds).
 * Both modes share one viewport-fixed settings popover on `doc.body` and one
 * per-Document ref-counted stylesheet.
 */
export function mountScopeFilterInstrument(
  doc: Document,
  config: ScopeFilterInstrumentConfig,
  handlers: ScopeFilterInstrumentHandlers,
): ScopeFilterInstrumentController | null {
  if (!doc.body) {
    return null;
  }
  const view = doc.defaultView ?? globalThis;
  const isFloatingOnly = config.mode === 'floating';
  const { tagPrefix, popoverId, nounSingular, nounPlural, scopeTitle } = config;
  const scopeTitleLower = scopeTitle.toLowerCase();
  const patchShields = handlers.patchShields;

  const obstacleCtx: DockObstacleContext | undefined = config.dockObstacleSelector
    ? {
        obstacleSelector: config.dockObstacleSelector,
        ...(config.queryObstacles ? { queryObstacles: config.queryObstacles } : {}),
      }
    : undefined;

  // Read host polarity & bottom-corner obstacle geometry BEFORE injecting styles
  // or appending nodes to avoid read-after-write style/layout thrashing on mount.
  const initialIsDark = detectConfirmedHostColorScheme(doc) === 'dark';
  const initialPlacement = isFloatingOnly
    ? computeDockPlacement(doc, null, obstacleCtx)
    : undefined;

  const applySchemeAttr = (surface: HTMLElement | undefined, isDark: boolean): void => {
    if (!surface) {
      return;
    }
    if (isDark) {
      setAttrIfChanged(surface, 'data-fs-scheme', 'dark');
    } else if (surface.hasAttribute('data-fs-scheme')) {
      surface.removeAttribute('data-fs-scheme');
    }
  };

  let popoverAnchor: 'bar' | 'dock' | null = null;

  const createRevealButton = (ownTag: string): HTMLButtonElement | null => {
    if (!handlers.toggleReveal) {
      return null;
    }
    const btn = createActionButton(doc, {
      className: 'fs-rf-ghost',
      ownTag,
      text: 'Show all',
      onClick: handlers.toggleReveal,
    });
    btn.hidden = true;
    return btn;
  };

  const createPopoverTrigger = (
    anchor: 'bar' | 'dock',
    opts: { readonly className: string; readonly ownTag: string; readonly ariaLabel: string },
  ): HTMLButtonElement => {
    const btn = createActionButton(doc, {
      ...opts,
      onClick: () => setPopoverAnchor(popoverAnchor === anchor ? null : anchor),
    });
    btn.setAttribute('aria-haspopup', 'dialog');
    btn.setAttribute('aria-controls', popoverId);
    btn.setAttribute('aria-expanded', 'false');
    return btn;
  };

  // 1. Optional expanded inline top bar (only mounted in `'bar-and-dock'` mode).
  let bar: InlineBarRefs | null = null;
  if (config.mode === 'bar-and-dock') {
    const root = doc.createElement('div');
    root.className = 'fs-rf-bar';
    root.setAttribute(OWN_ATTR, `${tagPrefix}-bar`);
    root.setAttribute('role', 'region');
    root.setAttribute('aria-label', `Feed Sanity ${scopeTitleLower} filters`);

    const lead = doc.createElement('div');
    lead.className = 'fs-rf-bar-lead';

    const barAnchorWrap = doc.createElement('span');
    barAnchorWrap.className = 'fs-rf-anchor';
    const status = createStatusAnchor(doc, tagPrefix, 'bar');
    barAnchorWrap.append(status.icon, status.label, status.badge);

    const chips = createChipGroup(
      doc,
      tagPrefix,
      `${tagPrefix}-bar-chips`,
      undefined,
      MAX_INLINE_CHIPS,
    );
    lead.append(barAnchorWrap, chips.container);

    const actions = doc.createElement('div');
    actions.className = 'fs-rf-bar-actions';

    const revealBtn = createRevealButton(`${tagPrefix}-reveal`);
    const modeBtn = createPopoverTrigger('bar', {
      className: 'fs-rf-mode-btn',
      ownTag: `${tagPrefix}-bar-trigger`,
      ariaLabel: `${scopeTitle} filter settings`,
    });
    const modeText = doc.createElement('span');
    modeText.setAttribute(OWN_ATTR, `${tagPrefix}-mode-label`);
    modeText.textContent = 'Filters';
    const barChevron = createSvgIcon(doc, 'fs-rf-chevron', CHEVRON_DOWN_PATH);
    modeBtn.append(modeText, barChevron);

    if (revealBtn) {
      actions.append(revealBtn);
    }
    actions.append(modeBtn);
    root.append(lead, actions);
    applySchemeAttr(root, initialIsDark);

    if (!config.mountInline(root)) {
      return null;
    }
    bar = { root, status, chips, revealBtn, modeBtn, modeText };
  }

  const releaseStyle = acquireFilterBarStyle(doc);

  let disposed = false;
  let dockPosRafId: number | undefined;
  const settleTimerIds: ReturnType<typeof setTimeout>[] = [];
  let settleScheduled = false;
  let observedObstacles = new Map<Element, string | undefined>();
  const RO = view.ResizeObserver ?? globalThis.ResizeObserver;
  let obstacleResizeObserver: ResizeObserver | undefined;

  const syncObservedObstacles = (nextObstacles: readonly Element[]): void => {
    if (typeof RO !== 'function') {
      return;
    }
    if (nextObstacles.length === 0) {
      if (observedObstacles.size > 0) {
        obstacleResizeObserver?.disconnect();
        observedObstacles.clear();
      }
      return;
    }
    if (!obstacleResizeObserver) {
      obstacleResizeObserver = new RO((entries) => {
        let resized = false;
        for (const entry of entries) {
          const rect = entry.contentRect;
          const sizeKey = `${Math.round(rect.width)}x${Math.round(rect.height)}`;
          const prev = observedObstacles.get(entry.target);
          observedObstacles.set(entry.target, sizeKey);
          // Skip the spec-mandated initial callback emitted immediately after `observe(el)`.
          if (prev !== undefined && prev !== sizeKey) {
            resized = true;
          }
        }
        if (resized) {
          scheduleDockPositionSync();
        }
      });
    }
    const nextMap = new Map<Element, string | undefined>();
    for (const el of nextObstacles) {
      nextMap.set(el, observedObstacles.get(el));
    }
    for (const prev of observedObstacles.keys()) {
      if (!nextMap.has(prev)) {
        obstacleResizeObserver.unobserve(prev);
      }
    }
    for (const el of nextMap.keys()) {
      if (!observedObstacles.has(el)) {
        obstacleResizeObserver.observe(el);
      }
    }
    observedObstacles = nextMap;
  };

  let lastPlacement: DockPlacement | null = null;
  let firstAppliedPlacement: { readonly right: number; readonly bottom: number } | undefined;
  let repositionCount = 0;

  const readAppliedPlacement = (): { readonly right: number; readonly bottom: number } | null => {
    const right = Number.parseFloat(dock.style.right);
    const bottom = Number.parseFloat(dock.style.bottom);
    if (!Number.isFinite(right) || !Number.isFinite(bottom)) {
      return null;
    }
    return { right: Math.round(right), bottom: Math.round(bottom) };
  };

  const applyDockPlacement = (placement: DockPlacement): DockPlacement => {
    lastPlacement = placement;
    const nextRight = `${placement.right}px`;
    const nextBottom = `${placement.bottom}px`;
    const changed = dock.style.right !== nextRight || dock.style.bottom !== nextBottom;
    if (dock.style.right !== nextRight) {
      dock.style.right = nextRight;
    }
    if (dock.style.bottom !== nextBottom) {
      dock.style.bottom = nextBottom;
    }
    if (!firstAppliedPlacement) {
      firstAppliedPlacement = { right: placement.right, bottom: placement.bottom };
    } else if (changed) {
      repositionCount++;
    }
    syncObservedObstacles(placement.obstacles);
    return placement;
  };

  const syncDockPosition = (): DockPlacement =>
    applyDockPlacement(computeDockPlacement(doc, dock, obstacleCtx));

  const runDockSync = (): void => {
    if (disposed || dock.hidden) {
      return;
    }
    const placement = syncDockPosition();
    if (popoverAnchor === 'dock') {
      positionPopover('dock', placement);
    }
  };

  const rafOwner = typeof view.requestAnimationFrame === 'function' ? view : globalThis;

  const scheduleDockPositionSync = (): void => {
    if (disposed || dock.hidden || dockPosRafId !== undefined) {
      return;
    }
    if (typeof rafOwner.requestAnimationFrame === 'function') {
      let ranSync = false;
      const id = rafOwner.requestAnimationFrame(() => {
        ranSync = true;
        dockPosRafId = undefined;
        runDockSync();
      });
      if (!ranSync) {
        dockPosRafId = id;
      }
    } else {
      runDockSync();
    }
  };

  const scheduleHydrationSettle = (): void => {
    if (settleScheduled || disposed) {
      return;
    }
    settleScheduled = true;
    for (const delayMs of [500, 1500, 3000]) {
      settleTimerIds.push(setTimeout(scheduleDockPositionSync, delayMs));
    }
  };

  // 2. Compact floating lower-right dock (same anchor anatomy as the top bar).
  const dock = doc.createElement('div');
  dock.className = 'fs-rf-dock';
  dock.setAttribute(OWN_ATTR, `${tagPrefix}-dock`);
  dock.hidden = !isFloatingOnly || Boolean(doc.fullscreenElement);
  applySchemeAttr(dock, initialIsDark);
  if (initialPlacement) {
    applyDockPlacement(initialPlacement);
  }

  const dockTrigger = createPopoverTrigger('dock', {
    className: 'fs-rf-dock-trigger',
    ownTag: `${tagPrefix}-dock-trigger`,
    ariaLabel: `${scopeTitle} filters`,
  });
  const dockStatus = createStatusAnchor(doc, tagPrefix, 'dock');
  const dockChevron = createSvgIcon(doc, 'fs-rf-chevron', CHEVRON_UP_PATH);
  dockTrigger.append(dockStatus.icon, dockStatus.label, dockStatus.badge, dockChevron);
  dock.append(dockTrigger);
  doc.body.append(dock);

  // 3. One shared viewport-level settings popover mounted on `doc.body`.
  const popover = doc.createElement('div');
  popover.id = popoverId;
  popover.className = 'fs-rf-popover';
  popover.setAttribute(OWN_ATTR, `${tagPrefix}-popover`);
  popover.setAttribute('role', 'dialog');
  popover.setAttribute('aria-label', `${scopeTitle} filter settings`);
  popover.setAttribute('data-placement', isFloatingOnly ? 'up' : 'down');
  popover.hidden = true;

  const popHead = doc.createElement('div');
  popHead.className = 'fs-rf-popover-head';
  const popTitleWrap = doc.createElement('div');
  const popTitle = doc.createElement('div');
  popTitle.className = 'fs-rf-popover-title';
  popTitle.setAttribute(OWN_ATTR, `${tagPrefix}-pop-title`);
  const popSub = doc.createElement('div');
  popSub.className = 'fs-rf-popover-sub';
  popSub.setAttribute(OWN_ATTR, `${tagPrefix}-pop-sub`);
  const popChips = createChipGroup(
    doc,
    tagPrefix,
    `${tagPrefix}-pop-chips`,
    'fs-rf-popover-chips',
    null,
  );
  popTitleWrap.append(popTitle, popSub, popChips.container);

  const popRevealBtn = createRevealButton(`${tagPrefix}-pop-reveal`);
  popHead.append(popTitleWrap);
  if (popRevealBtn) {
    popHead.append(popRevealBtn);
  }

  const manualPausedNoteText = patchShields
    ? `Paused — showing all ${nounPlural}. Pick a preset or toggle any shield to resume.`
    : `Paused — showing all ${nounPlural}. Toggle any filter or click Resume.`;
  const guardPausedNoteText = `Auto-paused to prevent rate-limiting — too many consecutive ${nounPlural} matched your filters with none left visible. Adjust filters below or click Resume.`;

  const popPausedNote = doc.createElement('p');
  popPausedNote.className = 'fs-rf-popover-note fs-rf-popover-note--paused';
  popPausedNote.textContent = manualPausedNoteText;
  popPausedNote.hidden = true;

  const popMatchNote = doc.createElement('p');
  popMatchNote.className = 'fs-rf-popover-note';
  popMatchNote.textContent = `Mirroring ${config.primaryScopeLabel ?? 'primary'} shields — edits apply to ${nounPlural}.`;
  popMatchNote.hidden = true;

  popover.append(popHead, popPausedNote, popMatchNote);

  // Optional platform Quick Toggles section (used by main-feed floaters for Sponsored/Suggested/etc.).
  const extraTogglesSection = doc.createElement('div');
  extraTogglesSection.className = 'fs-rf-popover-section';
  extraTogglesSection.hidden = true;
  const extraTogglesRows = doc.createElement('div');
  extraTogglesRows.className = 'fs-rf-popover-rows';
  extraTogglesSection.append(extraTogglesRows);
  popover.append(extraTogglesSection);
  const extraSwitchMap = new Map<
    string,
    {
      readonly row: HTMLDivElement;
      readonly setChecked: (checked: boolean) => void;
      onToggle: () => void;
    }
  >();

  // Optional Quick Presets and fine-tune Content Shield controls.
  let syncShieldControls: ((shields: ContentShieldState, paused: boolean) => void) | null = null;
  const shieldCapabilities = config.shieldCapabilities;

  if (patchShields) {
    const controls = createPopoverShieldControls(doc, {
      tagPrefix,
      nounPlural,
      capabilities: shieldCapabilities,
      patchShields,
    });
    popover.append(controls.presetSection, controls.rowsContainer);
    syncShieldControls = controls.sync;
  }
  applySchemeAttr(popover, initialIsDark);
  doc.body.append(popover);

  const applyHostScheme = (isDark: boolean): void => {
    applySchemeAttr(bar?.root, isDark);
    applySchemeAttr(dock, isDark);
    applySchemeAttr(popover, isDark);
  };

  // 4. Shared popover open/close, positioning, lazy rendering & dismissal handling.
  let latestState: ScopeFilterInstrumentState | null = null;
  let latestSummary: HiddenSummary = EMPTY_HIDDEN_SUMMARY;
  let latestPopTitle = '';
  let latestPopSub = '';
  let popoverDirty = false;

  const syncRevealButton = (
    btn: HTMLButtonElement | null,
    hidden: boolean,
    paused: boolean,
  ): void => {
    if (!btn) {
      return;
    }
    btn.hidden = hidden;
    setPresenceAttr(btn, 'data-active', paused);
    setTextIfChanged(btn, paused ? 'Resume' : 'Show all');
  };

  const syncExtraToggles = (toggles: readonly ScopeExtraToggleItem[] | undefined): void => {
    const list = toggles ?? [];
    if (list.length === 0) {
      extraTogglesSection.hidden = true;
      if (extraSwitchMap.size > 0) {
        for (const entry of extraSwitchMap.values()) {
          entry.row.remove();
        }
        extraSwitchMap.clear();
      }
      return;
    }
    extraTogglesSection.hidden = false;
    const prevSize = extraSwitchMap.size;
    let matchedExisting = 0;
    for (const item of list) {
      let entry = extraSwitchMap.get(item.id);
      if (entry) {
        matchedExisting++;
        entry.onToggle = item.onToggle;
      } else {
        const created = createSwitchRow(doc, `${tagPrefix}-extra-${item.id}`, item.label, () => {
          extraSwitchMap.get(item.id)?.onToggle();
        });
        entry = { ...created, onToggle: item.onToggle };
        extraSwitchMap.set(item.id, entry);
        extraTogglesRows.append(entry.row);
      }
      entry.setChecked(item.checked);
    }
    if (matchedExisting !== prevSize) {
      const seen = new Set(list.map((item) => item.id));
      for (const [id, entry] of extraSwitchMap) {
        if (!seen.has(id)) {
          entry.row.remove();
          extraSwitchMap.delete(id);
        }
      }
    }
  };

  const syncPopover = (): void => {
    if (!latestState) {
      return;
    }
    const state = latestState;
    const shields = state.shields ?? DEFAULT_CONTENT_SHIELD_STATE;
    const { total, buckets, breakdownText } = latestSummary;
    const showChips = !state.revealAllActive && buckets.length > 0;

    setTextIfChanged(popTitle, latestPopTitle);
    popSub.hidden = latestPopSub.length === 0;
    if (latestPopSub) {
      setTextIfChanged(popSub, latestPopSub);
    }
    popChips.sync(showChips, buckets, breakdownText);
    syncRevealButton(popRevealBtn, !state.revealAllActive && total === 0, state.revealAllActive);

    popPausedNote.hidden = !state.revealAllActive;
    if (state.revealAllActive) {
      const isGuard = state.guardTripped === true;
      setTextIfChanged(popPausedNote, isGuard ? guardPausedNoteText : manualPausedNoteText);
      setPresenceAttr(popPausedNote, 'data-guard', isGuard);
    }
    popMatchNote.hidden = !state.matchPrimary;
    syncExtraToggles(state.extraToggles);
    setPresenceAttr(extraTogglesRows, 'data-paused', state.revealAllActive);

    syncShieldControls?.(shields, state.revealAllActive);
    popoverDirty = false;
  };

  const activeTriggerEl = (): HTMLButtonElement | null => {
    if (popoverAnchor === 'bar') {
      return bar?.modeBtn ?? null;
    }
    if (popoverAnchor === 'dock') {
      return dockTrigger;
    }
    return null;
  };

  const positionPopover = (anchor: 'bar' | 'dock', knownPlacement?: DockPlacement): void => {
    const vw = view.innerWidth || 1280;
    const vh = view.innerHeight || 720;
    const popWidth = Math.min(304, vw - 32);
    const maxRight = Math.max(16, vw - popWidth - 16);

    // For `'dock'`, reuse `knownPlacement` directly to avoid a forced reflow after writing `dock.style`.
    if (anchor === 'dock' && knownPlacement) {
      const bottomPx = clampNumber(
        Math.round(knownPlacement.bottom + knownPlacement.dockHeight + 10),
        16,
        vh - 16,
      );
      popover.style.right = `${clampNumber(knownPlacement.right, 16, maxRight)}px`;
      setAttrIfChanged(popover, 'data-placement', 'up');
      popover.style.top = 'auto';
      popover.style.bottom = `${bottomPx}px`;
      popover.style.maxHeight = `${Math.max(120, vh - bottomPx - 16)}px`;
      return;
    }

    const trigger = anchor === 'bar' && bar ? bar.modeBtn : dockTrigger;
    const rect = trigger.getBoundingClientRect();
    const hasRect = rect.width > 0 && rect.height > 0;
    const rightPx = clampNumber(hasRect ? Math.round(vw - rect.right) : 20, 16, maxRight);
    popover.style.right = `${rightPx}px`;

    const spaceBelow = hasRect ? vh - rect.bottom : vh;
    const placeUp = anchor === 'dock' || (hasRect && spaceBelow < 360 && rect.top > spaceBelow);
    if (placeUp) {
      const gap = anchor === 'dock' ? 10 : 8;
      const rawBottom = hasRect ? Math.round(vh - rect.top + gap) : 66;
      const bottomPx = clampNumber(rawBottom, 16, vh - 16);
      setAttrIfChanged(popover, 'data-placement', 'up');
      popover.style.top = 'auto';
      popover.style.bottom = `${bottomPx}px`;
      popover.style.maxHeight = `${Math.max(120, vh - bottomPx - 16)}px`;
    } else {
      const topPx = hasRect ? clampNumber(Math.round(rect.bottom + 8), 16, vh - 16) : 64;
      setAttrIfChanged(popover, 'data-placement', 'down');
      popover.style.bottom = 'auto';
      popover.style.top = `${topPx}px`;
      popover.style.maxHeight = `${Math.max(120, vh - topPx - 16)}px`;
    }
  };

  const onOutsidePointerDown = (event: PointerEvent): void => {
    const target = event.target;
    const trigger = activeTriggerEl();
    if (trigger && isDomNode(target) && !popover.contains(target) && !trigger.contains(target)) {
      setPopoverAnchor(null);
    }
  };

  const onEscapeKey = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      const triggerToFocus = activeTriggerEl();
      setPopoverAnchor(null);
      triggerToFocus?.focus();
    }
  };

  const onBarScrollOrResize = (): void => {
    if (popoverAnchor === 'bar') {
      setPopoverAnchor(null);
    }
  };

  const setPopoverAnchor = (nextAnchor: 'bar' | 'dock' | null): void => {
    if (popoverAnchor === nextAnchor) {
      return;
    }
    const prevAnchor = popoverAnchor;
    const wasOpen = prevAnchor !== null;
    popoverAnchor = nextAnchor;
    const isOpen = nextAnchor !== null;

    if (nextAnchor !== null) {
      // Perform all DOM/style reads BEFORE style/attribute writes to avoid forced synchronous reflow.
      const isDark = detectConfirmedHostColorScheme(doc) === 'dark';
      const dockPlacement =
        nextAnchor === 'dock' ? computeDockPlacement(doc, dock, obstacleCtx) : undefined;
      if (dockPlacement) {
        applyDockPlacement(dockPlacement);
      }
      positionPopover(nextAnchor, dockPlacement);
      applyHostScheme(isDark);
      if (popoverDirty) {
        syncPopover();
      }
    }
    popover.hidden = !isOpen;
    if (bar) {
      setBoolAttr(bar.modeBtn, 'aria-expanded', nextAnchor === 'bar');
    }
    setBoolAttr(dockTrigger, 'aria-expanded', nextAnchor === 'dock');

    if (isOpen && !wasOpen) {
      doc.addEventListener('pointerdown', onOutsidePointerDown, true);
      doc.addEventListener('keydown', onEscapeKey, true);
    } else if (!isOpen && wasOpen) {
      doc.removeEventListener('pointerdown', onOutsidePointerDown, true);
      doc.removeEventListener('keydown', onEscapeKey, true);
    }
    if (nextAnchor === 'bar' && prevAnchor !== 'bar') {
      view.addEventListener('scroll', onBarScrollOrResize, { passive: true });
      view.addEventListener('resize', onBarScrollOrResize, { passive: true });
    } else if (nextAnchor !== 'bar' && prevAnchor === 'bar') {
      view.removeEventListener('scroll', onBarScrollOrResize);
      view.removeEventListener('resize', onBarScrollOrResize);
    }
    if (!isOpen && wasOpen && !disposed) {
      handlers.onPopoverClose?.();
    }
  };

  // 5. Whimsical FLIP morph animation between top bar <-> lower-right dock (bar-and-dock mode).
  let isDocked = isFloatingOnly;
  let activeDockAnim: Animation | undefined;
  let activeBarAnim: Animation | undefined;
  let badgeAnim: Animation | undefined;
  let lastCount = -1;

  const cancelFlightAnimations = (): void => {
    activeDockAnim?.cancel();
    activeDockAnim = undefined;
    activeBarAnim?.cancel();
    activeBarAnim = undefined;
  };

  const setDocked = (nextDocked: boolean, animate = true, knownBarRect?: DOMRectReadOnly): void => {
    if (!bar || nextDocked === isDocked) {
      return;
    }
    isDocked = nextDocked;
    cancelFlightAnimations();

    const shouldAnimate = animate && !prefersReducedMotion();

    if (nextDocked) {
      const fromRect = shouldAnimate ? (knownBarRect ?? bar.root.getBoundingClientRect()) : null;
      syncDockPosition();
      scheduleHydrationSettle();
      setPopoverAnchor(null);
      dock.hidden = Boolean(doc.fullscreenElement);
      bar.root.classList.add('fs-rf-bar--docked');

      if (shouldAnimate && !dock.hidden && fromRect && fromRect.width > 0) {
        const toRect = dock.getBoundingClientRect();
        if (toRect.width > 0 && toRect.height > 0) {
          const vh = view.innerHeight || 800;
          const clampedTop = clampNumber(fromRect.top, 12, vh * 0.35);
          const dx = fromRect.left + fromRect.width / 2 - (toRect.left + toRect.width / 2);
          const dy = clampedTop + fromRect.height / 2 - (toRect.top + toRect.height / 2);
          const sx = clampNumber(fromRect.width / toRect.width, 1.08, 2.3);
          const sy = clampNumber(fromRect.height / toRect.height, 0.9, 1.45);
          activeDockAnim = startAnimation(
            dock,
            [
              {
                transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy}) rotate(0deg)`,
                opacity: 0.92,
              },
              {
                transform: `translate(${dx * 0.28}px, ${dy * 0.42 - 18}px) scale(0.94, 0.94) rotate(-2.4deg)`,
                opacity: 1,
                offset: 0.56,
              },
              {
                transform: 'translate(0px, 3px) scale(1.04, 0.97) rotate(0.8deg)',
                opacity: 1,
                offset: 0.84,
              },
              {
                transform: 'translate(0px, 0px) scale(1, 1) rotate(0deg)',
                opacity: 1,
              },
            ],
            {
              duration: 460,
              easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
            },
            (finished) => {
              if (activeDockAnim === finished) {
                activeDockAnim = undefined;
              }
            },
          );
        }
      }
      return;
    }

    const fromRect = shouldAnimate ? dock.getBoundingClientRect() : null;
    setPopoverAnchor(null);
    syncObservedObstacles([]);
    dock.hidden = true;
    bar.root.classList.remove('fs-rf-bar--docked');

    if (shouldAnimate && fromRect && fromRect.width > 0) {
      const toRect = knownBarRect ?? bar.root.getBoundingClientRect();
      if (toRect.width > 0 && toRect.height > 0) {
        const dx = fromRect.left + fromRect.width / 2 - (toRect.left + toRect.width / 2);
        const dy = fromRect.top + fromRect.height / 2 - (toRect.top + toRect.height / 2);
        const sx = clampNumber(fromRect.width / toRect.width, 0.35, 0.85);
        const sy = clampNumber(fromRect.height / toRect.height, 0.72, 1.15);
        activeBarAnim = startAnimation(
          bar.root,
          [
            {
              transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy}) rotate(2deg)`,
              opacity: 0.9,
            },
            {
              transform: `translate(${dx * 0.25}px, ${dy * 0.38 - 16}px) scale(0.96, 1.03) rotate(-1deg)`,
              opacity: 1,
              offset: 0.58,
            },
            {
              transform: 'translate(0px, -3px) scale(1.015, 1.02) rotate(0deg)',
              opacity: 1,
              offset: 0.85,
            },
            {
              transform: 'translate(0px, 0px) scale(1, 1) rotate(0deg)',
              opacity: 1,
            },
          ],
          {
            duration: 480,
            easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
          },
          (finished) => {
            if (activeBarAnim === finished) {
              activeBarAnim = undefined;
            }
          },
        );
      }
    }
  };

  let observer: IntersectionObserver | undefined;
  const IO = view.IntersectionObserver ?? globalThis.IntersectionObserver;
  if (bar && typeof IO === 'function') {
    const observedBar = bar.root;
    let hasObservedInitial = false;
    observer = new IO(
      (entries) => {
        const entry = entries.at(-1);
        if (!entry) {
          return;
        }
        const animate = hasObservedInitial;
        hasObservedInitial = true;
        if (
          !observedBar.isConnected ||
          entry.boundingClientRect.width <= 0 ||
          entry.boundingClientRect.height <= 0
        ) {
          setPopoverAnchor(null);
          setDocked(false, false);
          return;
        }
        if (entry.isIntersecting) {
          setDocked(false, animate, entry.boundingClientRect);
        } else if (entry.boundingClientRect.bottom <= 8) {
          setDocked(true, animate, entry.boundingClientRect);
        }
      },
      { threshold: 0 },
    );
    observer.observe(observedBar);
  }

  // Keep the floating dock clear of late-hydrated chat FABs, resized viewports, and toggled drawers.
  view.addEventListener('resize', scheduleDockPositionSync, { passive: true });
  const listeningForLoad = doc.readyState !== 'complete';
  if (listeningForLoad) {
    view.addEventListener('load', scheduleDockPositionSync, { once: true });
  }
  const stopObstacleWatch =
    config.dockObstacleSelector && config.watchObstacles
      ? config.watchObstacles(
          config.dockObstacleSelector,
          scheduleDockPositionSync,
          config.dockObstacleAttributes,
        )
      : undefined;
  const stopManagedStyleWatch = onManagedStyleChange(doc, (styleId) => {
    if (styleId !== SCOPE_FILTER_BAR_STYLE_ID) {
      scheduleDockPositionSync();
    }
  });
  if (isFloatingOnly) {
    scheduleDockPositionSync();
    scheduleHydrationSettle();
  }

  // Hide the floating dock cleanly whenever a video enters fullscreen playback.
  const onFullscreenChange = (): void => {
    if (doc.fullscreenElement) {
      setPopoverAnchor(null);
      syncObservedObstacles([]);
      dock.hidden = true;
    } else if (isDocked) {
      dock.hidden = false;
      scheduleDockPositionSync();
    }
  };
  doc.addEventListener('fullscreenchange', onFullscreenChange);

  // 6. Reactive state sync for expanded top bar, floating dock, and shared popover.
  const update = (state: ScopeFilterInstrumentState): void => {
    const summary = state.revealAllActive ? EMPTY_HIDDEN_SUMMARY : summarizeHiddenReasons(state);
    latestState = state;
    latestSummary = summary;
    const { total, buckets, breakdownText } = summary;
    const noun = total === 1 ? nounSingular : nounPlural;

    let leadText: string;
    let badgeText: string;
    let badgeMuted: boolean;
    let tooltipText: string;

    if (state.revealAllActive && state.guardTripped) {
      leadText = 'Paused';
      badgeText = 'Guard';
      badgeMuted = false;
      latestPopTitle = `${scopeTitle} filters auto-paused`;
      latestPopSub = 'Stopped rapid re-fetching';
      tooltipText = `${scopeTitle} filters auto-paused to prevent rate-limiting — click to adjust or resume`;
    } else if (state.revealAllActive) {
      leadText = 'Paused';
      badgeText = 'All';
      badgeMuted = true;
      latestPopTitle = `${scopeTitle} shields paused`;
      latestPopSub = `Showing all ${nounPlural}`;
      tooltipText = `${scopeTitle} shields paused — click to adjust ${scopeTitleLower} filters`;
    } else if (total > 0) {
      leadText = 'Filtered';
      badgeText = String(total);
      badgeMuted = false;
      latestPopTitle = `Filtered ${total} ${noun}`;
      latestPopSub = '';
      tooltipText = `Filtered ${total} ${noun} (${breakdownText}) — click to adjust ${scopeTitleLower} filters`;
    } else if (state.hasHideRule) {
      leadText = 'Filtered';
      badgeText = '0';
      badgeMuted = true;
      latestPopTitle = `${scopeTitle} shields active`;
      latestPopSub = `0 ${nounPlural} hidden so far`;
      tooltipText = `${scopeTitle} shields active (0 hidden) — click to adjust ${scopeTitleLower} filters`;
    } else {
      leadText = 'Filters';
      badgeText = 'Off';
      badgeMuted = true;
      latestPopTitle = `${scopeTitle} filters`;
      latestPopSub = patchShields
        ? 'Pick a preset or toggle shields below'
        : 'Toggle filters below to clean up this view';
      tooltipText = `Click to configure ${scopeTitleLower} filters`;
    }

    bar?.status.sync(leadText, badgeText, badgeMuted);
    dockStatus.sync(leadText, badgeText, badgeMuted);
    if (dockTrigger.title !== tooltipText) {
      dockTrigger.title = tooltipText;
    }
    setAttrIfChanged(dockTrigger, 'aria-label', tooltipText);

    if (bar) {
      bar.chips.sync(!state.revealAllActive && buckets.length > 0, buckets, breakdownText);
      syncRevealButton(bar.revealBtn, !state.revealAllActive && total === 0, state.revealAllActive);
      const modeLabel = formatModeTriggerLabel(state, shieldCapabilities);
      setTextIfChanged(bar.modeText, modeLabel);
      setAttrIfChanged(bar.modeBtn, 'aria-label', `${scopeTitle} filter settings: ${modeLabel}`);
    }

    // Subtle badge pop when filtered count ticks up while docked (skip restarting an in-flight pop).
    if (
      isDocked &&
      !state.revealAllActive &&
      lastCount >= 0 &&
      total > lastCount &&
      !badgeAnim &&
      !prefersReducedMotion()
    ) {
      badgeAnim = startAnimation(
        dockStatus.badge,
        [
          { transform: 'scale(1)' },
          { transform: 'scale(1.22)', offset: 0.45 },
          { transform: 'scale(1)' },
        ],
        { duration: 240, easing: 'cubic-bezier(0.34, 1.56, 0.64, 1)' },
        (finished) => {
          if (badgeAnim === finished) {
            badgeAnim = undefined;
          }
        },
      );
    }
    lastCount = total;

    if (popoverAnchor === null) {
      popoverDirty = true;
    } else {
      syncPopover();
    }
  };

  const dispose = (): void => {
    disposed = true;
    if (dockPosRafId !== undefined) {
      rafOwner.cancelAnimationFrame?.(dockPosRafId);
      dockPosRafId = undefined;
    }
    for (const timerId of settleTimerIds) {
      clearTimeout(timerId);
    }
    settleTimerIds.length = 0;
    stopObstacleWatch?.();
    stopManagedStyleWatch();
    obstacleResizeObserver?.disconnect();
    obstacleResizeObserver = undefined;
    observedObstacles.clear();
    view.removeEventListener('resize', scheduleDockPositionSync);
    if (listeningForLoad) {
      view.removeEventListener('load', scheduleDockPositionSync);
    }
    doc.removeEventListener('fullscreenchange', onFullscreenChange);
    observer?.disconnect();
    observer = undefined;
    setPopoverAnchor(null);
    cancelFlightAnimations();
    badgeAnim?.cancel();
    badgeAnim = undefined;
    extraSwitchMap.clear();
    latestState = null;
    popover.remove();
    bar?.root.remove();
    dock.remove();
    releaseStyle();
  };

  return {
    root: bar?.root ?? dock,
    dock,
    update,
    isPopoverOpen: () => popoverAnchor !== null,
    diagnostics: (detailed = false) => {
      const mounted = !disposed && dock.isConnected;
      const visible = mounted && !dock.hidden;
      const meta = {
        tagPrefix,
        visible,
        mounted,
        ...(firstAppliedPlacement ? { initialPlacement: firstAppliedPlacement } : {}),
        appliedPlacement: readAppliedPlacement(),
        repositionCount,
      };
      if (!detailed) {
        return {
          ...meta,
          placement: lastPlacement
            ? {
                right: lastPlacement.right,
                bottom: lastPlacement.bottom,
                dockHeight: Math.round(lastPlacement.dockHeight),
              }
            : { right: 0, bottom: 0, dockHeight: 0 },
          resolveSteps: lastPlacement?.resolveSteps ?? 0,
          hitMaxSteps: lastPlacement?.hitMaxSteps ?? false,
          matchedObstacles: [],
          cornerStackHits: [],
        };
      }
      return {
        ...meta,
        ...diagnoseDockPlacement(doc, dock.hidden ? null : dock, obstacleCtx),
      };
    },
    dispose,
  };
}
