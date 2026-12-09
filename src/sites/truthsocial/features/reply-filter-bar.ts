// Truth Social inline thread filter bar + floating lower-right filter dock &
// settings popover with whimsical FLIP morph animations between the top of the
// post and the bottom-right corner on scroll.
//
// Strictly Trusted Types safe (pure DOM + createElementNS APIs, zero innerHTML),
// zero scroll-event layout polling (driven by IntersectionObserver), GPU-composited
// WAAPI transforms (`transform` + `opacity`), and respects `prefers-reduced-motion`.

import type {
  ContentHideReason,
  ContentShieldState,
  EmojiFilterMode,
  LinkFilterMode,
  MediaFilterMode,
} from '../../../core/content-signals';
import { OWN_ATTR } from '../../../core/surface';
import {
  EMOJI_MODE_CHOICES,
  LINK_MODE_CHOICES,
  MAX_MIN_WORDS_CAP,
  MEDIA_MODE_CHOICES,
} from '../../../features/shared/content-shields';
import { TS_MESSAGES_TRIGGER_SELECTOR, TS_VIRTUOSO_LIST_SELECTOR } from '../selectors';

const SVG_NS = 'http://www.w3.org/2000/svg';

export type ReplyBarHideReason = ContentHideReason | 'keyword' | 'custom';

export interface ReplyFilterBarState {
  readonly hiddenReasons: ReadonlyMap<string | HTMLElement, ReplyBarHideReason>;
  readonly hasHideRule: boolean;
  readonly revealAllActive: boolean;
  readonly matchPosts: boolean;
  readonly shields: ContentShieldState;
}

export interface ReplyFilterBarHandlers {
  readonly toggleReveal: () => void;
  readonly patchShields: (
    patch: (current: ContentShieldState, wasRevealed: boolean) => ContentShieldState,
  ) => void;
}

export interface ReplyFilterBarController {
  readonly root: HTMLDivElement;
  readonly update: (state: ReplyFilterBarState) => void;
  readonly dispose: () => void;
}

export const REPLY_BAR_STYLE_ID = 'feed_sanity_ts_reply_bar';

