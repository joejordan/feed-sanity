import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { ThemeDocumentV1, ThemeLayoutPatch } from '../../core/theming';
import { LAYOUT_TOKEN_BOUNDS, updateThemeLayout } from '../../core/theming';
import { Disclosure, SegmentedControl, SettingRow } from '../primitives';

export interface LayoutSectionProps {
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly jumpId?: string;
  readonly value: ThemeDocumentV1;
  readonly onPreviewEdit: (next: ThemeDocumentV1) => void;
  readonly onApplyEdit: (next: ThemeDocumentV1, toastLabel?: string) => void;
}

const DENSITY_OPTIONS = [
  { value: 'default', label: 'Default' },
  { value: 'compact', label: 'Compact' },
  { value: 'comfortable', label: 'Comfortable' },
  { value: 'spacious', label: 'Spacious' },
] as const;

const AVATAR_OPTIONS = [
  { value: 'default', label: 'Default' },
  { value: 'circle', label: 'Circle' },
  { value: 'rounded', label: 'Rounded' },
  { value: 'square', label: 'Square' },
] as const;

const HEADER_OPTIONS = [
  { value: 'default', label: 'Default' },
  { value: 'blended', label: 'Blended' },
  { value: 'solid', label: 'Solid' },
  { value: 'accent', label: 'Accent' },
] as const;

interface LayoutRangeSliderProps {
  readonly label: string;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly fallback: number;
  readonly committed: number | undefined;
  readonly onPreview: (next: number) => void;
  readonly onCommit: (next: number) => void;
}

function LayoutRangeSlider({
  label,
  min,
  max,
  step,
  fallback,
  committed,
  onPreview,
  onCommit,
}: LayoutRangeSliderProps) {
  const id = useId();
  const [draft, setDraft] = useState<number | null>(null);
  const draftRef = useRef<number | null>(null);
  const lastCommittedRef = useRef<number | null>(null);
  const prevCommittedRef = useRef(committed);
  const stopWindowDragRef = useRef<(() => void) | undefined>(undefined);
  const onCommitRef = useRef(onCommit);
  onCommitRef.current = onCommit;

  const detachWindowDrag = useCallback((): void => {
    stopWindowDragRef.current?.();
    stopWindowDragRef.current = undefined;
  }, []);

  const commitDraft = useCallback((): void => {
    detachWindowDrag();
    const pending = draftRef.current;
    if (pending === null) {
      return;
    }
    draftRef.current = null;
    lastCommittedRef.current = pending;
    onCommitRef.current(pending);
  }, [detachWindowDrag]);

  useEffect(() => () => detachWindowDrag(), [detachWindowDrag]);

  useEffect(() => {
    if (prevCommittedRef.current === committed) {
      return;
    }
    prevCommittedRef.current = committed;
    if (lastCommittedRef.current !== null && committed === lastCommittedRef.current) {
      lastCommittedRef.current = null;
      if (draftRef.current === null) {
        setDraft(null);
      }
      return;
    }
    detachWindowDrag();
    draftRef.current = null;
    lastCommittedRef.current = null;
    setDraft(null);
  }, [committed, detachWindowDrag]);

  const onDragStart = (): void => {
    detachWindowDrag();
    const onRelease = (): void => commitDraft();
    globalThis.addEventListener('pointerup', onRelease, { capture: true });
    globalThis.addEventListener('pointercancel', onRelease, { capture: true });
    stopWindowDragRef.current = () => {
      globalThis.removeEventListener('pointerup', onRelease, { capture: true });
      globalThis.removeEventListener('pointercancel', onRelease, { capture: true });
    };
  };

  const active = draft ?? committed;

  return (
    <label className="theme-slider-row" htmlFor={id}>
      <span className="theme-slider-meta">
        <span>{label}</span>
        <strong>{active === undefined ? 'Site default' : `${active}px`}</strong>
      </span>
      <input
        id={id}
        type="range"
        className="theme-range"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={active ?? fallback}
        onPointerDown={onDragStart}
        onInput={(event) => {
          const next = Number.parseInt(event.currentTarget.value, 10);
          draftRef.current = next;
          setDraft(next);
          onPreview(next);
        }}
        onPointerUp={commitDraft}
        onPointerCancel={commitDraft}
        onKeyUp={commitDraft}
        onBlur={commitDraft}
      />
    </label>
  );
}

