import type {
  ContentShieldCapability,
  ContentShieldPresetId,
  ContentShieldState,
  LinkFilterMode,
  MediaFilterMode,
} from '../../../core/content-signals';
import type { ModeChoice } from '../content-shields';
import type { ScopeFilterInstrumentState } from './types';
import {
  countActiveContentShields,
  detectContentShieldPreset,
  getContentShieldPresets,
} from '../../../core/content-signals';
import { OWN_ATTR } from '../../../core/surface';
import { SCOPE_REASON_BUCKET_LABEL } from '../page-tally';

const SVG_NS = 'http://www.w3.org/2000/svg';
export const MAX_INLINE_CHIPS = 3;

const FUNNEL_ICON_PATH = 'M2 3.5h12L9.5 8.2v3.6l-3 1.4V8.2L2 3.5Z';
export const CHEVRON_DOWN_PATH = 'M4.5 6.5L8 10l3.5-3.5';
export const CHEVRON_UP_PATH = 'M4.5 9.5L8 6l3.5 3.5';

export const POPOVER_MEDIA_CHOICES: readonly ModeChoice<MediaFilterMode>[] = [
  { value: 'allow', label: 'Allow' },
  { value: 'media-only', label: 'Media-only' },
  { value: 'all', label: 'Hide all' },
];

export const POPOVER_LINK_CHOICES: readonly ModeChoice<LinkFilterMode>[] = [
  { value: 'allow', label: 'Allow' },
  { value: 'external', label: 'External' },
  { value: 'all', label: 'Hide all' },
];

const PRESET_BAR_LABELS: Readonly<Record<ContentShieldPresetId, string>> = {
  clean: 'Off',
  'anti-spam': 'Anti-Spam',
  'text-first': 'Text-First',
};

export function buildPopoverPresets(
  capabilities?: readonly ContentShieldCapability[],
  nounPlural?: string,
): {
  readonly choices: readonly (ModeChoice<ContentShieldPresetId> & { readonly title: string })[];
  readonly stateById: ReadonlyMap<ContentShieldPresetId, ContentShieldState>;
} {
  const presets = getContentShieldPresets(capabilities, nounPlural);
  return {
    choices: presets.map((p) => ({
      value: p.id,
      label: PRESET_BAR_LABELS[p.id],
      title: p.description,
    })),
    stateById: new Map(presets.map((p) => [p.id, p.state])),
  };
}

export interface ReasonBucket {
  readonly label: string;
  readonly count: number;
}

export interface HiddenSummary {
  readonly total: number;
  readonly buckets: readonly ReasonBucket[];
  readonly breakdownText: string;
}

export const EMPTY_HIDDEN_SUMMARY: HiddenSummary = {
  total: 0,
  buckets: [],
  breakdownText: '',
};

export function clampNumber(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function setTextIfChanged(el: HTMLElement, next: string): void {
  if (el.textContent !== next) {
    el.textContent = next;
  }
}

export function setAttrIfChanged(el: HTMLElement, attr: string, next: string): void {
  if (el.getAttribute(attr) !== next) {
    el.setAttribute(attr, next);
  }
}

export function setBoolAttr(el: HTMLElement, attr: string, value: boolean): void {
  setAttrIfChanged(el, attr, value ? 'true' : 'false');
}

export function setPresenceAttr(el: HTMLElement, attr: string, present: boolean): void {
  if (present) {
    setAttrIfChanged(el, attr, 'true');
  } else if (el.hasAttribute(attr)) {
    el.removeAttribute(attr);
  }
}

export function startAnimation(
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
    anim.oncancel = () => onDone(anim);
  }
  return anim;
}

let cachedMatchMedia: typeof globalThis.matchMedia | undefined;
let reducedMotionMql: MediaQueryList | null = null;

export function prefersReducedMotion(): boolean {
  try {
    const mm = globalThis.matchMedia;
    if (typeof mm !== 'function') {
      return false;
    }
    if (mm !== cachedMatchMedia) {
      const mql = mm('(prefers-reduced-motion: reduce)');
      cachedMatchMedia = mm;
      reducedMotionMql = mql;
    }
    return reducedMotionMql?.matches === true;
  } catch {
    return false;
  }
}