export const REPLY_BAR_CSS = `
.fs-ts-reply-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 14px;
  margin: 4px 0 8px;
  border: 1px solid var(--fs-host-border, rgba(128, 128, 160, 0.28));
  border-radius: 12px;
  background: var(--fs-host-surface, rgba(128, 128, 160, 0.08));
  color: var(--fs-host-text, inherit);
  font-size: 12.5px;
  line-height: 1.35;
  transform-origin: center center;
  transition: opacity 200ms ease, transform 240ms cubic-bezier(0.22, 1, 0.36, 1);
}
.fs-ts-reply-bar--docked {
  opacity: 0.22;
  transform: scale(0.96);
  pointer-events: none;
}
.fs-ts-reply-bar-stats {
  display: flex;
  align-items: center;
  gap: 6px;
  font-weight: 600;
}
.fs-ts-reply-bar-pills {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.fs-ts-reply-pill {
  appearance: none;
  border: 1px solid var(--fs-host-border, rgba(128, 128, 160, 0.34));
  border-radius: 999px;
  padding: 3px 10px;
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition: background 120ms ease, border-color 120ms ease, color 120ms ease;
}
.fs-ts-reply-pill:hover {
  border-color: var(--fs-host-accent, #5448ee);
}
.fs-ts-reply-pill[aria-pressed="true"] {
  background: var(--fs-host-accent, #5448ee);
  border-color: var(--fs-host-accent, #5448ee);
  color: var(--fs-host-accent-text, #ffffff);
}

/* Floating lower-right reply filter dock + settings popover */
.fs-ts-reply-dock {
  --fs-dock-bg: var(--fs-host-surface, #ffffff);
  --fs-dock-surface-alt: var(--fs-host-surface-alt, #f1f3f8);
  --fs-dock-text: var(--fs-host-text, #161822);
  --fs-dock-muted: var(--fs-host-muted, #5c6375);
  --fs-dock-border: var(--fs-host-border, rgba(100, 110, 140, 0.28));
  --fs-dock-accent: var(--fs-host-accent, #5448ee);
  --fs-dock-accent-text: var(--fs-host-accent-text, #ffffff);
  position: fixed;
  right: 20px;
  bottom: 20px;
  z-index: 2147483000;
  font-family: inherit;
  font-size: 12.5px;
  line-height: 1.35;
  color: var(--fs-dock-text);
  transform-origin: center center;
}
.dark .fs-ts-reply-dock,
[data-theme="dark"] .fs-ts-reply-dock {
  --fs-dock-bg: var(--fs-host-surface, #181a24);
  --fs-dock-surface-alt: var(--fs-host-surface-alt, #232635);
  --fs-dock-text: var(--fs-host-text, #f2f4fa);
  --fs-dock-muted: var(--fs-host-muted, #9aa3ba);
  --fs-dock-border: var(--fs-host-border, rgba(160, 170, 200, 0.24));
}
.fs-ts-reply-dock[hidden] {
  display: none !important;
}
.fs-ts-reply-dock-trigger {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 8px 13px;
  border: 1px solid var(--fs-dock-border);
  border-radius: 999px;
  background: var(--fs-dock-bg);
  color: var(--fs-dock-text);
  font: inherit;
  font-weight: 600;
  cursor: pointer;
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.22), 0 2px 6px rgba(0, 0, 0, 0.12);
  transition: transform 160ms cubic-bezier(0.34, 1.56, 0.64, 1), border-color 140ms ease, box-shadow 160ms ease;
}
.fs-ts-reply-dock-trigger:hover {
  border-color: var(--fs-dock-accent);
  transform: translateY(-2px);
  box-shadow: 0 14px 32px rgba(0, 0, 0, 0.26), 0 3px 8px rgba(0, 0, 0, 0.14);
}
.fs-ts-reply-dock-trigger:active {
  transform: translateY(0) scale(0.98);
}
.fs-ts-reply-dock-trigger:focus-visible {
  outline: 2px solid var(--fs-dock-accent);
  outline-offset: 2px;
}
.fs-ts-reply-dock-icon {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
  color: var(--fs-dock-accent);
}
.fs-ts-reply-dock-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 22px;
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--fs-dock-accent);
  color: var(--fs-dock-accent-text);
  font-size: 11.5px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}
.fs-ts-reply-dock-badge[data-muted="true"] {
  background: var(--fs-dock-surface-alt);
  color: var(--fs-dock-muted);
}
.fs-ts-reply-dock-chevron {
  width: 12px;
  height: 12px;
  flex-shrink: 0;
  color: var(--fs-dock-muted);
  transition: transform 180ms cubic-bezier(0.22, 1, 0.36, 1);
}
.fs-ts-reply-dock-trigger[aria-expanded="true"] .fs-ts-reply-dock-chevron {
  transform: rotate(180deg);
}

.fs-ts-reply-popover {
  position: absolute;
  right: 0;
  bottom: calc(100% + 10px);
  width: 296px;
  max-width: calc(100vw - 32px);
  padding: 12px;
  border: 1px solid var(--fs-dock-border);
  border-radius: 14px;
  background: var(--fs-dock-bg);
  color: var(--fs-dock-text);
  box-shadow: 0 18px 44px rgba(0, 0, 0, 0.28), 0 4px 12px rgba(0, 0, 0, 0.14);
  transform-origin: bottom right;
  animation: fs-ts-popover-in 200ms cubic-bezier(0.34, 1.56, 0.64, 1);
}
.fs-ts-reply-popover[hidden] {
  display: none !important;
}
@keyframes fs-ts-popover-in {
  from {
    opacity: 0;
    transform: translateY(8px) scale(0.94);
  }
  to {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}
.fs-ts-reply-popover-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 10px;
  margin-bottom: 10px;
  border-bottom: 1px solid var(--fs-dock-border);
}
.fs-ts-reply-popover-title {
  font-size: 13px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}
.fs-ts-reply-popover-sub {
  margin-top: 2px;
  font-size: 11.5px;
  color: var(--fs-dock-muted);
}
.fs-ts-reply-popover-note {
  margin: 0 0 10px;
  padding: 6px 8px;
  border-radius: 8px;
  background: var(--fs-dock-surface-alt);
  color: var(--fs-dock-muted);
  font-size: 11px;
}
.fs-ts-reply-popover-rows {
  display: flex;
  flex-direction: column;
  gap: 9px;
}
.fs-ts-reply-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.fs-ts-reply-row--stacked {
  flex-direction: column;
  align-items: stretch;
  gap: 5px;
}
.fs-ts-reply-row-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--fs-dock-text);
}
.fs-ts-reply-segmented {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 3px;
  padding: 3px;
  border-radius: 9px;
  background: var(--fs-dock-surface-alt);
}
.fs-ts-reply-seg-btn {
  appearance: none;
  border: 0;
  border-radius: 6px;
  padding: 4px 6px;
  background: transparent;
  color: var(--fs-dock-muted);
  font: inherit;
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
  transition: background 120ms ease, color 120ms ease;
}
.fs-ts-reply-seg-btn:hover {
  color: var(--fs-dock-text);
}
.fs-ts-reply-seg-btn[aria-pressed="true"] {
  background: var(--fs-dock-accent);
  color: var(--fs-dock-accent-text);
}
.fs-ts-reply-switch {
  appearance: none;
  position: relative;
  width: 34px;
  height: 20px;
  padding: 0;
  border: 1px solid var(--fs-dock-border);
  border-radius: 999px;
  background: var(--fs-dock-surface-alt);
  cursor: pointer;
  flex-shrink: 0;
  transition: background 150ms ease, border-color 150ms ease;
}
.fs-ts-reply-switch::after {
  content: '';
  position: absolute;
  top: 2px;
  left: 2px;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: var(--fs-dock-muted);
  transition: transform 160ms cubic-bezier(0.34, 1.56, 0.64, 1), background 150ms ease;
}
.fs-ts-reply-switch[aria-checked="true"] {
  background: var(--fs-dock-accent);
  border-color: var(--fs-dock-accent);
}
.fs-ts-reply-switch[aria-checked="true"]::after {
  transform: translateX(14px);
  background: var(--fs-dock-accent-text);
}
.fs-ts-reply-stepper {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px;
  border: 1px solid var(--fs-dock-border);
  border-radius: 8px;
  background: var(--fs-dock-surface-alt);
}
.fs-ts-reply-step-btn {
  appearance: none;
  width: 22px;
  height: 22px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--fs-dock-text);
  font: inherit;
  font-size: 14px;
  font-weight: 700;
  line-height: 1;
  cursor: pointer;
}
.fs-ts-reply-step-btn:hover:not(:disabled) {
  background: var(--fs-dock-bg);
}
.fs-ts-reply-step-btn:disabled {
  opacity: 0.4;
  cursor: default;
}
.fs-ts-reply-step-val {
  min-width: 34px;
  text-align: center;
  font-size: 11.5px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}
@media (prefers-reduced-motion: reduce) {
  .fs-ts-reply-bar,
  .fs-ts-reply-dock-trigger,
  .fs-ts-reply-dock-chevron,
  .fs-ts-reply-popover,
  .fs-ts-reply-switch,
  .fs-ts-reply-switch::after {
    animation: none !important;
    transition: none !important;
  }
}
`.trim();

