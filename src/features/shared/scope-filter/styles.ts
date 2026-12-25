import { addStyle } from '../../../core/dom';

export const SCOPE_FILTER_BAR_STYLE_ID = 'feed_sanity_scope_filter_bar';

const SCOPE_FILTER_BAR_CSS = `
/* Shared visual tokens & defensive host-CSS resets across inline bar, floating dock, and popover */
.fs-rf-bar,
.fs-rf-dock,
.fs-rf-popover {
  --fs-rf-bg: var(--fs-host-surface, #ffffff);
  --fs-rf-surface-alt: var(--fs-host-surface-alt, #f1f3f8);
  --fs-rf-text: var(--fs-host-text, #161822);
  --fs-rf-muted: var(--fs-host-muted, #5c6375);
  --fs-rf-border: var(--fs-host-border, rgba(100, 110, 140, 0.28));
  --fs-rf-accent: var(--fs-host-accent, #5448ee);
  --fs-rf-accent-text: var(--fs-host-accent-text, #ffffff);
  box-sizing: border-box;
  font-family: inherit;
  font-size: 12.5px;
  font-style: normal;
  font-weight: 400;
  line-height: 1.35;
  letter-spacing: normal;
  word-spacing: normal;
  text-align: left;
  text-transform: none;
  text-decoration: none;
  text-shadow: none;
  color: var(--fs-rf-text);
}
.fs-rf-ghost,
.fs-rf-mode-btn,
.fs-rf-dock-trigger,
.fs-rf-seg-btn,
.fs-rf-switch,
.fs-rf-step-btn {
  box-sizing: border-box;
  margin: 0;
  min-width: 0;
  min-height: 0;
  letter-spacing: normal;
  text-transform: none;
  text-decoration: none;
  text-shadow: none;
}
.fs-rf-segmented,
.fs-rf-stepper,
.fs-rf-popover-note,
.fs-rf-popover-section,
.fs-rf-popover-head,
.fs-rf-chip,
.fs-rf-badge {
  box-sizing: border-box;
}
.fs-rf-bar[data-fs-scheme="dark"],
.fs-rf-dock[data-fs-scheme="dark"],
.fs-rf-popover[data-fs-scheme="dark"],
.dark .fs-rf-bar,
[data-theme="dark"] .fs-rf-bar,
html[dark] .fs-rf-bar,
html[style*="color-scheme: dark"] .fs-rf-bar,
.dark .fs-rf-dock,
[data-theme="dark"] .fs-rf-dock,
html[dark] .fs-rf-dock,
html[style*="color-scheme: dark"] .fs-rf-dock,
.dark .fs-rf-popover,
[data-theme="dark"] .fs-rf-popover,
html[dark] .fs-rf-popover,
html[style*="color-scheme: dark"] .fs-rf-popover {
  --fs-rf-bg: var(--fs-host-surface, #181a24);
  --fs-rf-surface-alt: var(--fs-host-surface-alt, #232635);
  --fs-rf-text: var(--fs-host-text, #f2f4fa);
  --fs-rf-muted: var(--fs-host-muted, #9aa3ba);
  --fs-rf-border: var(--fs-host-border, rgba(160, 170, 200, 0.24));
}

.fs-rf-chips[hidden],
.fs-rf-ghost[hidden],
.fs-rf-dock[hidden],
.fs-rf-popover[hidden],
.fs-rf-popover-sub[hidden],
.fs-rf-popover-note[hidden],
.fs-rf-popover-section[hidden],
.fs-rf-popover-rows[hidden],
.fs-rf-row[hidden] {
  display: none !important;
}

/* 1. Expanded inline toolbar at top of thread/list */
.fs-rf-bar {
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
.fs-rf-bar--docked {
  opacity: 0.2;
  transform: scale(0.96);
  pointer-events: none;
}
.fs-rf-bar-lead {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.fs-rf-anchor {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-weight: 600;
  white-space: nowrap;
}
.fs-rf-icon {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
  color: var(--fs-rf-accent);
}
.fs-rf-badge {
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
.fs-rf-badge[data-muted="true"] {
  background: var(--fs-rf-surface-alt);
  color: var(--fs-rf-muted);
}
.fs-rf-chips {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
}
.fs-rf-chip {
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
.fs-rf-bar-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-left: auto;
}
.fs-rf-ghost {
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
.fs-rf-ghost:hover {
  background: var(--fs-rf-surface-alt);
  color: var(--fs-rf-text);
}
.fs-rf-ghost[data-active="true"] {
  background: var(--fs-rf-surface-alt);
  border-color: var(--fs-rf-accent);
  color: var(--fs-rf-text);
}
.fs-rf-ghost:focus-visible,
.fs-rf-mode-btn:focus-visible,
.fs-rf-dock-trigger:focus-visible,
.fs-rf-seg-btn:focus-visible,
.fs-rf-switch:focus-visible,
.fs-rf-step-btn:focus-visible {
  outline: 2px solid var(--fs-rf-accent);
  outline-offset: 2px;
}
.fs-rf-mode-btn {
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
.fs-rf-mode-btn:hover,
.fs-rf-mode-btn[aria-expanded="true"] {
  border-color: var(--fs-rf-accent);
}
.fs-rf-chevron {
  width: 12px;
  height: 12px;
  flex-shrink: 0;
  color: var(--fs-rf-muted);
  transition: transform 180ms cubic-bezier(0.22, 1, 0.36, 1);
}
.fs-rf-mode-btn[aria-expanded="true"] .fs-rf-chevron,
.fs-rf-dock-trigger[aria-expanded="true"] .fs-rf-chevron {
  transform: rotate(180deg);
}

/* 2. Compact floating lower-right dock (morphed twin of the top bar's lead anchor) */
.fs-rf-dock {
  position: fixed;
  right: 20px;
  bottom: 20px;
  z-index: 2147483000;
  transform-origin: center center;
  transition: bottom 180ms cubic-bezier(0.22, 1, 0.36, 1), right 180ms cubic-bezier(0.22, 1, 0.36, 1);
}
.fs-rf-dock-trigger {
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
.fs-rf-dock-trigger:hover {
  border-color: var(--fs-rf-accent);
  transform: translateY(-2px);
  box-shadow: 0 14px 32px rgba(0, 0, 0, 0.26), 0 3px 8px rgba(0, 0, 0, 0.14);
}
.fs-rf-dock-trigger:active {
  transform: translateY(0) scale(0.98);
}

/* 3. Shared viewport-level settings popover (never clipped by virtualizer overflow or stacking contexts) */
.fs-rf-popover {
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
.fs-rf-popover[data-placement="down"] {
  transform-origin: top right;
  animation: fs-rf-popover-down 190ms cubic-bezier(0.34, 1.56, 0.64, 1);
}
.fs-rf-popover[data-placement="up"] {
  transform-origin: bottom right;
  animation: fs-rf-popover-up 190ms cubic-bezier(0.34, 1.56, 0.64, 1);
}
@keyframes fs-rf-popover-down {
  from {
    opacity: 0;
    transform: translateY(-6px) scale(0.95);
  }
  to {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}
@keyframes fs-rf-popover-up {
  from {
    opacity: 0;
    transform: translateY(8px) scale(0.95);
  }
  to {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}
.fs-rf-popover-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 10px;
  margin-bottom: 10px;
  border-bottom: 1px solid var(--fs-rf-border);
}
.fs-rf-popover-title {
  font-size: 13px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}
.fs-rf-popover-sub {
  margin-top: 3px;
  font-size: 11.5px;
  color: var(--fs-rf-muted);
}
.fs-rf-popover-chips {
  margin-top: 5px;
}
.fs-rf-popover-note {
  margin: 0 0 10px;
  padding: 6px 9px;
  border-radius: 8px;
  background: var(--fs-rf-surface-alt);
  color: var(--fs-rf-muted);
  font-size: 11px;
}
.fs-rf-popover-note--paused {
  border: 1px solid var(--fs-rf-accent);
  color: var(--fs-rf-text);
}
.fs-rf-popover-note--paused[data-guard="true"] {
  border-color: #d97706;
}
.fs-rf-popover-section {
  margin-bottom: 10px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--fs-rf-border);
}
.fs-rf-popover-section:last-child {
  margin-bottom: 0;
  padding-bottom: 0;
  border-bottom: 0;
}
.fs-rf-popover-rows {
  display: flex;
  flex-direction: column;
  gap: 9px;
  transition: opacity 150ms ease;
}
.fs-rf-popover-rows[data-paused="true"] {
  opacity: 0.58;
}
.fs-rf-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.fs-rf-row--stacked {
  flex-direction: column;
  align-items: stretch;
  gap: 5px;
}
.fs-rf-row-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--fs-rf-text);
}
.fs-rf-segmented {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 3px;
  padding: 3px;
  border-radius: 9px;
  background: var(--fs-rf-surface-alt);
}
.fs-rf-seg-btn {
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
.fs-rf-seg-btn:hover {
  color: var(--fs-rf-text);
}
.fs-rf-seg-btn[aria-pressed="true"],
.fs-rf-seg-btn[aria-checked="true"] {
  background: var(--fs-rf-accent);
  color: var(--fs-rf-accent-text);
}
.fs-rf-switch {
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
.fs-rf-switch::after {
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
.fs-rf-switch[aria-checked="true"] {
  background: var(--fs-rf-accent);
  border-color: var(--fs-rf-accent);
}
.fs-rf-switch[aria-checked="true"]::after {
  transform: translateX(14px);
  background: var(--fs-rf-accent-text);
}
.fs-rf-stepper {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px;
  border: 1px solid var(--fs-rf-border);
  border-radius: 8px;
  background: var(--fs-rf-surface-alt);
}
.fs-rf-step-btn {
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
.fs-rf-step-btn:hover:not(:disabled) {
  background: var(--fs-rf-bg);
}
.fs-rf-step-btn:disabled {
  opacity: 0.4;
  cursor: default;
}
.fs-rf-step-val {
  min-width: 34px;
  text-align: center;
  font-size: 11.5px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}
@media (prefers-reduced-motion: reduce) {
  .fs-rf-bar,
  .fs-rf-dock,
  .fs-rf-ghost,
  .fs-rf-mode-btn,
  .fs-rf-dock-trigger,
  .fs-rf-chevron,
  .fs-rf-popover,
  .fs-rf-popover-rows,
  .fs-rf-switch,
  .fs-rf-switch::after {
    animation: none !important;
    transition: none !important;
  }
}
`.trim();

// Per-Document ref-counted stylesheet ownership so sibling instruments sharing
// `SCOPE_FILTER_BAR_STYLE_ID` (e.g. feed dock + reply bar) never unstyle each other on route swap.
const styleRefCounts = new WeakMap<Document, { count: number; stop: () => void }>();

export function acquireFilterBarStyle(doc: Document): () => void {
  let entry = styleRefCounts.get(doc);
  if (!entry) {
    entry = { count: 0, stop: addStyle(SCOPE_FILTER_BAR_STYLE_ID, SCOPE_FILTER_BAR_CSS, doc) };
    styleRefCounts.set(doc, entry);
  } else if (!doc.querySelector(`#${SCOPE_FILTER_BAR_STYLE_ID}`)) {
    entry.stop();
    entry.stop = addStyle(SCOPE_FILTER_BAR_STYLE_ID, SCOPE_FILTER_BAR_CSS, doc);
  }
  entry.count++;
  let released = false;
  return () => {
    if (released) {
      return;
    }
    released = true;
    const current = styleRefCounts.get(doc);
    if (!current || current !== entry) {
      return;
    }
    current.count--;
    if (current.count <= 0) {
      current.stop();
      styleRefCounts.delete(doc);
    }
  };
}