export function createActionButton(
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

export function createSvgIcon(doc: Document, className: string, pathData: string): SVGSVGElement {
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
  row.className = stacked ? 'fs-rf-row fs-rf-row--stacked' : 'fs-rf-row';
  const label = doc.createElement('span');
  label.className = 'fs-rf-row-label';
  label.textContent = labelText;
  row.append(label);
  return row;
}

export function createSegmentedRow<T extends string>(
  doc: Document,
  tagPrefix: string,
  labelText: string,
  choices: readonly (ModeChoice<T> & { readonly title?: string })[],
  onSelect: (value: T) => void,
  mode: 'group' | 'radiogroup' = 'group',
): { readonly row: HTMLDivElement; readonly setValue: (value: T | null) => void } {
  const row = createLabeledRow(doc, labelText, true);
  const group = doc.createElement('div');
  group.className = 'fs-rf-segmented';
  group.setAttribute('role', mode);
  group.setAttribute('aria-label', labelText);

  const isRadio = mode === 'radiogroup';
  const stateAttr = isRadio ? 'aria-checked' : 'aria-pressed';
  const buttons: Array<{ readonly value: T; readonly btn: HTMLButtonElement }> = [];
  for (let i = 0; i < choices.length; i++) {
    const choice = choices[i]!;
    const btn = createActionButton(doc, {
      className: 'fs-rf-seg-btn',
      ownTag: `${tagPrefix}-${isRadio ? 'preset' : 'seg'}`,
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

export function createSwitchRow(
  doc: Document,
  ownTag: string,
  labelText: string,
  onToggle: () => void,
): { readonly row: HTMLDivElement; readonly setChecked: (checked: boolean) => void } {
  const row = createLabeledRow(doc, labelText);
  const sw = createActionButton(doc, {
    className: 'fs-rf-switch',
    ownTag,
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

export function createStepperRow(
  doc: Document,
  tagPrefix: string,
  labelText: string,
  opts: {
    readonly min?: number;
    readonly max: number;
    readonly ariaName?: string;
    readonly ownSuffix?: string;
    readonly formatValue?: (value: number) => string;
    readonly onStep: (delta: -1 | 1) => void;
  },
): { readonly row: HTMLDivElement; readonly setValue: (value: number) => void } {
  const min = opts.min ?? 0;
  const ariaName = opts.ariaName ?? labelText.toLowerCase();
  const ownSuffix = opts.ownSuffix ?? 'step';
  const formatValue = opts.formatValue ?? ((n: number) => (n > 0 ? `${n}+` : 'Off'));
  const row = createLabeledRow(doc, labelText);
  const stepper = doc.createElement('div');
  stepper.className = 'fs-rf-stepper';
  stepper.setAttribute('role', 'group');
  stepper.setAttribute('aria-label', labelText);

  const dec = createActionButton(doc, {
    className: 'fs-rf-step-btn',
    ownTag: `${tagPrefix}-${ownSuffix}`,
    text: '−',
    ariaLabel: `Decrease ${ariaName}`,
    onClick: () => opts.onStep(-1),
  });
  const val = doc.createElement('span');
  val.className = 'fs-rf-step-val';
  val.setAttribute(OWN_ATTR, `${tagPrefix}-${ownSuffix}-val`);
  val.setAttribute('aria-live', 'polite');
  val.textContent = formatValue(min);
  const inc = createActionButton(doc, {
    className: 'fs-rf-step-btn',
    ownTag: `${tagPrefix}-${ownSuffix}`,
    text: '+',
    ariaLabel: `Increase ${ariaName}`,
    onClick: () => opts.onStep(1),
  });
  stepper.append(dec, val, inc);
  row.append(stepper);
  return {
    row,
    setValue: (n) => {
      setTextIfChanged(val, formatValue(n));
      dec.disabled = n <= min;
      inc.disabled = n >= opts.max;
    },
  };
}

export function createStatusAnchor(
  doc: Document,
  tagPrefix: string,
  surface: 'bar' | 'dock',
): {
  readonly icon: SVGSVGElement;
  readonly label: HTMLSpanElement;
  readonly badge: HTMLSpanElement;
  readonly sync: (leadText: string, badgeText: string, muted: boolean) => void;
} {
  const icon = createSvgIcon(doc, 'fs-rf-icon', FUNNEL_ICON_PATH);
  const label = doc.createElement('span');
  label.setAttribute(OWN_ATTR, `${tagPrefix}-${surface}-label`);
  label.textContent = 'Filtered';
  const badge = doc.createElement('span');
  badge.className = 'fs-rf-badge';
  badge.setAttribute(OWN_ATTR, `${tagPrefix}-${surface}-badge`);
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

export function createChipGroup(
  doc: Document,
  tagPrefix: string,
  ownTag: string,
  extraClass: string | undefined,
  maxVisible: number | null,
): {
  readonly container: HTMLDivElement;
  readonly sync: (
    visible: boolean,
    buckets: readonly ReasonBucket[],
    breakdownText: string,
  ) => void;
} {
  const container = doc.createElement('div');
  container.className = extraClass ? `fs-rf-chips ${extraClass}` : 'fs-rf-chips';
  container.setAttribute(OWN_ATTR, ownTag);
  container.hidden = true;
  let lastKey = '';

  return {
    container,
    sync: (visible, buckets, breakdownText) => {
      container.hidden = !visible;
      if (!visible || breakdownText === lastKey) {
        return;
      }
      lastKey = breakdownText;
      const limit = maxVisible === null ? buckets.length : maxVisible;
      const visibleCount = Math.min(buckets.length, limit);
      const overflowCount = buckets.length - visibleCount;
      const targetCount = visibleCount + (overflowCount > 0 ? 1 : 0);

      while (container.children.length > targetCount) {
        container.lastElementChild?.remove();
      }
      for (let i = 0; i < targetCount; i++) {
        let chip = container.children[i] as HTMLSpanElement | undefined;
        if (!chip) {
          chip = doc.createElement('span');
          chip.className = 'fs-rf-chip';
          chip.setAttribute(OWN_ATTR, `${tagPrefix}-chip`);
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
          if (chip.title !== breakdownText) {
            chip.title = breakdownText;
          }
        }
      }
    },
  };
}

/**
 * Classifies hidden items into explicit, plain-English buckets (zero `"other"` catch-all),
 * sorted descending by count so the largest noise drivers appear first. Uses pre-aggregated
 * O(1) `ledger.bucketCounts` when supplied by `ItemFilterController.ledger`.
 */
export function summarizeHiddenReasons(state: ScopeFilterInstrumentState): HiddenSummary {
  const extraAds = Math.max(0, state.extraAdCount ?? 0);
  const bucketCounts = state.ledger?.bucketCounts;
  const total =
    (state.ledger ? state.ledger.totalCount : (state.hiddenReasons?.size ?? 0)) + extraAds;
  if (total === 0) {
    return EMPTY_HIDDEN_SUMMARY;
  }
  const buckets: ReasonBucket[] = [];
  if (bucketCounts) {
    let addedExtraAds = false;
    for (const [label, rawCount] of bucketCounts) {
      const count = label === 'ads' ? rawCount + extraAds : rawCount;
      if (label === 'ads') {
        addedExtraAds = true;
      }
      if (count > 0) {
        buckets.push({ label, count });
      }
    }
    if (extraAds > 0 && !addedExtraAds) {
      buckets.push({ label: 'ads', count: extraAds });
    }
  } else if (state.hiddenReasons) {
    const counts = new Map<string, number>();
    for (const reason of state.hiddenReasons.values()) {
      const label = SCOPE_REASON_BUCKET_LABEL[reason];
      counts.set(label, (counts.get(label) ?? 0) + 1);
    }
    if (extraAds > 0) {
      counts.set('ads', (counts.get('ads') ?? 0) + extraAds);
    }
    for (const [label, count] of counts) {
      buckets.push({ label, count });
    }
  } else if (extraAds > 0) {
    buckets.push({ label: 'ads', count: extraAds });
  }
  if (buckets.length === 1) {
    const only = buckets[0]!;
    return { total, buckets, breakdownText: `${only.count} ${only.label}` };
  }
  buckets.sort((a, b) => b.count - a.count);
  const breakdownText = buckets.map((b) => `${b.count} ${b.label}`).join(' · ');
  return { total, buckets, breakdownText };
}

export function formatModeTriggerLabel(
  state: ScopeFilterInstrumentState,
  capabilities?: readonly ContentShieldCapability[],
): string {
  if (state.revealAllActive) {
    return 'Paused';
  }
  if (state.shields) {
    const preset = detectContentShieldPreset(state.shields, capabilities);
    if (preset === 'clean') {
      return state.hasHideRule ? 'Custom' : 'Filters · Off';
    }
    if (preset !== 'custom') {
      return PRESET_BAR_LABELS[preset];
    }
    const activeCount = countActiveContentShields(state.shields, capabilities);
    return activeCount > 0 ? `Custom (${activeCount})` : 'Filters';
  }
  return state.hasHideRule ? 'Filters' : 'Filters · Off';
}

export function isDomNode(value: unknown): value is Node {
  return (
    value !== null && typeof value === 'object' && typeof (value as Node).nodeType === 'number'
  );
}