function clampNumber(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function setTextIfChanged(el: HTMLElement, next: string): void {
  if (el.textContent !== next) {
    el.textContent = next;
  }
}

function setBoolAttr(el: HTMLElement, attr: string, value: boolean): void {
  const next = value ? 'true' : 'false';
  if (el.getAttribute(attr) !== next) {
    el.setAttribute(attr, next);
  }
}

function startAnimation(
  el: Element,
  keyframes: Keyframe[],
  options: KeyframeAnimationOptions,
  onDone?: (anim: Animation) => void,
): Animation | undefined {
  if (typeof el.animate !== 'function') {
    return undefined;
  }
  const anim = el.animate(keyframes, options);
  // Prevent unhandled `AbortError` promise rejections when `.cancel()` interrupts an in-flight morph.
  void anim.finished?.catch(() => undefined);
  if (onDone) {
    anim.onfinish = () => onDone(anim);
  }
  return anim;
}

function prefersReducedMotion(): boolean {
  try {
    return globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
  } catch {
    return false;
  }
}

function createActionButton(
  doc: Document,
  opts: {
    readonly className: string;
    readonly ownTag: string;
    readonly text?: string;
    readonly ariaLabel?: string;
    readonly onClick: () => void;
  },
): HTMLButtonElement {
  const btn = doc.createElement('button');
  btn.type = 'button';
  btn.className = opts.className;
  btn.setAttribute(OWN_ATTR, opts.ownTag);
  if (opts.text !== undefined) {
    btn.textContent = opts.text;
  }
  if (opts.ariaLabel !== undefined) {
    btn.setAttribute('aria-label', opts.ariaLabel);
  }
  btn.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    opts.onClick();
  });
  return btn;
}

