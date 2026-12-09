// Unified Truth Social reply filter instrument:
// - Expanded inline toolbar above the reply list (`.fs-ts-reply-bar`)
// - Compact floating lower-right pill on scroll (`.fs-ts-reply-dock`)
// - One shared settings popover (`.fs-ts-reply-popover`) opening downward from
//   the top bar or upward from the floating dock, with 1-click Presets
//   (`Off` | `Anti-Spam` | `Text-First`), named breakdown chips (zero "other"),
//   and full fine-tune controls that preserve saved selections while paused.
//
// Strictly Trusted Types safe (pure DOM + createElementNS APIs, zero innerHTML),
// zero scroll-event layout polling (IntersectionObserver), GPU-composited FLIP
// WAAPI transforms (`transform` + `opacity`), and respects `prefers-reduced-motion`.

import type {
  ContentHideReason,
  ContentShieldPresetId,
  ContentShieldState,
  EmojiFilterMode,
  LinkFilterMode,
  MediaFilterMode,
} from '../../../core/content-signals';
import type { ModeChoice } from '../../../features/shared/content-shields';
import {
  CONTENT_SHIELD_PRESETS,
  countActiveContentShields,
  detectContentShieldPreset,
} from '../../../core/content-signals';
import { OWN_ATTR } from '../../../core/surface';
import { EMOJI_MODE_CHOICES, MAX_MIN_WORDS_CAP } from '../../../features/shared/content-shields';
import { TS_MESSAGES_TRIGGER_SELECTOR, TS_VIRTUOSO_LIST_SELECTOR } from '../selectors';

const SVG_NS = 'http://www.w3.org/2000/svg';
const POPOVER_ID = 'fs-ts-reply-popover';
const MAX_INLINE_CHIPS = 3;

const POPOVER_MEDIA_CHOICES: readonly ModeChoice<MediaFilterMode>[] = [
  { value: 'allow', label: 'Allow' },
  { value: 'media-only', label: 'Media-only' },
  { value: 'all', label: 'Hide all' },
];

const POPOVER_LINK_CHOICES: readonly ModeChoice<LinkFilterMode>[] = [
  { value: 'allow', label: 'Allow' },
  { value: 'external', label: 'External' },
  { value: 'all', label: 'Hide all' },
];

const PRESET_BAR_LABELS: Readonly<Record<ContentShieldPresetId, string>> = {
  clean: 'Off',
  'anti-spam': 'Anti-Spam',
  'text-first': 'Text-First',
};

const PRESET_STATE_BY_ID: ReadonlyMap<ContentShieldPresetId, ContentShieldState> = new Map(
  CONTENT_SHIELD_PRESETS.map((p) => [p.id, p.state]),
);

const PRESET_CHOICES: readonly (ModeChoice<ContentShieldPresetId> & {
  readonly title: string;
})[] = CONTENT_SHIELD_PRESETS.map((p) => ({
  value: p.id,
  label: PRESET_BAR_LABELS[p.id],
  title: p.description,
}));

export type ReplyBarHideReason = ContentHideReason | 'keyword' | 'custom';

// Exhaustive compile-time mapping from every hide reason to its plain-English chip label (zero "other").
const REASON_BUCKET_LABEL: Readonly<Record<ReplyBarHideReason, string>> = {
  'media-only': 'media',
  media: 'media',
  'tag-only': 'tags',
  'mention-spam': 'tags',
  'external-link': 'links',
  'internal-link': 'links',
  'emoji-only': 'emoji',
  'emoji-spam': 'emoji',
  short: 'short',
  keyword: 'muted',
  custom: 'rules',
};

interface ReasonBucket {
  readonly label: string;
  readonly count: number;
}

interface HiddenSummary {
  readonly total: number;
  readonly buckets: readonly ReasonBucket[];
  readonly breakdownText: string;
}

const EMPTY_HIDDEN_SUMMARY: HiddenSummary = {
  total: 0,
  buckets: [],
  breakdownText: '',
};

export interface ReplyFilterBarState {
  readonly hiddenReasons: ReadonlyMap<string | HTMLElement, ReplyBarHideReason>;
  readonly hasHideRule: boolean;
  readonly revealAllActive: boolean;
  readonly matchPosts: boolean;
  readonly shields: ContentShieldState;
}

export interface ReplyFilterBarHandlers {
  readonly toggleReveal: () => void;
  readonly patchShields: (patch: (current: ContentShieldState) => ContentShieldState) => void;
}

export interface ReplyFilterBarController {
  readonly root: HTMLDivElement;
  readonly update: (state: ReplyFilterBarState) => void;
  readonly dispose: () => void;
}

export const REPLY_BAR_STYLE_ID = 'feed_sanity_ts_reply_bar';

