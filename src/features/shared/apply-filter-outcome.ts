// Reversible, strictly Trusted-Types-safe DOM applicator for cross-site
// `FilterOutcome`s (hiding with an optional revealable note, classes, inline
// styles and text replacements), plus shared keyword parsing for
// `feed-filters` and `thread-filters`.

import type { FilterHiding, FilterOutcome } from '../../core/filter-engine';
import type { Scope } from '../../core/scope';
import type { HideMode } from '../../core/surface';
import { queryDeepAll, walkDeepTextNodes } from '../../core/dom';
import { hideElement, OWN_ATTR } from '../../core/surface';

/** Pauses any playing `<video>` or `<audio>` descendants (skipping own UI). */
export function pauseMediaIn(root: ParentNode, pierceShadow = true): void {
  for (const media of queryDeepAll(root, 'video, audio', OWN_ATTR, pierceShadow)) {
    if (media instanceof HTMLMediaElement && !media.paused) {
      media.pause();
    }
  }
}

/** Splits a newline-separated keyword option into normalized lowercase phrases. */
export function parseKeywords(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim().toLowerCase())
    .filter((line) => line.length > 0);
}

/** The matches of `selector` inside `root` (optionally through open shadow roots). A bad selector finds nothing. */
function queryTargets(root: HTMLElement, selector: string, pierceShadow: boolean): Element[] {
  try {
    return queryDeepAll(root, selector, OWN_ATTR, pierceShadow);
  } catch {
    return [];
  }
}

/**
 * Adds `outcome`'s classes and inline styles until `scope` is disposed.
 * `targetsOf` gives the elements a selector picks, or the item itself when
 * there is none. A class already there is left alone and not removed later.
 * A style is put back exactly as it was, value and priority.
 */
export function applyClassesAndStyles(
  scope: Scope,
  outcome: Pick<FilterOutcome, 'classes' | 'styles'>,
  targetsOf: (selector: string | undefined) => readonly Element[],
): void {
  if (outcome.classes.length === 0 && outcome.styles.length === 0) {
    return;
  }
  const cache = new Map<string | undefined, readonly Element[]>();
  const targets = (selector: string | undefined): readonly Element[] => {
    let found = cache.get(selector);
    if (!found) {
      found = targetsOf(selector);
      cache.set(selector, found);
    }
    return found;
  };
  for (const { name, selector } of outcome.classes) {
    const tokens = name.split(/\s+/).filter((token) => token.length > 0);
    if (tokens.length === 0) {
      continue;
    }
    for (const target of targets(selector)) {
      const added = tokens.filter((token) => !target.classList.contains(token));
      if (added.length > 0) {
        target.classList.add(...added);
        scope.add(() => target.classList.remove(...added));
      }
    }
  }
  for (const { property, value, important, selector } of outcome.styles) {
    for (const target of targets(selector)) {
      if (!(target instanceof HTMLElement || target instanceof SVGElement)) {
        continue;
      }
      const { style } = target;
      const before = style.getPropertyValue(property);
      const beforePriority = style.getPropertyPriority(property);
      style.setProperty(property, value, important ? 'important' : '');
      scope.add(() => {
        if (before) {
          style.setProperty(property, before, beforePriority);
        } else {
          style.removeProperty(property);
        }
      });
    }
  }
}

const NOTE_LABEL_CSS = 'min-width: 0; overflow: hidden; text-overflow: ellipsis;';
const NOTE_PILL_CSS =
  'flex-shrink: 0; padding: 2px 8px; border-radius: 999px; border: 1px solid color-mix(in srgb, currentColor 24%, transparent); font-size: 11.5px; font-weight: 600;';
const NOTE_BUTTON_CSS = [
  'display: flex',
  'align-items: center',
  'justify-content: space-between',
  'gap: 10px',
  'width: 100%',
  'box-sizing: border-box',
  'padding: 8px 12px',
  'margin: 4px 0',
  'border: 1px solid color-mix(in srgb, currentColor 22%, transparent)',
  'border-radius: 10px',
  'background: color-mix(in srgb, currentColor 5%, transparent)',
  'color: inherit',
  'opacity: 0.84',
  'font: inherit',
  'font-size: 13px',
  'text-align: left',
  'cursor: pointer',
  'transition: opacity 120ms ease, background 120ms ease',
].join('; ');

function createHideNote(
  element: HTMLElement,
  hiding: FilterHiding,
  initialRevealed: boolean,
  onToggleReveal: (revealed: boolean) => void,
): HTMLButtonElement {
  const doc = element.ownerDocument ?? document;
  const note = doc.createElement('button');
  note.type = 'button';
  note.setAttribute(OWN_ATTR, 'filter-note');
  note.setAttribute('aria-expanded', String(initialRevealed));
  const label = doc.createElement('span');
  label.textContent = hiding.label;
  label.style.cssText = NOTE_LABEL_CSS;
  const pill = doc.createElement('span');
  pill.textContent = initialRevealed ? 'Hide' : 'Show';
  pill.style.cssText = NOTE_PILL_CSS;
  note.append(label, pill);
  note.style.cssText = NOTE_BUTTON_CSS;

  let revealed = initialRevealed;
  note.addEventListener('click', () => {
    revealed = !revealed;
    note.setAttribute('aria-expanded', String(revealed));
    pill.textContent = revealed ? 'Hide' : 'Show';
    onToggleReveal(revealed);
  });
  return note;
}

export interface AppliedFilterState {
  readonly hidden: boolean;
  readonly dispose: () => void;
}

const SKIP_REPLACE_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA', 'INPUT']);

