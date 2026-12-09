import { afterEach, describe, expect, it } from 'vitest';
import type { Filter } from '../../core/filter-types';
import { runFilters } from '../../core/filter-engine';
import { newAction, newCondition, newFilter } from '../../core/filter-types';
import { Scope } from '../../core/scope';
import { HIDDEN_ATTR, OWN_ATTR } from '../../core/surface';
import { applyFilterOutcome } from './apply-filter-outcome';

describe('cross-site filter-engine & applyFilterOutcome', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('lets a keep filter beat the built-in hide and evaluates element conditions', () => {
    const post = document.createElement('article');
    const badge = document.createElement('span');
    badge.className = 'vip-badge';
    post.append(badge);
    document.body.append(post);

    const map: Record<string, string> = { author: 'Alice', text: 'Promo' };
    const fields = { get: (name: string) => map[name] ?? null };

    const allowlistFilters: Filter[] = [
      newFilter({
        join: 'all',
        stopAfter: true,
        conditions: [{ kind: 'element', selector: '.vip-badge' }],
        actions: [{ kind: 'keep' }],
      }),
      newFilter({
        join: 'all',
        conditions: [{ ...newCondition(), values: ['Promo'] }],
        actions: [{ kind: 'hide' }],
      }),
    ];

    const outcome = runFilters(allowlistFilters, { fields, element: post });
    expect(outcome.hiding).toBeNull();
    expect(outcome.kept).toBe(true);

    // Allowlist suppresses a built-in hide fallback.
    const scope = new Scope();
    expect(applyFilterOutcome(scope, post, outcome, true)).toBeNull();
    expect(post.hasAttribute(HIDDEN_ATTR)).toBe(false);
    scope.dispose();
  });

  it('applies !important inline styles and classes reversibly, and wraps table-row hide notes in <tr><td colspan>', () => {
    const table = document.createElement('table');
    const tbody = document.createElement('tbody');
    const row = document.createElement('tr');
    row.className = 'existing-cls';
    row.style.setProperty('color', 'red', 'important');
    tbody.append(row);
    table.append(tbody);
    document.body.append(table);

    const scope = new Scope();
    const outcome = runFilters(
      [
        newFilter({
          name: 'Mute row',
          join: 'all',
          conditions: [{ ...newCondition(), values: ['x'] }],
          actions: [
            { kind: 'hide', note: true, noteText: 'Hidden thread' },
            { kind: 'add_class', className: 'existing-cls fs-muted' },
            { kind: 'style', css: 'color: blue !important; opacity: 0.5' },
          ],
        }),
      ],
      {
        fields: { get: () => 'x' },
        element: row,
        itemNoun: 'thread',
      },
    );

    const state = applyFilterOutcome(scope, row, outcome, false);
    expect(state?.hidden).toBe(true);
    expect(row.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(row.classList.contains('fs-muted')).toBe(true);
    expect(row.style.getPropertyValue('color')).toBe('blue');
    expect(row.style.getPropertyPriority('color')).toBe('important');
    expect(row.style.getPropertyValue('opacity')).toBe('0.5');

    // Note is wrapped in a full-width `<tr data-feed-sanity="filter-note-row"><td colspan="100">`.
    const noteRow = row.previousElementSibling as HTMLTableRowElement | null;
    expect(noteRow?.localName).toBe('tr');
    expect(noteRow?.getAttribute(OWN_ATTR)).toBe('filter-note-row');
    const noteButton = noteRow?.querySelector('button') as HTMLButtonElement | null;
    expect(noteButton?.textContent).toContain('Hidden thread');
    expect(noteButton?.textContent).toContain('Show');
    expect(noteButton?.getAttribute('aria-expanded')).toBe('false');

    // Clicking the note toggles reveal/rehide cleanly.
    noteButton?.click();
    expect(row.hasAttribute(HIDDEN_ATTR)).toBe(false);
    expect(noteButton?.getAttribute('aria-expanded')).toBe('true');
    expect(noteButton?.textContent).toContain('Hide');
    noteButton?.click();
    expect(row.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(noteButton?.getAttribute('aria-expanded')).toBe('false');

    // Disposing restores original classes, !important inline style, visibility, and removes the note row.
    state?.dispose();
    expect(row.hasAttribute(HIDDEN_ATTR)).toBe(false);
    expect(row.classList.contains('existing-cls')).toBe(true);
    expect(row.classList.contains('fs-muted')).toBe(false);
    expect(row.style.getPropertyValue('color')).toBe('red');
    expect(row.style.getPropertyPriority('color')).toBe('important');
    expect(row.style.getPropertyValue('opacity')).toBe('');
    expect(tbody.querySelector(`[${OWN_ATTR}]`)).toBeNull();
    scope.dispose();
  });

  it('applies reversible text replacements across text nodes while skipping scripts and own UI', () => {
    const post = document.createElement('article');
    const body = document.createElement('p');
    body.textContent = 'Check out this spoiler about the finale!';
    const script = document.createElement('script');
    script.textContent = 'const spoiler = true;';
    const own = document.createElement('span');
    own.setAttribute(OWN_ATTR, 'badge');
    own.textContent = 'spoiler badge';
    post.append(body, script, own);
    document.body.append(post);

    const scope = new Scope();
    const outcome = runFilters(
      [
        newFilter({
          name: 'Redact spoilers',
          conditions: [{ ...newCondition(), values: ['spoiler'] }],
          actions: [{ kind: 'replace', find: 'spoiler', replaceWith: '[redacted]' }],
        }),
      ],
      { fields: { get: () => body.textContent ?? '' }, element: post },
    );

    const state = applyFilterOutcome(scope, post, outcome, false);
    expect(state?.hidden).toBe(false);
    expect(body.textContent).toBe('Check out this [redacted] about the finale!');
    expect(script.textContent).toBe('const spoiler = true;');
    expect(own.textContent).toBe('spoiler badge');

    state?.dispose();
    expect(body.textContent).toBe('Check out this spoiler about the finale!');
    scope.dispose();
  });

  it('uses 1px collapse without notes and in-item children hiding with notes for virtualized lists', () => {
    const list = document.createElement('div');
    const item = document.createElement('div');
    item.dataset.index = '0';
    const card = document.createElement('article');
    card.textContent = 'spammy post';
    item.append(card);
    list.append(item);
    document.body.append(list);

    const scope = new Scope();
    // Without note: collapses the wrapper directly and leaves list children untouched.
    const silentOutcome = runFilters(
      [
        newFilter({
          name: 'Silent hide',
          conditions: [{ ...newCondition(), values: ['spammy'] }],
          actions: [{ ...newAction('hide'), note: false }],
        }),
      ],
      { fields: { get: () => 'spammy post' }, element: item },
    );
    const silentState = applyFilterOutcome(scope, item, silentOutcome, false, {
      hideMode: 'collapse',
    });
    expect(silentState?.hidden).toBe(true);
    expect(item.getAttribute(HIDDEN_ATTR)).toBe('collapse');
    expect(list.children.length).toBe(1);
    silentState?.dispose();
    expect(item.hasAttribute(HIDDEN_ATTR)).toBe(false);

    // With note: keeps list.children === 1 (Virtuoso invariant), prepends note inside item,
    // and hides non-own children via HIDDEN_ATTR="children".
    const notedOutcome = runFilters(
      [
        newFilter({
          name: 'Noted hide',
          conditions: [{ ...newCondition(), values: ['spammy'] }],
          actions: [{ ...newAction('hide'), note: true, noteText: 'Muted “{match}”' }],
        }),
      ],
      { fields: { get: () => 'spammy post' }, element: item },
    );
    const notedState = applyFilterOutcome(scope, item, notedOutcome, false, {
      hideMode: 'collapse',
    });
    expect(notedState?.hidden).toBe(true);
    expect(list.children.length).toBe(1);
    expect(item.getAttribute(HIDDEN_ATTR)).toBe('children');
    const noteBtn = item.querySelector<HTMLButtonElement>(`button[${OWN_ATTR}="filter-note"]`);
    expect(noteBtn).not.toBeNull();
    expect(item.firstElementChild).toBe(noteBtn);

    noteBtn?.click();
    expect(item.hasAttribute(HIDDEN_ATTR)).toBe(false);
    noteBtn?.click();
    expect(item.getAttribute(HIDDEN_ATTR)).toBe('children');

    notedState?.dispose();
    expect(item.hasAttribute(HIDDEN_ATTR)).toBe(false);
    expect(item.querySelector(`[${OWN_ATTR}]`)).toBeNull();
    scope.dispose();
  });

  it('honors showNotes + forceNote, initialRevealed + onToggleReveal, and safe text-replacement undo', () => {
    const post = document.createElement('article');
    const body = document.createElement('p');
    body.textContent = 'bad word here';
    post.append(body);
    document.body.append(post);

    const scope = new Scope();
    // Default hide rule (note omitted -> showNote: true, forceNote: false): suppressed when showNotes is false.
    const defaultNoteOutcome = runFilters(
      [
        newFilter({
          name: 'Default note',
          conditions: [{ ...newCondition(), values: ['bad'] }],
          actions: [{ kind: 'hide' }],
        }),
      ],
      { fields: { get: () => 'bad word here' }, element: post },
    );
    const suppressed = applyFilterOutcome(scope, post, defaultNoteOutcome, false, {
      showNotes: false,
      initialRevealed: true,
    });
    expect(suppressed?.hidden).toBe(true);
    // When no note is mounted, `initialRevealed: true` must still hide the item rather than
    // leaving it visible without a toggle while reporting `hidden: true`.
    expect(post.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(document.body.querySelector(`[${OWN_ATTR}="filter-note"]`)).toBeNull();
    suppressed?.dispose();

    // Explicit `note: true` (`forceNote: true`) overrides `showNotes: false` and respects `initialRevealed`.
    const forcedOutcome = runFilters(
      [
        newFilter({
          name: 'Forced note',
          conditions: [{ ...newCondition(), values: ['bad'] }],
          actions: [{ kind: 'hide', note: true, noteText: 'Forced' }],
        }),
      ],
      { fields: { get: () => 'bad word here' }, element: post },
    );
    const toggled: boolean[] = [];
    const forced = applyFilterOutcome(scope, post, forcedOutcome, false, {
      showNotes: false,
      initialRevealed: true,
      onToggleReveal: (revealed) => toggled.push(revealed),
    });
    expect(forced?.hidden).toBe(true);
    expect(post.hasAttribute(HIDDEN_ATTR)).toBe(false);
    const noteBtn = document.body.querySelector<HTMLButtonElement>(`[${OWN_ATTR}="filter-note"]`);
    expect(noteBtn?.getAttribute('aria-expanded')).toBe('true');
    noteBtn?.click();
    expect(post.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(toggled).toEqual([false]);
    forced?.dispose();

    // Text replacement does not clobber host-SPA mutations on dispose.
    const replaceOutcome = runFilters(
      [
        newFilter({
          name: 'Redact',
          conditions: [{ ...newCondition(), values: ['bad'] }],
          actions: [{ kind: 'replace', find: 'bad', replaceWith: 'good' }],
        }),
      ],
      { fields: { get: () => body.textContent ?? '' }, element: post },
    );
    const replaced = applyFilterOutcome(scope, post, replaceOutcome, false, {
      pierceShadow: false,
    });
    expect(body.textContent).toBe('good word here');
    body.firstChild!.nodeValue = 'fresh SPA text';
    replaced?.dispose();
    expect(body.textContent).toBe('fresh SPA text');
    scope.dispose();
  });

  it('cascades hiding, note toggling, onHide, and disposal onto extraElements without duplicating the primary element', () => {
    const parent = document.createElement('div');
    const childA = document.createElement('div');
    const childB = document.createElement('div');
    parent.textContent = 'spam root';
    document.body.append(parent, childA, childB);

    const scope = new Scope();
    const hiddenCalls: HTMLElement[] = [];
    const outcome = runFilters(
      [
        newFilter({
          name: 'Cascade hide',
          conditions: [{ ...newCondition(), values: ['spam'] }],
          actions: [{ ...newAction('hide'), note: true, noteText: 'Muted thread' }],
        }),
      ],
      { fields: { get: () => 'spam root' }, element: parent },
    );

    const state = applyFilterOutcome(scope, parent, outcome, false, {
      hideMode: 'collapse',
      extraElements: [parent, childA, childB],
      onHide: (el) => hiddenCalls.push(el),
    });
    expect(state?.hidden).toBe(true);
    expect(hiddenCalls).toEqual([parent, childA, childB]);
    expect(parent.getAttribute(HIDDEN_ATTR)).toBe('children');
    expect(childA.getAttribute(HIDDEN_ATTR)).toBe('collapse');
    expect(childB.getAttribute(HIDDEN_ATTR)).toBe('collapse');

    const noteBtn = parent.querySelector<HTMLButtonElement>(`button[${OWN_ATTR}="filter-note"]`)!;
    noteBtn.click();
    expect(parent.hasAttribute(HIDDEN_ATTR)).toBe(false);
    expect(childA.hasAttribute(HIDDEN_ATTR)).toBe(false);
    expect(childB.hasAttribute(HIDDEN_ATTR)).toBe(false);

    noteBtn.click();
    expect(parent.getAttribute(HIDDEN_ATTR)).toBe('children');
    expect(childA.getAttribute(HIDDEN_ATTR)).toBe('collapse');
    expect(childB.getAttribute(HIDDEN_ATTR)).toBe('collapse');

    state?.dispose();
    expect(parent.hasAttribute(HIDDEN_ATTR)).toBe(false);
    expect(childA.hasAttribute(HIDDEN_ATTR)).toBe(false);
    expect(childB.hasAttribute(HIDDEN_ATTR)).toBe(false);
    scope.dispose();
  });
});