export const REPLY_BAR_CSS = `
/* Shared visual tokens across expanded inline bar, floating dock, and shared popover */
.fs-ts-reply-bar,
.fs-ts-reply-dock,
.fs-ts-reply-popover {
  --fs-rf-bg: var(--fs-host-surface, #ffffff);
  --fs-rf-surface-alt: var(--fs-host-surface-alt, #f1f3f8);
  --fs-rf-text: var(--fs-host-text, #161822);
  --fs-rf-muted: var(--fs-host-muted, #5c6375);
  --fs-rf-border: var(--fs-host-border, rgba(100, 110, 140, 0.28));
  --fs-rf-accent: var(--fs-host-accent, #5448ee);
  --fs-rf-accent-text: var(--fs-host-accent-text, #ffffff);
  font-family: inherit;
  font-size: 12.5px;
  line-height: 1.35;
  color: var(--fs-rf-text);
}
.dark .fs-ts-reply-bar,
[data-theme="dark"] .fs-ts-reply-bar,
.dark .fs-ts-reply-dock,
[data-theme="dark"] .fs-ts-reply-dock,
.dark .fs-ts-reply-popover,
[data-theme="dark"] .fs-ts-reply-popover {
  --fs-rf-bg: var(--fs-host-surface, #181a24);
  --fs-rf-surface-alt: var(--fs-host-surface-alt, #232635);
  --fs-rf-text: var(--fs-host-text, #f2f4fa);
  --fs-rf-muted: var(--fs-host-muted, #9aa3ba);
  --fs-rf-border: var(--fs-host-border, rgba(160, 170, 200, 0.24));
}

.fs-ts-reply-chips[hidden],
.fs-ts-reply-ghost[hidden],
.fs-ts-reply-dock[hidden],
.fs-ts-reply-popover[hidden],
.fs-ts-reply-popover-sub[hidden],
.fs-ts-reply-popover-note[hidden] {
  display: none !important;
}

/* 1. Expanded inline toolbar at top of replies */
.fs-ts-reply-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 10px;
  padding: 7px 12px;
  margin: 4px 0 8px;
  border: 1px solid var(--fs-rf-border);
  border-radius: 14px;
  background: var(--fs-rf-bg);
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.08);
  transform-origin: center center;
  transition: opacity 200ms ease, transform 240ms cubic-bezier(0.22, 1, 0.36, 1);
}
.fs-ts-reply-bar--docked {
  opacity: 0.2;
  transform: scale(0.96);
  pointer-events: none;
}
.fs-ts-reply-bar-lead {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.fs-ts-reply-anchor {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-weight: 600;
  white-space: nowrap;
}
.fs-ts-reply-icon {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
  color: var(--fs-rf-accent);
}
.fs-ts-reply-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 22px;
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--fs-rf-accent);
  color: var(--fs-rf-accent-text);
  font-size: 11.5px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}
.fs-ts-reply-badge[data-muted="true"] {
  background: var(--fs-rf-surface-alt);
  color: var(--fs-rf-muted);
}
.fs-ts-reply-chips {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
}
.fs-ts-reply-chip {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--fs-rf-surface-alt);
  color: var(--fs-rf-muted);
  font-size: 11px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.fs-ts-reply-bar-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-left: auto;
}
.fs-ts-reply-ghost {
  appearance: none;
  border: 1px solid transparent;
  border-radius: 999px;
  padding: 4px 10px;
  background: transparent;
  color: var(--fs-rf-muted);
  font: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  transition: background 120ms ease, color 120ms ease, border-color 120ms ease;
}
.fs-ts-reply-ghost:hover {
  background: var(--fs-rf-surface-alt);
  color: var(--fs-rf-text);
}
.fs-ts-reply-ghost[data-active="true"] {
  background: var(--fs-rf-surface-alt);
  border-color: var(--fs-rf-accent);
  color: var(--fs-rf-text);
}
.fs-ts-reply-ghost:focus-visible,
.fs-ts-reply-mode-btn:focus-visible,
.fs-ts-reply-dock-trigger:focus-visible,
.fs-ts-reply-seg-btn:focus-visible,
.fs-ts-reply-switch:focus-visible,
.fs-ts-reply-step-btn:focus-visible {
  outline: 2px solid var(--fs-rf-accent);
  outline-offset: 2px;
}
.fs-ts-reply-mode-btn {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border: 1px solid var(--fs-rf-border);
  border-radius: 999px;
  background: var(--fs-rf-surface-alt);
  color: var(--fs-rf-text);
  font: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  transition: border-color 140ms ease, background 140ms ease;
}
.fs-ts-reply-mode-btn:hover,
.fs-ts-reply-mode-btn[aria-expanded="true"] {
  border-color: var(--fs-rf-accent);
}
.fs-ts-reply-chevron {
  width: 12px;
  height: 12px;
  flex-shrink: 0;
  color: var(--fs-rf-muted);
  transition: transform 180ms cubic-bezier(0.22, 1, 0.36, 1);
}
.fs-ts-reply-mode-btn[aria-expanded="true"] .fs-ts-reply-chevron,
.fs-ts-reply-dock-trigger[aria-expanded="true"] .fs-ts-reply-chevron {
  transform: rotate(180deg);
}

/* 2. Compact floating lower-right dock (morphed twin of the top bar's lead anchor) */
.fs-ts-reply-dock {
  position: fixed;
  right: 20px;
  bottom: 20px;
  z-index: 2147483000;
  transform-origin: center center;
}
.fs-ts-reply-dock-trigger {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 7px 13px;
  border: 1px solid var(--fs-rf-border);
  border-radius: 999px;
  background: var(--fs-rf-bg);
  color: var(--fs-rf-text);
  font: inherit;
  font-weight: 600;
  cursor: pointer;
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.22), 0 2px 6px rgba(0, 0, 0, 0.12);
  transition: transform 160ms cubic-bezier(0.34, 1.56, 0.64, 1), border-color 140ms ease, box-shadow 160ms ease;
}
.fs-ts-reply-dock-trigger:hover {
  border-color: var(--fs-rf-accent);
  transform: translateY(-2px);
  box-shadow: 0 14px 32px rgba(0, 0, 0, 0.26), 0 3px 8px rgba(0, 0, 0, 0.14);
}
.fs-ts-reply-dock-trigger:active {
  transform: translateY(0) scale(0.98);
}

/* 3. Shared viewport-level settings popover (never clipped by Virtuoso overflow or stacking contexts) */
.fs-ts-reply-popover {
  position: fixed;
  right: 20px;
  z-index: 2147483001;
  width: 304px;
  max-width: calc(100vw - 32px);
  max-height: calc(100vh - 32px);
  overflow-y: auto;
  padding: 12px;
  border: 1px solid var(--fs-rf-border);
  border-radius: 14px;
  background: var(--fs-rf-bg);
  color: var(--fs-rf-text);
  box-shadow: 0 18px 44px rgba(0, 0, 0, 0.28), 0 4px 12px rgba(0, 0, 0, 0.14);
}
.fs-ts-reply-popover[data-placement="down"] {
  transform-origin: top right;
  animation: fs-ts-popover-down 190ms cubic-bezier(0.34, 1.56, 0.64, 1);
}
.fs-ts-reply-popover[data-placement="up"] {
  transform-origin: bottom right;
  animation: fs-ts-popover-up 190ms cubic-bezier(0.34, 1.56, 0.64, 1);
}
@keyframes fs-ts-popover-down {
  from {
    opacity: 0;
    transform: translateY(-6px) scale(0.95);
  }
  to {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}
@keyframes fs-ts-popover-up {
  from {
    opacity: 0;
    transform: translateY(8px) scale(0.95);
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
  border-bottom: 1px solid var(--fs-rf-border);
}
.fs-ts-reply-popover-title {
  font-size: 13px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}
.fs-ts-reply-popover-sub {
  margin-top: 3px;
  font-size: 11.5px;
  color: var(--fs-rf-muted);
}
.fs-ts-reply-popover-chips {
  margin-top: 5px;
}
.fs-ts-reply-popover-note {
  margin: 0 0 10px;
  padding: 6px 9px;
  border-radius: 8px;
  background: var(--fs-rf-surface-alt);
  color: var(--fs-rf-muted);
  font-size: 11px;
}
.fs-ts-reply-popover-note--paused {
  border: 1px solid var(--fs-rf-accent);
  color: var(--fs-rf-text);
}
.fs-ts-reply-popover-section {
  margin-bottom: 10px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--fs-rf-border);
}
.fs-ts-reply-popover-rows {
  display: flex;
  flex-direction: column;
  gap: 9px;
  transition: opacity 150ms ease;
}
.fs-ts-reply-popover-rows[data-paused="true"] {
  opacity: 0.58;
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
  color: var(--fs-rf-text);
}
.fs-ts-reply-segmented {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 3px;
  padding: 3px;
  border-radius: 9px;
  background: var(--fs-rf-surface-alt);
}
.fs-ts-reply-seg-btn {
  appearance: none;
  border: 0;
  border-radius: 6px;
  padding: 4px 6px;
  background: transparent;
  color: var(--fs-rf-muted);
  font: inherit;
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
  transition: background 120ms ease, color 120ms ease;
}
.fs-ts-reply-seg-btn:hover {
  color: var(--fs-rf-text);
}
.fs-ts-reply-seg-btn[aria-pressed="true"],
.fs-ts-reply-seg-btn[aria-checked="true"] {
  background: var(--fs-rf-accent);
  color: var(--fs-rf-accent-text);
}
.fs-ts-reply-switch {
  appearance: none;
  position: relative;
  width: 34px;
  height: 20px;
  padding: 0;
  border: 1px solid var(--fs-rf-border);
  border-radius: 999px;
  background: var(--fs-rf-surface-alt);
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
  background: var(--fs-rf-muted);
  transition: transform 160ms cubic-bezier(0.34, 1.56, 0.64, 1), background 150ms ease;
}
.fs-ts-reply-switch[aria-checked="true"] {
  background: var(--fs-rf-accent);
  border-color: var(--fs-rf-accent);
}
.fs-ts-reply-switch[aria-checked="true"]::after {
  transform: translateX(14px);
  background: var(--fs-rf-accent-text);
}
.fs-ts-reply-stepper {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px;
  border: 1px solid var(--fs-rf-border);
  border-radius: 8px;
  background: var(--fs-rf-surface-alt);
}
.fs-ts-reply-step-btn {
  appearance: none;
  width: 22px;
  height: 22px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--fs-rf-text);
  font: inherit;
  font-size: 14px;
  font-weight: 700;
  line-height: 1;
  cursor: pointer;
}
.fs-ts-reply-step-btn:hover:not(:disabled) {
  background: var(--fs-rf-bg);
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
  .fs-ts-reply-ghost,
  .fs-ts-reply-mode-btn,
  .fs-ts-reply-dock-trigger,
  .fs-ts-reply-chevron,
  .fs-ts-reply-popover,
  .fs-ts-reply-popover-rows,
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

function setAttrIfChanged(el: HTMLElement, attr: string, next: string): void {
  if (el.getAttribute(attr) !== next) {
    el.setAttribute(attr, next);
  }
}

function setBoolAttr(el: HTMLElement, attr: string, value: boolean): void {
  setAttrIfChanged(el, attr, value ? 'true' : 'false');
}

function setPresenceAttr(el: HTMLElement, attr: string, present: boolean): void {
  if (present) {
    setAttrIfChanged(el, attr, 'true');
  } else if (el.hasAttribute(attr)) {
    el.removeAttribute(attr);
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

function createLabeledRow(doc: Document, labelText: string, stacked = false): HTMLDivElement {
  const row = doc.createElement('div');
  row.className = stacked ? 'fs-ts-reply-row fs-ts-reply-row--stacked' : 'fs-ts-reply-row';
  const label = doc.createElement('span');
  label.className = 'fs-ts-reply-row-label';
  label.textContent = labelText;
  row.append(label);
  return row;
}

function createSegmentedRow<T extends string>(
  doc: Document,
  labelText: string,
  choices: readonly (ModeChoice<T> & { readonly title?: string })[],
  onSelect: (value: T) => void,
  mode: 'group' | 'radiogroup' = 'group',
): { readonly row: HTMLDivElement; readonly setValue: (value: T | null) => void } {
  const row = createLabeledRow(doc, labelText, true);
  const group = doc.createElement('div');
  group.className = 'fs-ts-reply-segmented';
  group.setAttribute('role', mode);
  group.setAttribute('aria-label', labelText);

  const isRadio = mode === 'radiogroup';
  const stateAttr = isRadio ? 'aria-checked' : 'aria-pressed';
  const buttons: Array<{ readonly value: T; readonly btn: HTMLButtonElement }> = [];
  for (let i = 0; i < choices.length; i++) {
    const choice = choices[i]!;
    const btn = createActionButton(doc, {
      className: 'fs-ts-reply-seg-btn',
      ownTag: isRadio ? 'ts-reply-preset' : 'ts-reply-seg',
      text: choice.label,
      onClick: () => onSelect(choice.value),
    });
    if (isRadio) {
      btn.setAttribute('role', 'radio');
      btn.tabIndex = i === 0 ? 0 : -1;
    }
    if (choice.title) {
      btn.title = choice.title;
    }
    btn.setAttribute(stateAttr, 'false');
    buttons.push({ value: choice.value, btn });
    group.append(btn);
  }
  if (isRadio && buttons.length > 1) {
    group.addEventListener('keydown', (event) => {
      let delta = 0;
      if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
        delta = 1;
      } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
        delta = -1;
      } else {
        return;
      }
      const idx = buttons.findIndex((entry) => entry.btn === doc.activeElement);
      if (idx === -1) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      const next = buttons[(idx + delta + buttons.length) % buttons.length];
      if (next) {
        next.btn.focus();
        onSelect(next.value);
      }
    });
  }
  row.append(group);
  return {
    row,
    setValue: (value) => {
      let hasMatchedRadio = false;
      for (const { value: choiceValue, btn } of buttons) {
        const active = value === choiceValue;
        setBoolAttr(btn, stateAttr, active);
        if (isRadio) {
          btn.tabIndex = active ? 0 : -1;
          if (active) {
            hasMatchedRadio = true;
          }
        }
      }
      if (isRadio && !hasMatchedRadio && buttons[0]) {
        buttons[0].btn.tabIndex = 0;
      }
    },
  };
}

function createSwitchRow(
  doc: Document,
  labelText: string,
  onToggle: () => void,
): { readonly row: HTMLDivElement; readonly setChecked: (checked: boolean) => void } {
  const row = createLabeledRow(doc, labelText);
  const sw = createActionButton(doc, {
    className: 'fs-ts-reply-switch',
    ownTag: 'ts-reply-switch',
    ariaLabel: labelText,
    onClick: onToggle,
  });
  sw.setAttribute('role', 'switch');
  sw.setAttribute('aria-checked', 'false');
  row.append(sw);
  return {
    row,
    setChecked: (checked) => {
      setBoolAttr(sw, 'aria-checked', checked);
    },
  };
}

function createStepperRow(
  doc: Document,
  labelText: string,
  opts: {
    readonly max: number;
    readonly onStep: (delta: -1 | 1) => void;
  },
): { readonly row: HTMLDivElement; readonly setValue: (value: number) => void } {
  const row = createLabeledRow(doc, labelText);
  const stepper = doc.createElement('div');
  stepper.className = 'fs-ts-reply-stepper';
  stepper.setAttribute('role', 'group');
  stepper.setAttribute('aria-label', labelText);

  const dec = createActionButton(doc, {
    className: 'fs-ts-reply-step-btn',
    ownTag: 'ts-reply-step',
    text: '−',
    ariaLabel: 'Decrease minimum written words',
    onClick: () => opts.onStep(-1),
  });
  const val = doc.createElement('span');
  val.className = 'fs-ts-reply-step-val';
  val.setAttribute(OWN_ATTR, 'ts-reply-step-val');
  val.setAttribute('aria-live', 'polite');
  val.textContent = 'Off';
  const inc = createActionButton(doc, {
    className: 'fs-ts-reply-step-btn',
    ownTag: 'ts-reply-step',
    text: '+',
    ariaLabel: 'Increase minimum written words',
    onClick: () => opts.onStep(1),
  });
  stepper.append(dec, val, inc);
  row.append(stepper);
  return {
    row,
    setValue: (n) => {
      setTextIfChanged(val, n > 0 ? `${n}+` : 'Off');
      dec.disabled = n <= 0;
      inc.disabled = n >= opts.max;
    },
  };
}

function createStatusAnchor(
  doc: Document,
  prefix: 'bar' | 'dock',
): {
  readonly icon: SVGSVGElement;
  readonly label: HTMLSpanElement;
  readonly badge: HTMLSpanElement;
  readonly sync: (leadText: string, badgeText: string, muted: boolean) => void;
} {
  const icon = createSvgIcon(doc, 'fs-ts-reply-icon', FUNNEL_ICON_PATH);
  const label = doc.createElement('span');
  label.setAttribute(OWN_ATTR, `ts-reply-${prefix}-label`);
  label.textContent = 'Filtered';
  const badge = doc.createElement('span');
  badge.className = 'fs-ts-reply-badge';
  badge.setAttribute(OWN_ATTR, `ts-reply-${prefix}-badge`);
  badge.textContent = '0';
  return {
    icon,
    label,
    badge,
    sync: (leadText, badgeText, muted) => {
      setTextIfChanged(label, leadText);
      setTextIfChanged(badge, badgeText);
      setPresenceAttr(badge, 'data-muted', muted);
    },
  };
}

/**
 * Classifies hidden replies into explicit, plain-English buckets (zero `"other"` catch-all),
 * sorted descending by count so the largest spam drivers appear first.
 */
function summarizeHiddenReasons(
  hiddenReasons: ReadonlyMap<string | HTMLElement, ReplyBarHideReason>,
): HiddenSummary {
  if (hiddenReasons.size === 0) {
    return EMPTY_HIDDEN_SUMMARY;
  }
  const counts = new Map<string, number>();
  for (const reason of hiddenReasons.values()) {
    const label = REASON_BUCKET_LABEL[reason];
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  const buckets: ReasonBucket[] = [];
  for (const [label, count] of counts) {
    buckets.push({ label, count });
  }
  buckets.sort((a, b) => b.count - a.count);
  const breakdownText = buckets.map((b) => `${b.count} ${b.label}`).join(' · ');
  return { total: hiddenReasons.size, buckets, breakdownText };
}

/**
 * Patches reason chips in place without tearing down existing nodes, avoiding
 * unnecessary `PageWatcher` `removed` churn on `OWN_ATTR` elements during scroll.
 */
function syncReasonChips(
  doc: Document,
  container: HTMLElement,
  buckets: readonly ReasonBucket[],
  maxVisible: number,
  fullBreakdown: string,
): void {
  const visibleCount = Math.min(buckets.length, maxVisible);
  const overflowCount = buckets.length - visibleCount;
  const targetCount = visibleCount + (overflowCount > 0 ? 1 : 0);

  while (container.children.length > targetCount) {
    container.lastElementChild?.remove();
  }
  for (let i = 0; i < targetCount; i++) {
    let chip = container.children[i] as HTMLSpanElement | undefined;
    if (!chip) {
      chip = doc.createElement('span');
      chip.className = 'fs-ts-reply-chip';
      chip.setAttribute(OWN_ATTR, 'ts-reply-chip');
      container.append(chip);
    }
    if (i < visibleCount) {
      const bucket = buckets[i]!;
      setTextIfChanged(chip, `${bucket.count} ${bucket.label}`);
      if (chip.title) {
        chip.title = '';
      }
    } else {
      setTextIfChanged(chip, `+${overflowCount} more`);
      if (chip.title !== fullBreakdown) {
        chip.title = fullBreakdown;
      }
    }
  }
}

function formatModeTriggerLabel(state: ReplyFilterBarState): string {
  if (state.revealAllActive) {
    return 'Paused';
  }
  const preset = detectContentShieldPreset(state.shields);
  if (preset === 'clean') {
    return state.hasHideRule ? 'Custom' : 'Filters · Off';
  }
  if (preset !== 'custom') {
    return PRESET_BAR_LABELS[preset];
  }
  const activeCount = countActiveContentShields(state.shields);
  return activeCount > 0 ? `Custom (${activeCount})` : 'Filters';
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

const FUNNEL_ICON_PATH = 'M2 3.5h12L9.5 8.2v3.6l-3 1.4V8.2L2 3.5Z';
const CHEVRON_DOWN_PATH = 'M4.5 6.5L8 10l3.5-3.5';
const CHEVRON_UP_PATH = 'M4.5 9.5L8 6l3.5 3.5';

/**
 * Mounts the unified Truth Social reply filter instrument:
 * - Permanent inline toolbar above the post's reply list (`.fs-ts-reply-bar`)
 * - Compact floating lower-right pill on scroll (`.fs-ts-reply-dock`)
 * - One shared settings popover (`.fs-ts-reply-popover`) anchored to whichever
 *   trigger opened it (downward from the top bar, upward from the floating dock).
 */
export function mountReplyFilterBar(
  doc: Document,
  handlers: ReplyFilterBarHandlers,
): ReplyFilterBarController | null {
  const main = doc.querySelector('main');
  if (!main || !doc.body) {
    return null;
  }

  let popoverAnchor: 'bar' | 'dock' | null = null;

  const createRevealButton = (ownTag: string): HTMLButtonElement => {
    const btn = createActionButton(doc, {
      className: 'fs-ts-reply-ghost',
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
    btn.setAttribute('aria-controls', POPOVER_ID);
    btn.setAttribute('aria-expanded', 'false');
    return btn;
  };

  // 1. Expanded inline top bar (shares anchor anatomy & visual tokens with the floating dock).
  const root = doc.createElement('div');
  root.className = 'fs-ts-reply-bar';
  root.setAttribute(OWN_ATTR, 'ts-reply-bar');
  root.setAttribute('role', 'region');
  root.setAttribute('aria-label', 'Feed Sanity reply filters');

  const lead = doc.createElement('div');
  lead.className = 'fs-ts-reply-bar-lead';

  const barAnchorWrap = doc.createElement('span');
  barAnchorWrap.className = 'fs-ts-reply-anchor';
  const barStatus = createStatusAnchor(doc, 'bar');
  barAnchorWrap.append(barStatus.icon, barStatus.label, barStatus.badge);

  const barChips = doc.createElement('div');
  barChips.className = 'fs-ts-reply-chips';
  barChips.setAttribute(OWN_ATTR, 'ts-reply-bar-chips');
  barChips.hidden = true;

  lead.append(barAnchorWrap, barChips);

  const actions = doc.createElement('div');
  actions.className = 'fs-ts-reply-bar-actions';

  const barRevealBtn = createRevealButton('ts-reply-reveal');
  const barModeBtn = createPopoverTrigger('bar', {
    className: 'fs-ts-reply-mode-btn',
    ownTag: 'ts-reply-bar-trigger',
    ariaLabel: 'Reply filter settings',
  });
  const barModeText = doc.createElement('span');
  barModeText.setAttribute(OWN_ATTR, 'ts-reply-mode-label');
  barModeText.textContent = 'Filters';
  const barChevron = createSvgIcon(doc, 'fs-ts-reply-chevron', CHEVRON_DOWN_PATH);
  barModeBtn.append(barModeText, barChevron);

  actions.append(barRevealBtn, barModeBtn);
  root.append(lead, actions);

  const list = main.querySelector(TS_VIRTUOSO_LIST_SELECTOR);
  if (list?.parentElement) {
    list.before(root);
  } else {
    main.prepend(root);
  }

  // 2. Compact floating lower-right dock (same anchor anatomy as the top bar).
  const dock = doc.createElement('div');
  dock.className = 'fs-ts-reply-dock';
  dock.setAttribute(OWN_ATTR, 'ts-reply-dock');
  dock.hidden = true;

  const dockTrigger = createPopoverTrigger('dock', {
    className: 'fs-ts-reply-dock-trigger',
    ownTag: 'ts-reply-dock-trigger',
    ariaLabel: 'Reply filters',
  });
  const dockStatus = createStatusAnchor(doc, 'dock');
  const dockChevron = createSvgIcon(doc, 'fs-ts-reply-chevron', CHEVRON_UP_PATH);
  dockTrigger.append(dockStatus.icon, dockStatus.label, dockStatus.badge, dockChevron);
  dock.append(dockTrigger);
  doc.body.append(dock);

  // 3. One shared settings popover (reparented into `root` or `dock` on open).
  const popover = doc.createElement('div');
  popover.id = POPOVER_ID;
  popover.className = 'fs-ts-reply-popover';
  popover.setAttribute(OWN_ATTR, 'ts-reply-popover');
  popover.setAttribute('role', 'dialog');
  popover.setAttribute('aria-label', 'Reply filter settings');
  popover.setAttribute('data-placement', 'down');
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
  const popChips = doc.createElement('div');
  popChips.className = 'fs-ts-reply-chips fs-ts-reply-popover-chips';
  popChips.setAttribute(OWN_ATTR, 'ts-reply-pop-chips');
  popChips.hidden = true;
  popTitleWrap.append(popTitle, popSub, popChips);

  const popRevealBtn = createRevealButton('ts-reply-pop-reveal');
  popHead.append(popTitleWrap, popRevealBtn);

  const popPausedNote = doc.createElement('p');
  popPausedNote.className = 'fs-ts-reply-popover-note fs-ts-reply-popover-note--paused';
  popPausedNote.textContent =
    'Paused — showing all replies. Pick a preset or toggle any shield to resume.';
  popPausedNote.hidden = true;

  const popMatchNote = doc.createElement('p');
  popMatchNote.className = 'fs-ts-reply-popover-note';
  popMatchNote.textContent = 'Mirroring Feed Posts shields — edits apply to replies.';
  popMatchNote.hidden = true;

  // Quick Presets (`Off` | `Anti-Spam` | `Text-First`) synced 1:1 with `CONTENT_SHIELD_PRESETS`.
  const presetSection = doc.createElement('div');
  presetSection.className = 'fs-ts-reply-popover-section';
  const presetRow = createSegmentedRow<ContentShieldPresetId>(
    doc,
    'Preset',
    PRESET_CHOICES,
    (presetId) => {
      const target = PRESET_STATE_BY_ID.get(presetId);
      if (target) {
        handlers.patchShields(() => ({ ...target }));
      }
    },
    'radiogroup',
  );
  presetSection.append(presetRow.row);

  // Fine-tune controls (keep displaying saved values while paused, gently dimmed).
  const popRows = doc.createElement('div');
  popRows.className = 'fs-ts-reply-popover-rows';

  const mediaRow = createSegmentedRow<MediaFilterMode>(
    doc,
    'Photos & videos',
    POPOVER_MEDIA_CHOICES,
    (mediaMode) => {
      handlers.patchShields((cur) => ({ ...cur, mediaMode }));
    },
  );
  const linkRow = createSegmentedRow<LinkFilterMode>(
    doc,
    'Links',
    POPOVER_LINK_CHOICES,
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
    handlers.patchShields((cur) => ({ ...cur, hideTagOnly: !cur.hideTagOnly }));
  });
  const mentionSpamRow = createSwitchRow(doc, 'Limit @mention spam', () => {
    handlers.patchShields((cur) => ({ ...cur, limitMentions: !cur.limitMentions }));
  });
  const minWordsRow = createStepperRow(doc, 'Min written words', {
    max: MAX_MIN_WORDS_CAP,
    onStep: (delta) => {
      handlers.patchShields((cur) => ({
        ...cur,
        minWords: clampNumber(cur.minWords + delta, 0, MAX_MIN_WORDS_CAP),
      }));
    },
  });

  popRows.append(
    mediaRow.row,
    linkRow.row,
    emojiRow.row,
    tagOnlyRow.row,
    mentionSpamRow.row,
    minWordsRow.row,
  );
  popover.append(popHead, popPausedNote, popMatchNote, presetSection, popRows);
  doc.body.append(popover);

  // 4. Shared popover open/close, reparenting, lazy rendering & dismissal handling.
  let latestState: ReplyFilterBarState | null = null;
  let latestSummary: HiddenSummary = EMPTY_HIDDEN_SUMMARY;
  let latestPopTitle = 'Reply filters';
  let latestPopSub = '';
  let popoverDirty = false;
  let lastBarChipsKey = '';
  let lastPopChipsKey = '';

  const syncRevealButton = (btn: HTMLButtonElement, hidden: boolean, paused: boolean): void => {
    btn.hidden = hidden;
    setPresenceAttr(btn, 'data-active', paused);
    setTextIfChanged(btn, paused ? 'Resume' : 'Show all');
  };

  const syncPopover = (): void => {
    if (!latestState) {
      return;
    }
    const state = latestState;
    const { total, buckets, breakdownText } = latestSummary;
    const showChips = !state.revealAllActive && buckets.length > 0;

    setTextIfChanged(popTitle, latestPopTitle);
    popSub.hidden = latestPopSub.length === 0;
    if (latestPopSub) {
      setTextIfChanged(popSub, latestPopSub);
    }
    popChips.hidden = !showChips;
    if (showChips && breakdownText !== lastPopChipsKey) {
      lastPopChipsKey = breakdownText;
      syncReasonChips(doc, popChips, buckets, buckets.length, breakdownText);
    }
    syncRevealButton(popRevealBtn, !state.revealAllActive && total === 0, state.revealAllActive);

    popPausedNote.hidden = !state.revealAllActive;
    popMatchNote.hidden = !state.matchPosts;
    const matchedPreset = detectContentShieldPreset(state.shields);
    presetRow.setValue(!state.revealAllActive && matchedPreset !== 'custom' ? matchedPreset : null);
    // Keep fine-tune controls showing saved values (softly dimmed when paused) so users
    // never think their rules were erased by clicking "Show all".
    setPresenceAttr(popRows, 'data-paused', state.revealAllActive);
    mediaRow.setValue(state.shields.mediaMode);
    linkRow.setValue(state.shields.linkMode);
    emojiRow.setValue(state.shields.emojiMode);
    tagOnlyRow.setChecked(state.shields.hideTagOnly);
    mentionSpamRow.setChecked(state.shields.limitMentions);
    minWordsRow.setValue(state.shields.minWords);
    popoverDirty = false;
  };

  const activeTriggerEl = (): HTMLButtonElement | null => {
    if (popoverAnchor === 'bar') {
      return barModeBtn;
    }
    if (popoverAnchor === 'dock') {
      return dockTrigger;
    }
    return null;
  };

  const positionPopover = (anchor: 'bar' | 'dock'): void => {
    const vw = globalThis.innerWidth || 1280;
    const vh = globalThis.innerHeight || 720;
    const trigger = anchor === 'bar' ? barModeBtn : dockTrigger;
    const rect = trigger.getBoundingClientRect();
    const hasRect = rect.width > 0 && rect.height > 0;

    if (anchor === 'dock') {
      const rightPx = hasRect ? clampNumber(Math.round(vw - rect.right), 16, vw - 16) : 20;
      const bottomPx = hasRect
        ? clampNumber(Math.round(vh - rect.top + 10), 16, vh - 16)
        : computeDockBottomPx(doc) + 46;
      setAttrIfChanged(popover, 'data-placement', 'up');
      popover.style.top = 'auto';
      popover.style.bottom = `${bottomPx}px`;
      popover.style.right = `${rightPx}px`;
      return;
    }

    const rightPx = hasRect ? clampNumber(Math.round(vw - rect.right), 16, vw - 16) : 20;
    const spaceBelow = hasRect ? vh - rect.bottom : vh;
    const flipUp = hasRect && spaceBelow < 360 && rect.top > spaceBelow;
    popover.style.right = `${rightPx}px`;
    if (flipUp) {
      setAttrIfChanged(popover, 'data-placement', 'up');
      popover.style.top = 'auto';
      popover.style.bottom = `${clampNumber(Math.round(vh - rect.top + 8), 16, vh - 16)}px`;
    } else {
      setAttrIfChanged(popover, 'data-placement', 'down');
      popover.style.bottom = 'auto';
      popover.style.top = `${hasRect ? clampNumber(Math.round(rect.bottom + 8), 16, vh - 16) : 64}px`;
    }
  };

  const onOutsidePointerDown = (event: PointerEvent): void => {
    const target = event.target;
    const trigger = activeTriggerEl();
    if (
      trigger &&
      target instanceof Node &&
      !popover.contains(target) &&
      !trigger.contains(target)
    ) {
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
      positionPopover(nextAnchor);
      if (popoverDirty) {
        syncPopover();
      }
    }
    popover.hidden = !isOpen;
    setBoolAttr(barModeBtn, 'aria-expanded', nextAnchor === 'bar');
    setBoolAttr(dockTrigger, 'aria-expanded', nextAnchor === 'dock');

    if (isOpen && !wasOpen) {
      doc.addEventListener('pointerdown', onOutsidePointerDown, true);
      doc.addEventListener('keydown', onEscapeKey, true);
    } else if (!isOpen && wasOpen) {
      doc.removeEventListener('pointerdown', onOutsidePointerDown, true);
      doc.removeEventListener('keydown', onEscapeKey, true);
    }
    if (nextAnchor === 'bar' && prevAnchor !== 'bar') {
      globalThis.addEventListener('scroll', onBarScrollOrResize, { passive: true });
      globalThis.addEventListener('resize', onBarScrollOrResize, { passive: true });
    } else if (nextAnchor !== 'bar' && prevAnchor === 'bar') {
      globalThis.removeEventListener('scroll', onBarScrollOrResize);
      globalThis.removeEventListener('resize', onBarScrollOrResize);
    }
  };

  // 5. Whimsical FLIP morph animation between top bar <-> lower-right dock.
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
      // Read geometry BEFORE hiding popover / revealing dock to avoid read-after-write layout thrash.
      const fromRect = shouldAnimate ? (knownBarRect ?? root.getBoundingClientRect()) : null;
      const dockBottomPx = computeDockBottomPx(doc);
      setPopoverAnchor(null);
      dock.style.bottom = `${dockBottomPx}px`;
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
    setPopoverAnchor(null);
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
    observer.observe(root);
  }

  // 6. Reactive state sync for expanded top bar, floating dock, and shared popover.
  const update = (state: ReplyFilterBarState): void => {
    const summary = summarizeHiddenReasons(state.hiddenReasons);
    latestState = state;
    latestSummary = summary;
    const { total, buckets, breakdownText } = summary;
    const noun = total === 1 ? 'reply' : 'replies';

    let leadText: string;
    let badgeText: string;
    let badgeMuted: boolean;
    let tooltipText: string;

    if (state.revealAllActive) {
      leadText = 'Paused';
      badgeText = 'All';
      badgeMuted = true;
      latestPopTitle = 'Reply shields paused';
      latestPopSub = 'Showing all replies on this post';
      tooltipText = 'Reply shields paused — click to adjust reply filters';
    } else if (total > 0) {
      leadText = 'Filtered';
      badgeText = String(total);
      badgeMuted = false;
      latestPopTitle = `Filtered ${total} ${noun}`;
      latestPopSub = '';
      tooltipText = `Filtered ${total} ${noun} (${breakdownText}) — click to adjust reply filters`;
    } else if (state.hasHideRule) {
      leadText = 'Filtered';
      badgeText = '0';
      badgeMuted = true;
      latestPopTitle = 'Reply shields active';
      latestPopSub = '0 replies hidden so far';
      tooltipText = 'Reply shields active (0 hidden) — click to adjust reply filters';
    } else {
      leadText = 'Filters';
      badgeText = 'Off';
      badgeMuted = true;
      latestPopTitle = 'Reply filters';
      latestPopSub = 'Pick a preset or toggle shields below';
      tooltipText = 'Click to configure reply filters';
    }

    barStatus.sync(leadText, badgeText, badgeMuted);
    dockStatus.sync(leadText, badgeText, badgeMuted);
    if (dockTrigger.title !== tooltipText) {
      dockTrigger.title = tooltipText;
    }
    setAttrIfChanged(dockTrigger, 'aria-label', tooltipText);

    const showChips = !state.revealAllActive && buckets.length > 0;
    barChips.hidden = !showChips;
    if (showChips && breakdownText !== lastBarChipsKey) {
      lastBarChipsKey = breakdownText;
      syncReasonChips(doc, barChips, buckets, MAX_INLINE_CHIPS, breakdownText);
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

    syncRevealButton(barRevealBtn, !state.revealAllActive && total === 0, state.revealAllActive);

    const modeLabel = formatModeTriggerLabel(state);
    setTextIfChanged(barModeText, modeLabel);
    setAttrIfChanged(barModeBtn, 'aria-label', `Reply filter settings: ${modeLabel}`);

    if (popoverAnchor === null) {
      popoverDirty = true;
    } else {
      syncPopover();
    }
  };

  const dispose = (): void => {
    observer?.disconnect();
    observer = undefined;
    setPopoverAnchor(null);
    cancelFlightAnimations();
    badgeAnim?.cancel();
    badgeAnim = undefined;
    popover.remove();
    root.remove();
    dock.remove();
  };

  return {
    root,
    update,
    dispose,
  };
}