function applyTextReplacements(
  root: HTMLElement,
  replacements: FilterOutcome['replacements'],
  itemScope: Scope,
  pierceShadow: boolean,
): void {
  const originals: [node: Text, before: string, after: string][] = [];
  walkDeepTextNodes(
    root,
    (textNode) => {
      const before = textNode.nodeValue ?? '';
      if (!before) {
        return;
      }
      let after = before;
      for (const { find, replaceWith } of replacements) {
        after = after.replace(find, replaceWith);
      }
      if (after !== before) {
        originals.push([textNode, before, after]);
        textNode.nodeValue = after;
      }
    },
    { skipTags: SKIP_REPLACE_TAGS, skipAttr: OWN_ATTR, pierceShadow },
  );
  if (originals.length > 0) {
    itemScope.add(() => {
      for (let i = originals.length - 1; i >= 0; i--) {
        const [textNode, before, after] = originals[i]!;
        // Only restore if the host SPA did not overwrite the text node in place.
        if (textNode.nodeValue === after) {
          textNode.nodeValue = before;
        }
      }
    });
  }
}

/** A quick-switch hide (ads, suggested, keywords): no note. */
const BUILT_IN_HIDING: FilterHiding = Object.freeze({
  label: '',
  showNote: false,
  forceNote: false,
});

export interface ApplyFilterOutcomeOptions {
  readonly onHide?: (element: HTMLElement) => void;
  readonly hideMode?: Extract<HideMode, 'none' | 'collapse'>;
  /** Whether selector/media/text queries pierce open `ShadowRoot`s (default `true`). */
  readonly pierceShadow?: boolean;
  /** Site-level default for showing hide notes when `hiding.forceNote` is false (default `true`). */
  readonly showNotes?: boolean;
  /** Starts the item in its revealed state while keeping the hide note mounted. */
  readonly initialRevealed?: boolean;
  /** Notified whenever the user clicks a hide note's Show/Hide toggle. */
  readonly onToggleReveal?: (revealed: boolean) => void;
  /** Optional sibling/descendant elements hidden and revealed alongside `element` (e.g. comment subtrees). */
  readonly extraElements?: readonly HTMLElement[];
}

/**
 * Applies `outcome` (plus optional `builtInHide` fallback) onto `element`
 * inside `parentScope`. Returns `{ hidden, dispose }` when any effect was
 * applied, or `null` when the item stays untouched.
 */
export function applyFilterOutcome(
  parentScope: Scope,
  element: HTMLElement,
  outcome: FilterOutcome,
  builtInHide: boolean | FilterHiding,
  options: ApplyFilterOutcomeOptions = {},
): AppliedFilterState | null {
  const {
    onHide,
    hideMode = 'none',
    pierceShadow = true,
    showNotes = true,
    initialRevealed = false,
    onToggleReveal,
    extraElements,
  } = options;
  let hiding: FilterHiding | null = outcome.hiding;
  if (!hiding && !outcome.kept && builtInHide) {
    hiding = builtInHide === true ? BUILT_IN_HIDING : builtInHide;
  }
  const hasEffects =
    hiding !== null ||
    outcome.classes.length > 0 ||
    outcome.styles.length > 0 ||
    outcome.replacements.length > 0;
  if (!hasEffects || parentScope.disposed) {
    return null;
  }

  const itemScope = parentScope.child();

  if (hiding) {
    const renderNote = hiding.forceNote || (showNotes && hiding.showNote);
    const inItemNote = hideMode === 'collapse' && renderNote;
    const effectiveMode: HideMode = inItemNote ? 'children' : hideMode;
    const canRenderNote = renderNote && (inItemNote || element.parentNode !== null);
    const startRevealed = initialRevealed && canRenderNote;
    const hideTargets = (): (() => void) => {
      onHide?.(element);
      const releases = [hideElement(itemScope, element, effectiveMode)];
      if (extraElements) {
        for (const extra of extraElements) {
          if (extra !== element) {
            onHide?.(extra);
            releases.push(hideElement(itemScope, extra, hideMode));
          }
        }
      }
      return () => {
        for (const release of releases) {
          release();
        }
      };
    };
    let releaseHide: (() => void) | undefined;
    if (!startRevealed) {
      releaseHide = hideTargets();
    }
    if (canRenderNote) {
      const note = createHideNote(element, hiding, startRevealed, (revealed) => {
        if (revealed) {
          releaseHide?.();
          releaseHide = undefined;
        } else if (!releaseHide && !itemScope.disposed) {
          releaseHide = hideTargets();
        }
        onToggleReveal?.(revealed);
      });
      if (inItemNote) {
        element.prepend(note);
        itemScope.add(() => note.remove());
      } else {
        // When hiding a table row (e.g. Gmail `<tr>`), wrap the note inside a
        // full-width `<tr><td colspan="100">` so it spans the entire table.
        let inserted: HTMLElement = note;
        if (element.localName === 'tr') {
          const doc = element.ownerDocument ?? document;
          const tr = doc.createElement('tr');
          tr.setAttribute(OWN_ATTR, 'filter-note-row');
          const td = doc.createElement('td');
          td.colSpan = 100;
          td.append(note);
          tr.append(td);
          inserted = tr;
        }
        element.before(inserted);
        itemScope.add(() => inserted.remove());
      }
    }
  }

  if (outcome.classes.length > 0 || outcome.styles.length > 0) {
    applyClassesAndStyles(itemScope, outcome, (selector) =>
      selector ? queryTargets(element, selector, pierceShadow) : [element],
    );
  }

  if (outcome.replacements.length > 0) {
    applyTextReplacements(element, outcome.replacements, itemScope, pierceShadow);
  }

  return {
    hidden: hiding !== null,
    dispose: () => itemScope.dispose(),
  };
}