function createSvgIcon(doc: Document, className: string, pathData: string): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', className);
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('aria-hidden', 'true');
  const path = doc.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', pathData);
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '1.6');
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  svg.append(path);
  return svg;
}

function createSegmentedRow<T extends string>(
  doc: Document,
  labelText: string,
  choices: readonly { readonly value: T; readonly label: string }[],
  onSelect: (value: T) => void,
): { readonly row: HTMLDivElement; readonly setValue: (value: T | null) => void } {
  const row = doc.createElement('div');
  row.className = 'fs-ts-reply-row fs-ts-reply-row--stacked';
  const label = doc.createElement('span');
  label.className = 'fs-ts-reply-row-label';
  label.textContent = labelText;

  const group = doc.createElement('div');
  group.className = 'fs-ts-reply-segmented';
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', labelText);

  const buttons = new Map<T, HTMLButtonElement>();
  for (const choice of choices) {
    const btn = createActionButton(doc, {
      className: 'fs-ts-reply-seg-btn',
      ownTag: 'ts-reply-seg',
      text: choice.label,
      onClick: () => onSelect(choice.value),
    });
    btn.setAttribute('aria-pressed', 'false');
    buttons.set(choice.value, btn);
    group.append(btn);
  }
  row.append(label, group);
  return {
    row,
    setValue: (value) => {
      for (const [choiceValue, btn] of buttons) {
        setBoolAttr(btn, 'aria-pressed', value === choiceValue);
      }
    },
  };
}

function createSwitchRow(
  doc: Document,
  labelText: string,
  onToggle: () => void,
): { readonly row: HTMLDivElement; readonly setChecked: (checked: boolean) => void } {
  const row = doc.createElement('div');
  row.className = 'fs-ts-reply-row';
  const label = doc.createElement('span');
  label.className = 'fs-ts-reply-row-label';
  label.textContent = labelText;

  const sw = createActionButton(doc, {
    className: 'fs-ts-reply-switch',
    ownTag: 'ts-reply-switch',
    ariaLabel: labelText,
    onClick: onToggle,
  });
  sw.setAttribute('role', 'switch');
  sw.setAttribute('aria-checked', 'false');
  row.append(label, sw);
  return {
    row,
    setChecked: (checked) => {
      setBoolAttr(sw, 'aria-checked', checked);
    },
  };
}

function summarizeHiddenReasons(
  hiddenReasons: ReadonlyMap<string | HTMLElement, ReplyBarHideReason>,
): {
  readonly total: number;
  readonly breakdownText: string;
} {
  const counts = { media: 0, tags: 0, links: 0, emoji: 0, other: 0 };
  for (const reason of hiddenReasons.values()) {
    if (reason === 'media-only' || reason === 'media') {
      counts.media++;
    } else if (reason === 'tag-only' || reason === 'mention-spam') {
      counts.tags++;
    } else if (reason === 'external-link' || reason === 'internal-link') {
      counts.links++;
    } else if (reason === 'emoji-only' || reason === 'emoji-spam') {
      counts.emoji++;
    } else {
      counts.other++;
    }
  }
  const parts: string[] = [];
  if (counts.media > 0) {
    parts.push(`${counts.media} media`);
  }
  if (counts.tags > 0) {
    parts.push(`${counts.tags} tags`);
  }
  if (counts.links > 0) {
    parts.push(`${counts.links} links`);
  }
  if (counts.emoji > 0) {
    parts.push(`${counts.emoji} emoji`);
  }
  if (counts.other > 0) {
    parts.push(`${counts.other} other`);
  }
  return { total: hiddenReasons.size, breakdownText: parts.join(' · ') };
}

function computeDockBottomPx(doc: Document): number {
  const trigger = doc.querySelector<HTMLElement>(TS_MESSAGES_TRIGGER_SELECTOR);
  if (!trigger) {
    return 20;
  }
  const rect = trigger.getBoundingClientRect();
  const vh = globalThis.innerHeight || 0;
  if (rect.height > 0 && rect.width > 0 && (vh === 0 || rect.bottom >= vh - 80)) {
    return Math.round(rect.height + 16);
  }
  return 20;
}