/** Cross-site spatial layout & density controls compiled cleanly onto `SiteThemeMapping.surfaces`. */
export function LayoutCustomizationDisclosure({
  open,
  onToggle,
  jumpId,
  value,
  onPreviewEdit,
  onApplyEdit,
}: LayoutSectionProps) {
  const layout = value.layout;
  const hasLayout = Boolean(layout && Object.keys(layout).length > 0);

  const patchLayout = (patch: ThemeLayoutPatch, toastLabel?: string): void => {
    onApplyEdit(updateThemeLayout(value, patch), toastLabel);
  };

  return (
    <Disclosure
      label={hasLayout ? 'Layout & Density (customized)' : 'Layout & Density'}
      open={open}
      onToggle={onToggle}
      {...(jumpId ? { jumpId } : {})}
    >
      {open && (
        <div className="theme-drawer-pad">
          <div className="theme-actions">
            <p className="theme-studio-intro">
              Cross-site spatial tokens for density, card corners, avatars, feed width, and banners.
            </p>
            {hasLayout && (
              <button
                type="button"
                className="theme-inline-reset"
                onClick={() => onApplyEdit(updateThemeLayout(value, null), 'Reset layout tokens')}
              >
                Reset layout
              </button>
            )}
          </div>

          <SettingRow title="Density" description="Spacing and line rhythm across cards." stacked>
            <SegmentedControl
              ariaLabel="Layout density"
              value={layout?.density ?? 'default'}
              options={DENSITY_OPTIONS}
              fullWidth
              onChange={(next) =>
                patchLayout(
                  { density: next === 'default' ? null : next },
                  next === 'default' ? 'Layout density reset' : `Density: ${next}`,
                )
              }
            />
          </SettingRow>

          <SettingRow title="Avatar shape" description="Profile picture corner treatment." stacked>
            <SegmentedControl
              ariaLabel="Avatar shape"
              value={layout?.avatarShape ?? 'default'}
              options={AVATAR_OPTIONS}
              fullWidth
              onChange={(next) =>
                patchLayout(
                  { avatarShape: next === 'default' ? null : next },
                  next === 'default' ? 'Avatar shape reset' : `Avatars: ${next}`,
                )
              }
            />
          </SettingRow>

          <SettingRow title="Header style" description="Top banner surface treatment." stacked>
            <SegmentedControl
              ariaLabel="Header style"
              value={layout?.headerStyle ?? 'default'}
              options={HEADER_OPTIONS}
              fullWidth
              onChange={(next) =>
                patchLayout(
                  { headerStyle: next === 'default' ? null : next },
                  next === 'default' ? 'Header style reset' : `Header: ${next}`,
                )
              }
            />
          </SettingRow>

          <div className="theme-slider-grid">
            <LayoutRangeSlider
              label="Card corner radius"
              min={LAYOUT_TOKEN_BOUNDS.cardRadius[0]}
              max={LAYOUT_TOKEN_BOUNDS.cardRadius[1]}
              step={1}
              fallback={12}
              committed={layout?.cardRadius}
              onPreview={(cardRadius) => onPreviewEdit(updateThemeLayout(value, { cardRadius }))}
              onCommit={(cardRadius) => patchLayout({ cardRadius })}
            />
            <LayoutRangeSlider
              label="Max feed width"
              min={LAYOUT_TOKEN_BOUNDS.feedWidth[0]}
              max={LAYOUT_TOKEN_BOUNDS.feedWidth[1]}
              step={20}
              fallback={680}
              committed={layout?.feedWidth}
              onPreview={(feedWidth) => onPreviewEdit(updateThemeLayout(value, { feedWidth }))}
              onCommit={(feedWidth) => patchLayout({ feedWidth })}
            />
            <LayoutRangeSlider
              label="Card border width"
              min={LAYOUT_TOKEN_BOUNDS.borderWidth[0]}
              max={LAYOUT_TOKEN_BOUNDS.borderWidth[1]}
              step={1}
              fallback={1}
              committed={layout?.borderWidth}
              onPreview={(borderWidth) => onPreviewEdit(updateThemeLayout(value, { borderWidth }))}
              onCommit={(borderWidth) => patchLayout({ borderWidth })}
            />
          </div>
        </div>
      )}
    </Disclosure>
  );
}