/**
 * Mounts the permanent inline reply filter bar above the post's reply list AND
 * a whimsical morphing lower-right floating filter dock + settings popover that
 * slides into place as the user scrolls past the top bar and animates back up
 * when returning to the top of the post.
 */
export function mountReplyFilterBar(
  doc: Document,
  handlers: ReplyFilterBarHandlers,
): ReplyFilterBarController | null {
  const main = doc.querySelector('main');
  if (!main || !doc.body) {
    return null;
  }

  const makePill = (label: string, onClick: () => void): HTMLButtonElement => {
    const btn = createActionButton(doc, {
      className: 'fs-ts-reply-pill',
      ownTag: 'ts-reply-pill',
      text: label,
      onClick,
    });
    btn.setAttribute('aria-pressed', 'false');
    return btn;
  };

  // 1. Permanent inline top bar.
  const root = doc.createElement('div');
  root.className = 'fs-ts-reply-bar';
  root.setAttribute(OWN_ATTR, 'ts-reply-bar');
  root.setAttribute('role', 'region');
  root.setAttribute('aria-label', 'Feed Sanity reply filters');

  const stats = doc.createElement('span');
  stats.className = 'fs-ts-reply-bar-stats';
  stats.setAttribute(OWN_ATTR, 'ts-reply-stats');

  const pills = doc.createElement('div');
  pills.className = 'fs-ts-reply-bar-pills';

  const pillNoMediaOnly = makePill('No media-only', () => {
    handlers.patchShields((cur, wasRevealed) => ({
      ...cur,
      mediaMode: !wasRevealed && cur.mediaMode === 'media-only' ? 'allow' : 'media-only',
    }));
  });
  const pillTextOnly = makePill('Text only', () => {
    handlers.patchShields((cur, wasRevealed) => ({
      ...cur,
      mediaMode: !wasRevealed && cur.mediaMode === 'all' ? 'allow' : 'all',
    }));
  });
  const pillNoTagSpam = makePill('No tag spam', () => {
    handlers.patchShields((cur, wasRevealed) => {
      const turnOn = wasRevealed || !(cur.hideTagOnly || cur.limitMentions);
      return { ...cur, hideTagOnly: turnOn, limitMentions: turnOn };
    });
  });
  const pillNoLinks = makePill('No links', () => {
    handlers.patchShields((cur, wasRevealed) => ({
      ...cur,
      linkMode: wasRevealed || cur.linkMode === 'allow' ? 'all' : 'allow',
    }));
  });
  const pillReveal = makePill('Reveal all', handlers.toggleReveal);

  pills.append(pillNoMediaOnly, pillTextOnly, pillNoTagSpam, pillNoLinks, pillReveal);
  root.append(stats, pills);

  const list = main.querySelector(TS_VIRTUOSO_LIST_SELECTOR);
  if (list?.parentElement) {
    list.before(root);
  } else {
    main.prepend(root);
  }

  // 2. Floating lower-right dock + settings popover.
  const dock = doc.createElement('div');
  dock.className = 'fs-ts-reply-dock';
  dock.setAttribute(OWN_ATTR, 'ts-reply-dock');
  dock.hidden = true;

  let popoverOpen = false;
  const dockTrigger = createActionButton(doc, {
    className: 'fs-ts-reply-dock-trigger',
    ownTag: 'ts-reply-dock-trigger',
    ariaLabel: 'Reply filters',
    onClick: () => setPopoverOpen(!popoverOpen),
  });
  dockTrigger.setAttribute('aria-haspopup', 'dialog');
  dockTrigger.setAttribute('aria-expanded', 'false');

  const filterIcon = createSvgIcon(
    doc,
    'fs-ts-reply-dock-icon',
    'M2 3.5h12L9.5 8.2v3.6l-3 1.4V8.2L2 3.5Z',
  );
  const dockLabel = doc.createElement('span');
  dockLabel.setAttribute(OWN_ATTR, 'ts-reply-dock-label');
  dockLabel.textContent = 'Filtered';
  const dockBadge = doc.createElement('span');
  dockBadge.className = 'fs-ts-reply-dock-badge';
  dockBadge.setAttribute(OWN_ATTR, 'ts-reply-dock-badge');
  dockBadge.textContent = '0';
  const dockChevron = createSvgIcon(doc, 'fs-ts-reply-dock-chevron', 'M4.5 9.5L8 6l3.5 3.5');
  dockTrigger.append(filterIcon, dockLabel, dockBadge, dockChevron);

  const popover = doc.createElement('div');
  popover.className = 'fs-ts-reply-popover';
  popover.setAttribute(OWN_ATTR, 'ts-reply-popover');
  popover.setAttribute('role', 'dialog');
  popover.setAttribute('aria-label', 'Reply filter settings');
  popover.hidden = true;

  const popHead = doc.createElement('div');
  popHead.className = 'fs-ts-reply-popover-head';
  const popTitleWrap = doc.createElement('div');
  const popTitle = doc.createElement('div');
  popTitle.className = 'fs-ts-reply-popover-title';
  popTitle.setAttribute(OWN_ATTR, 'ts-reply-pop-title');
  const popSub = doc.createElement('div');
  popSub.className = 'fs-ts-reply-popover-sub';
  popSub.setAttribute(OWN_ATTR, 'ts-reply-pop-sub');
  popTitleWrap.append(popTitle, popSub);

  const popReveal = makePill('Reveal all', handlers.toggleReveal);
  popHead.append(popTitleWrap, popReveal);

  const popMatchNote = doc.createElement('p');
  popMatchNote.className = 'fs-ts-reply-popover-note';
  popMatchNote.textContent = 'Mirroring Feed Posts shields — edits apply to replies.';
  popMatchNote.hidden = true;

  const popRows = doc.createElement('div');
  popRows.className = 'fs-ts-reply-popover-rows';

  const mediaRow = createSegmentedRow<MediaFilterMode>(
    doc,
    'Photos & videos',
    MEDIA_MODE_CHOICES,
    (mediaMode) => {
      handlers.patchShields((cur) => ({ ...cur, mediaMode }));
    },
  );
  const linkRow = createSegmentedRow<LinkFilterMode>(
    doc,
    'Links',
    LINK_MODE_CHOICES,
    (linkMode) => {
      handlers.patchShields((cur) => ({ ...cur, linkMode }));
    },
  );
  const emojiRow = createSegmentedRow<EmojiFilterMode>(
    doc,
    'Emojis',
    EMOJI_MODE_CHOICES,
    (emojiMode) => {
      handlers.patchShields((cur) => ({ ...cur, emojiMode }));
    },
  );
  const tagOnlyRow = createSwitchRow(doc, 'Hide tag-only replies', () => {
    handlers.patchShields((cur, wasRevealed) => ({
      ...cur,
      hideTagOnly: wasRevealed ? true : !cur.hideTagOnly,
    }));
  });
  const mentionSpamRow = createSwitchRow(doc, 'Block @mention spam', () => {
    handlers.patchShields((cur, wasRevealed) => ({
      ...cur,
      limitMentions: wasRevealed ? true : !cur.limitMentions,
    }));
  });

  // Min written words stepper.
  const minWordsRow = doc.createElement('div');
  minWordsRow.className = 'fs-ts-reply-row';
  const minWordsLabel = doc.createElement('span');
  minWordsLabel.className = 'fs-ts-reply-row-label';
  minWordsLabel.textContent = 'Min written words';
  const stepper = doc.createElement('div');
  stepper.className = 'fs-ts-reply-stepper';
  const minWordsDec = createActionButton(doc, {
    className: 'fs-ts-reply-step-btn',
    ownTag: 'ts-reply-step',
    text: '−',
    ariaLabel: 'Decrease minimum written words',
    onClick: () => {
      handlers.patchShields((cur) => ({ ...cur, minWords: Math.max(0, cur.minWords - 1) }));
    },
  });
  const minWordsVal = doc.createElement('span');
  minWordsVal.className = 'fs-ts-reply-step-val';
  minWordsVal.setAttribute(OWN_ATTR, 'ts-reply-step-val');
  minWordsVal.textContent = 'Off';
  const minWordsInc = createActionButton(doc, {
    className: 'fs-ts-reply-step-btn',
    ownTag: 'ts-reply-step',
    text: '+',
    ariaLabel: 'Increase minimum written words',
    onClick: () => {
      handlers.patchShields((cur) => ({
        ...cur,
        minWords: Math.min(MAX_MIN_WORDS_CAP, cur.minWords + 1),
      }));
    },
  });
  stepper.append(minWordsDec, minWordsVal, minWordsInc);
  minWordsRow.append(minWordsLabel, stepper);

  popRows.append(
    mediaRow.row,
    linkRow.row,
    emojiRow.row,
    tagOnlyRow.row,
    mentionSpamRow.row,
    minWordsRow,
  );
  popover.append(popHead, popMatchNote, popRows);
  dock.append(popover, dockTrigger);
  doc.body.append(dock);

  // 3. Popover open/close + dismissal handling (lightweight, zero hot-path layout reads).
  const onOutsidePointerDown = (event: PointerEvent): void => {
    const target = event.target;
    if (target instanceof Node && !dock.contains(target)) {
      setPopoverOpen(false);
    }
  };

  const onEscapeKey = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      setPopoverOpen(false);
      dockTrigger.focus();
    }
  };

  let latestState: ReplyFilterBarState | null = null;
  let popoverDirty = false;

  const syncPopoverControls = (state: ReplyFilterBarState): void => {
    const active = !state.revealAllActive;
    popMatchNote.hidden = !state.matchPosts;
    mediaRow.setValue(active ? state.shields.mediaMode : null);
    linkRow.setValue(active ? state.shields.linkMode : null);
    emojiRow.setValue(active ? state.shields.emojiMode : null);
    tagOnlyRow.setChecked(active && state.shields.hideTagOnly);
    mentionSpamRow.setChecked(active && state.shields.limitMentions);
    const minWords = state.shields.minWords;
    setTextIfChanged(minWordsVal, minWords > 0 ? `${minWords}+` : 'Off');
    minWordsDec.disabled = minWords <= 0;
    minWordsInc.disabled = minWords >= MAX_MIN_WORDS_CAP;
    popoverDirty = false;
  };

  const setPopoverOpen = (open: boolean): void => {
    if (popoverOpen === open) {
      return;
    }
    popoverOpen = open;
    if (open && popoverDirty && latestState) {
      syncPopoverControls(latestState);
    }
    popover.hidden = !open;
    setBoolAttr(dockTrigger, 'aria-expanded', open);
    if (open) {
      doc.addEventListener('pointerdown', onOutsidePointerDown, true);
      doc.addEventListener('keydown', onEscapeKey, true);
    } else {
      doc.removeEventListener('pointerdown', onOutsidePointerDown, true);
      doc.removeEventListener('keydown', onEscapeKey, true);
    }
  };

  // 4. Whimsical FLIP morph animation between top bar <-> lower-right dock.
  let isDocked = false;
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
    if (nextDocked === isDocked) {
      return;
    }
    isDocked = nextDocked;
    cancelFlightAnimations();

    const shouldAnimate = animate && !prefersReducedMotion();

    if (nextDocked) {
      const fromRect = shouldAnimate ? (knownBarRect ?? root.getBoundingClientRect()) : null;
      dock.style.bottom = `${computeDockBottomPx(doc)}px`;
      dock.hidden = false;
      root.classList.add('fs-ts-reply-bar--docked');

      if (shouldAnimate && fromRect && fromRect.width > 0) {
        const toRect = dock.getBoundingClientRect();
        if (toRect.width > 0 && toRect.height > 0) {
          const vh = globalThis.innerHeight || 800;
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

    // Returning to the top of the post: read dock geometry BEFORE closing popover/hiding to avoid layout thrash.
    const fromRect = shouldAnimate ? dock.getBoundingClientRect() : null;
    setPopoverOpen(false);
    dock.hidden = true;
    root.classList.remove('fs-ts-reply-bar--docked');

    if (shouldAnimate && fromRect && fromRect.width > 0) {
      const toRect = knownBarRect ?? root.getBoundingClientRect();
      if (toRect.width > 0 && toRect.height > 0) {
        const dx = fromRect.left + fromRect.width / 2 - (toRect.left + toRect.width / 2);
        const dy = fromRect.top + fromRect.height / 2 - (toRect.top + toRect.height / 2);
        const sx = clampNumber(fromRect.width / toRect.width, 0.35, 0.85);
        const sy = clampNumber(fromRect.height / toRect.height, 0.72, 1.15);
        activeBarAnim = startAnimation(
          root,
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
  if (typeof globalThis.IntersectionObserver === 'function') {
    let hasObservedInitial = false;
    observer = new globalThis.IntersectionObserver(
      (entries) => {
        const entry = entries.at(-1);
        if (!entry) {
          return;
        }
        const animate = hasObservedInitial;
        hasObservedInitial = true;
        if (
          !root.isConnected ||
          entry.boundingClientRect.width <= 0 ||
          entry.boundingClientRect.height <= 0
        ) {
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
    observer.observe(root);
  }

  // 5. Reactive state sync for both inline top bar and floating dock + popover.
  const update = (state: ReplyFilterBarState): void => {
    latestState = state;
    const { total, breakdownText } = summarizeHiddenReasons(state.hiddenReasons);
    const noun = total === 1 ? 'reply' : 'replies';

    if (state.revealAllActive) {
      setTextIfChanged(stats, 'Reply shields paused (showing all replies)');
      setTextIfChanged(dockLabel, 'Paused');
      setTextIfChanged(dockBadge, 'All');
      dockBadge.setAttribute('data-muted', 'true');
      dockTrigger.title = 'Reply shields paused — click to adjust reply filters';
      setTextIfChanged(popTitle, 'Reply shields paused');
      setTextIfChanged(popSub, 'Showing all replies on this post');
    } else if (total > 0) {
      setTextIfChanged(stats, `Filtered ${total} ${noun} (${breakdownText})`);
      setTextIfChanged(dockLabel, 'Filtered');
      setTextIfChanged(dockBadge, String(total));
      dockBadge.removeAttribute('data-muted');
      dockTrigger.title = `Filtered ${total} ${noun} (${breakdownText}) — click to adjust reply filters`;
      setTextIfChanged(popTitle, `Filtered ${total} ${noun}`);
      setTextIfChanged(popSub, breakdownText);
    } else if (state.hasHideRule) {
      setTextIfChanged(stats, 'Reply shields active (0 hidden)');
      setTextIfChanged(dockLabel, 'Filtered');
      setTextIfChanged(dockBadge, '0');
      dockBadge.setAttribute('data-muted', 'true');
      dockTrigger.title = 'Reply shields active (0 hidden) — click to adjust reply filters';
      setTextIfChanged(popTitle, 'Reply shields active');
      setTextIfChanged(popSub, '0 replies hidden so far');
    } else {
      setTextIfChanged(stats, 'Reply shields');
      setTextIfChanged(dockLabel, 'Filters');
      setTextIfChanged(dockBadge, 'Off');
      dockBadge.setAttribute('data-muted', 'true');
      dockTrigger.title = 'Click to configure reply filters';
      setTextIfChanged(popTitle, 'Reply filters');
      setTextIfChanged(popSub, 'Toggle shields below');
    }

    // Subtle badge pop when filtered count ticks up while docked.
    if (
      isDocked &&
      !state.revealAllActive &&
      lastCount >= 0 &&
      total > lastCount &&
      !prefersReducedMotion()
    ) {
      badgeAnim?.cancel();
      badgeAnim = startAnimation(
        dockBadge,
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

    const active = !state.revealAllActive;
    setBoolAttr(
      pillNoMediaOnly,
      'aria-pressed',
      active && state.shields.mediaMode === 'media-only',
    );
    setBoolAttr(pillTextOnly, 'aria-pressed', active && state.shields.mediaMode === 'all');
    setBoolAttr(
      pillNoTagSpam,
      'aria-pressed',
      active && (state.shields.hideTagOnly || state.shields.limitMentions),
    );
    setBoolAttr(pillNoLinks, 'aria-pressed', active && state.shields.linkMode !== 'allow');

    const hideReveal = !state.revealAllActive && total === 0;
    pillReveal.hidden = hideReveal;
    setBoolAttr(pillReveal, 'aria-pressed', state.revealAllActive);
    setTextIfChanged(pillReveal, state.revealAllActive ? 'Re-hide filtered' : 'Reveal all');
    popReveal.hidden = hideReveal;
    setBoolAttr(popReveal, 'aria-pressed', state.revealAllActive);
    setTextIfChanged(popReveal, state.revealAllActive ? 'Re-hide' : 'Reveal all');

    if (popoverOpen) {
      syncPopoverControls(state);
    } else {
      popoverDirty = true;
    }
  };

  const dispose = (): void => {
    observer?.disconnect();
    observer = undefined;
    setPopoverOpen(false);
    cancelFlightAnimations();
    badgeAnim?.cancel();
    badgeAnim = undefined;
    root.remove();
    dock.remove();
  };

  return {
    root,
    update,
    dispose,
  };
}
