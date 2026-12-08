import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import type { SavedValue } from '../../core/saved';
import type { EffectsMode, LiveTheme, ThemeEffectsConfig } from '../../core/theme-effects/model';
import type {
  SavedThemeEntry,
  SaveLibraryThemeOptions,
  ThemeCapabilities,
  ThemeController,
  ThemeDocumentFilterOptions,
  ThemeDocumentV1,
  ThemeFontId,
  ThemeLibraryClient,
  ThemeLibraryViewMode,
  ThemeUrlFetcher,
} from '../../core/theming';
import type { OptionsPanel, PanelProps, PanelSearchItem } from '../options-dialog/panel';
import type { AuditState } from './health-disclosure';
import { LIVE_THEMES } from '../../core/theme-effects/live-themes';
import {
  DEFAULT_EFFECTS_MODE,
  DEFAULT_THEME_EFFECTS,
  getEffectsModeMeta,
} from '../../core/theme-effects/model';
import {
  analyzeThemeDocument,
  applyLiveTheme,
  applyThemeDocument,
  applyThemePreset,
  BUILTIN_THEMES,
  clearThemeEffects,
  DEFAULT_THEME_DOCUMENT,
  documentEffectsToConfig,
  findActiveLiveTheme,
  findActiveThemePreset,
  getPaletteSwatches,
  hasEngineEffects,
  isThemeFontId,
  resolveTheme,
  sanitizeFontStack,
  updateThemeCustomCss,
  updateThemeCustomFontStack,
  updateThemeEffects,
  updateThemeEngineParams,
  updateThemeTypography,
} from '../../core/theming';
import { isPlainHttpsUrl } from '../../core/urls';
import { CUSTOM_STYLESHEET_URL_KEY } from '../../features/custom-stylesheet/model';
import { definePanel } from '../options-dialog/panel';
import {
  previewLeaveProps,
  SegmentedControl,
  SettingCard,
  SettingRow,
  Switch,
  TextInput,
} from '../primitives';
import { useThemePreview } from '../use-theme-preview';
import css from './appearance-panel.css?inline';
import { CustomCssDisclosure } from './custom-css-disclosure';
import { ThemeHealthDisclosure } from './health-disclosure';
import { LayoutCustomizationDisclosure } from './layout-section';
import { PaletteCustomizationDisclosure } from './palette-section';
import { CreativeStudioCard, LiveThemesCard } from './studio-section';
import { handleInlineFormKeyDown, ThemeLibraryCard } from './theme-library-card';
import { ThemeSwatches, ThemeTransferDisclosure } from './theme-transfer';
import { ThemeWorkbenchDisclosure } from './theme-workbench';

export { readThemeDocument, THEME_DATA_KEY } from '../../core/theming';

const FONT_LABELS: Record<ThemeFontId, string> = {
  default: 'Site default',
  system: 'System Sans',
  rounded: 'Rounded Sans',
  serif: 'Editorial Serif',
  mono: 'Monospace',
};

const FONT_IDS = Object.keys(FONT_LABELS) as readonly ThemeFontId[];
const CUSTOM_FONT_OPTION = '__custom__';

type SchemeFilter = 'all' | 'dark' | 'light';

const SCHEME_FILTERS = [
  { value: 'all', label: 'All' },
  { value: 'dark', label: 'Dark' },
  { value: 'light', label: 'Light' },
] as const;

const BUILTIN_PRESET_SWATCHES: ReadonlyMap<string, readonly string[]> = new Map(
  BUILTIN_THEMES.map((preset) => [preset.id, getPaletteSwatches(preset.palette, preset.swatches)]),
);

interface LibraryDocAnalysis {
  readonly capabilities: ThemeCapabilities;
  readonly swatches: readonly string[];
}

/** WeakMap cache keyed by immutable ThemeDocumentV1 object identity so switching tabs skips re-hashing unchanged library items. */
const LIBRARY_ANALYSIS_CACHE = new WeakMap<ThemeDocumentV1, LibraryDocAnalysis>();

function analyzeLibraryDocument(doc: ThemeDocumentV1): LibraryDocAnalysis {
  let cached = LIBRARY_ANALYSIS_CACHE.get(doc);
  if (!cached) {
    cached = {
      capabilities: analyzeThemeDocument(doc),
      swatches: getPaletteSwatches(doc.palette, doc.meta.swatches, true),
    };
    LIBRARY_ANALYSIS_CACHE.set(doc, cached);
  }
  return cached;
}

function formatScanTime(date: Date): string {
  return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' });
}

type AppearanceDisclosureId = 'transfer' | 'health' | 'css' | 'layout' | 'workbench';

function AppearancePanelView({
  value,
  onChange,
  notify,
  options,
  controller,
  library,
  fetchThemeUrl,
  subscribeExternalChange,
  consumePendingDisclosure,
  registerDisclosureOpener,
}: PanelProps<ThemeDocumentV1> & {
  controller: ThemeController;
  library?: ThemeLibraryClient;
  fetchThemeUrl?: ThemeUrlFetcher;
  subscribeExternalChange: (listener: () => void) => () => void;
  consumePendingDisclosure: () => AppearanceDisclosureId | null;
  registerDisclosureOpener: (fn: ((id: AppearanceDisclosureId) => void) | undefined) => void;
}) {
  const fontId = useId();
  const hoverPreviewId = useId();
  const [draftResetKey, setDraftResetKey] = useState(0);
  const [libraryEntries, setLibraryEntries] = useState<readonly SavedThemeEntry[]>(() =>
    library ? library.list() : [],
  );
  const [hoverPreviewEnabled, setHoverPreviewEnabled] = useState<boolean>(
    () => library?.getHoverPreview() ?? false,
  );
  const [libraryViewMode, setLibraryViewMode] = useState<ThemeLibraryViewMode>(
    () => library?.getLibraryView() ?? 'cards',
  );
  const [effectsMode, setEffectsMode] = useState<EffectsMode>(
    () => library?.getEffectsMode() ?? DEFAULT_EFFECTS_MODE,
  );
  useEffect(() => {
    if (!library) {
      return;
    }
    const syncLibraryState = (): void => {
      setLibraryEntries(library.list());
      setHoverPreviewEnabled(library.getHoverPreview());
      setLibraryViewMode(library.getLibraryView());
      setEffectsMode(library.getEffectsMode());
    };
    syncLibraryState();
    return library.onChange(syncLibraryState);
  }, [library]);
  const activeFingerprint = useMemo(
    () => (library ? analyzeLibraryDocument(value).capabilities.fingerprint : ''),
    [library, value],
  );
  const analyzedLibrary = useMemo(
    () =>
      libraryEntries.map((entry) => {
        const { capabilities, swatches } = analyzeLibraryDocument(entry.document);
        return { entry, capabilities, swatches };
      }),
    [libraryEntries],
  );
  const [auditState, setAuditState] = useState<AuditState | null>(null);
  const [schemeFilter, setSchemeFilter] = useState<SchemeFilter>('all');

  const hasStylesheetOption = useMemo(
    () => Boolean(options?.list().some(([key]) => key === CUSTOM_STYLESHEET_URL_KEY)),
    [options],
  );
  const [savedStylesheetUrl, setSavedStylesheetUrl] = useState(() =>
    hasStylesheetOption && options ? String(options.get(CUSTOM_STYLESHEET_URL_KEY)) : '',
  );
  const [stylesheetDraft, setStylesheetDraft] = useState(savedStylesheetUrl);

  useEffect(() => {
    if (!hasStylesheetOption || !options) {
      return;
    }
    return options.watch(CUSTOM_STYLESHEET_URL_KEY, (next) => {
      const url = String(next);
      setSavedStylesheetUrl(url);
      setStylesheetDraft(url);
    });
  }, [hasStylesheetOption, options]);

  const [initialDisclosure] = useState<AppearanceDisclosureId | null>(() =>
    consumePendingDisclosure(),
  );
  const [openDisclosures, setOpenDisclosures] = useState<Record<AppearanceDisclosureId, boolean>>(
    () => ({
      transfer: initialDisclosure === 'transfer',
      css:
        Boolean((value.customCss ?? '').trim() || savedStylesheetUrl.trim()) ||
        initialDisclosure === 'css',
      health: initialDisclosure === 'health',
      layout:
        Boolean(value.layout && Object.keys(value.layout).length > 0) ||
        initialDisclosure === 'layout',
      workbench: initialDisclosure === 'workbench',
    }),
  );
  const toggleDisclosure = (id: AppearanceDisclosureId): void => {
    setOpenDisclosures((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  useEffect(() => {
    const openTarget = (id: AppearanceDisclosureId): void => {
      setOpenDisclosures((prev) => (prev[id] ? prev : { ...prev, [id]: true }));
    };
    registerDisclosureOpener(openTarget);
    return () => registerDisclosureOpener(undefined);
  }, [registerDisclosureOpener]);

  const commitStylesheetUrl = (raw: string): void => {
    if (!hasStylesheetOption || !options) {
      return;
    }
    const nextUrl = raw.trim();
    // The stylesheet feature loads only plain https: addresses; say so rather than
    // save one that would silently never load.
    if (nextUrl && !isPlainHttpsUrl(nextUrl)) {
      notify?.('Custom stylesheet needs an https:// address.');
      return;
    }
    if (nextUrl === savedStylesheetUrl) {
      setStylesheetDraft(nextUrl);
      return;
    }
    const previousUrl = savedStylesheetUrl;
    setStylesheetDraft(nextUrl);
    setSavedStylesheetUrl(nextUrl);
    void options.set(CUSTOM_STYLESHEET_URL_KEY, nextUrl);
    notify?.(nextUrl ? 'Custom stylesheet saved' : 'Custom stylesheet cleared', () => {
      setStylesheetDraft(previousUrl);
      setSavedStylesheetUrl(previousUrl);
      void options.set(CUSTOM_STYLESHEET_URL_KEY, previousUrl);
    });
  };

  const effective = value.palette;
  const activePreset = useMemo(() => findActiveThemePreset(value), [value]);

  const clearColorDrafts = useCallback((): void => {
    setDraftResetKey((k) => k + 1);
  }, []);

  // Reset local hex/ribbon drafts & stale audit state when storage updates externally
  // (e.g. flipping Light/Dark or picking a Quick Theme from the toolbar popup).
  useEffect(
    () =>
      subscribeExternalChange(() => {
        clearColorDrafts();
        setAuditState(null);
      }),
    [subscribeExternalChange, clearColorDrafts],
  );

  const handlePreview = useCallback(
    (doc: ThemeDocumentV1 | null): void => {
      if (doc === null) {
        controller.clearPreview();
      } else {
        controller.preview(resolveTheme(doc));
      }
    },
    [controller],
  );
  const hoverPreview = useThemePreview(value, handlePreview, hoverPreviewEnabled);

  const runLibraryAction = <R,>(
    run: (client: ThemeLibraryClient) => Promise<R>,
    onSuccess: ((result: R) => void) | undefined,
    fallbackError: string,
  ): Promise<boolean> => {
    if (!library) {
      return Promise.resolve(false);
    }
    return run(library).then(
      (result) => {
        onSuccess?.(result);
        return true;
      },
      (error: unknown) => {
        notify?.(error instanceof Error ? error.message : fallbackError);
        return false;
      },
    );
  };

  const updateLibraryPreference = <T,>(
    next: T,
    setState: (value: T) => void,
    persist: (client: ThemeLibraryClient) => Promise<void>,
    readCurrent: (client: ThemeLibraryClient) => T,
    fallbackError: string,
  ): void => {
    setState(next);
    if (!library) {
      return;
    }
    void runLibraryAction(persist, undefined, fallbackError).then((ok) => {
      if (!ok) {
        setState(readCurrent(library));
      }
    });
  };

  const handleToggleHoverPreview = (next: boolean): void =>
    updateLibraryPreference(
      next,
      setHoverPreviewEnabled,
      (client) => client.setHoverPreview(next),
      (client) => client.getHoverPreview(),
      'Could not save hover preview preference',
    );

  const handleLibraryViewChange = (next: ThemeLibraryViewMode): void =>
    updateLibraryPreference(
      next,
      setLibraryViewMode,
      (client) => client.setLibraryView(next),
      (client) => client.getLibraryView(),
      'Could not save theme layout preference',
    );

  const commitEffectsMode = (next: EffectsMode): void =>
    updateLibraryPreference(
      next,
      (mode) => {
        setEffectsMode(mode);
        controller.setEffectsMode?.(mode);
      },
      (client) => client.setEffectsMode(next),
      (client) => client.getEffectsMode(),
      'Could not save live effects preference',
    );

  const handleEffectsModeChange = (next: EffectsMode): void => {
    if (next === effectsMode) {
      return;
    }
    const previous = effectsMode;
    commitEffectsMode(next);
    notify?.(getEffectsModeMeta(next).toast, () => commitEffectsMode(previous));
  };

  const commitDocument = (next: ThemeDocumentV1): void => {
    hoverPreview.markCommitted();
    controller.preview(resolveTheme(next));
    onChange(next);
    setAuditState(null);
  };

  const applyEdit = (next: ThemeDocumentV1, toastLabel?: string): void => {
    const previous = value;
    commitDocument(next);
    if (toastLabel && notify) {
      notify(toastLabel, () => {
        clearColorDrafts();
        commitDocument(previous);
      });
    }
  };

  const activeEffects = useMemo(() => documentEffectsToConfig(value.effects), [value.effects]);
  const effects: ThemeEffectsConfig = activeEffects ?? DEFAULT_THEME_EFFECTS;
  const effectsActive = Boolean(activeEffects) || hasEngineEffects(value.engineSpec);

  const previewEffects = (patch: Partial<ThemeEffectsConfig>): void => {
    handlePreview(updateThemeEffects(value, patch));
  };

  const updateEffects = (patch: Partial<ThemeEffectsConfig>, toastLabel?: string): void => {
    applyEdit(updateThemeEffects(value, patch), toastLabel);
  };

  const selectLiveTheme = (liveTheme: LiveTheme): void => {
    clearColorDrafts();
    applyEdit(applyLiveTheme(value, liveTheme), `${liveTheme.name} theme applied`);
  };

  const activeLiveTheme = useMemo(() => findActiveLiveTheme(value), [value]);

  const engineSpecs = value.engineSpec?.params;
  const engineParams =
    engineSpecs && engineSpecs.length > 0
      ? {
          themeName: value.engineSpec?.meta.name ?? value.meta.name,
          specs: engineSpecs,
          values: value.engineSpec?.paramValues,
          onPreview: (patch: Readonly<Record<string, string | number | boolean>>) =>
            handlePreview(updateThemeEngineParams(value, patch)),
          onCommit: (
            patch: Readonly<Record<string, string | number | boolean>>,
            toastLabel?: string,
          ) => applyEdit(updateThemeEngineParams(value, patch), toastLabel),
        }
      : undefined;

  const selectColorTheme = (presetId: string, label: string): void => {
    clearColorDrafts();
    const suffix = effectsActive ? ' (effects cleared)' : '';
    applyEdit(applyThemePreset(value, presetId), `Theme set to ${label}${suffix}`);
  };

  const resetEffects = (): void => {
    applyEdit(clearThemeEffects(value), 'Cleared studio effects');
  };

  const handleImportDocument = (
    doc: ThemeDocumentV1,
    options: ThemeDocumentFilterOptions,
  ): void => {
    clearColorDrafts();
    applyEdit(applyThemeDocument(doc, options), `Imported theme "${doc.meta.name}"`);
  };

  const handleSaveToLibrary = (
    doc: ThemeDocumentV1,
    saveOptions: SaveLibraryThemeOptions = {},
  ): Promise<boolean> =>
    runLibraryAction(
      (client) => client.saveTheme(doc, saveOptions),
      (entry) => notify?.(`Saved "${entry.document.meta.name}" to My Themes`),
      'Could not save theme to My Themes',
    );

  const handleApplyLibraryEntry = (entry: SavedThemeEntry): void => {
    clearColorDrafts();
    applyEdit(entry.document, `Applied "${entry.document.meta.name}"`);
  };

  const handleRenameLibraryEntry = (entryId: string, nextName: string): void => {
    void runLibraryAction(
      (client) => client.renameTheme(entryId, nextName),
      (updated) => {
        if (updated) {
          notify?.(`Renamed theme to "${updated.document.meta.name}"`);
        }
      },
      'Could not rename saved theme',
    );
  };

  const handleDeleteLibraryEntry = (entry: SavedThemeEntry): void => {
    hoverPreview.clear();
    void runLibraryAction(
      (client) => client.removeTheme(entry.id),
      (removed) => {
        if (removed) {
          notify?.(`Deleted "${removed.document.meta.name}"`, () => {
            void runLibraryAction(
              (client) => client.restoreTheme(removed),
              undefined,
              'Could not restore deleted theme',
            );
          });
        }
      },
      'Could not delete saved theme',
    );
  };

  const recordAudit = (
    lastAction: 'audit' | 'heal',
    extra?: { readonly healedCount: number; readonly beforeScore?: number },
  ): void => {
    setOpenDisclosures((prev) => (prev.health ? prev : { ...prev, health: true }));
    const report = controller.audit?.() ?? null;
    if (!report) {
      setAuditState(null);
      return;
    }
    setAuditState((prev) => ({
      report,
      runCount: (prev?.runCount ?? 0) + 1,
      ranAt: formatScanTime(new Date()),
      lastAction,
      ...(extra ?? {}),
    }));
  };

  const runAudit = (): void => recordAudit('audit');

  const runHealAndAudit = (): void => {
    const beforeScore = auditState?.report.score;
    const healedCount = controller.healNow?.() ?? 0;
    recordAudit('heal', {
      healedCount,
      ...(beforeScore === undefined ? {} : { beforeScore }),
    });
  };

  const filteredPresets = useMemo(
    () =>
      BUILTIN_THEMES.filter(
        (preset) => schemeFilter === 'all' || preset.palette.colorScheme === schemeFilter,
      ),
    [schemeFilter],
  );

  const previewPreset = (presetId: string): void => {
    hoverPreview.preview(`preset:${presetId}`, () => applyThemePreset(value, presetId));
  };

  const fontPreset: ThemeFontId = value.typography?.preset ?? 'default';
  const savedCustomStack = fontPreset === 'default' ? (value.typography?.customStack ?? '') : '';
  const [customFontMode, setCustomFontMode] = useState(false);
  const [customFontDraft, setCustomFontDraft] = useState(savedCustomStack);
  const [customFontError, setCustomFontError] = useState<string | null>(null);
  useEffect(() => {
    setCustomFontDraft(savedCustomStack);
    setCustomFontError(null);
    if (fontPreset !== 'default' || savedCustomStack || draftResetKey > 0) {
      setCustomFontMode(false);
    }
  }, [savedCustomStack, fontPreset, draftResetKey]);
  const isCustomFontActive = Boolean(savedCustomStack) || customFontMode;
  const selectFont = (nextFont: string): void => {
    if (nextFont === CUSTOM_FONT_OPTION) {
      setCustomFontMode(true);
      setCustomFontError(null);
      return;
    }
    if (!isThemeFontId(nextFont)) {
      return;
    }
    setCustomFontMode(false);
    setCustomFontError(null);
    const fontLabel = FONT_LABELS[nextFont];
    applyEdit(updateThemeTypography(value, nextFont), `Typography set to ${fontLabel}`);
  };
  const commitCustomFontStack = (raw: string): void => {
    const trimmed = raw.trim();
    if (!trimmed) {
      setCustomFontError(null);
      if (savedCustomStack) {
        setCustomFontMode(false);
        applyEdit(updateThemeCustomFontStack(value, ''), 'Typography reset to Site default');
      }
      return;
    }
    const sanitized = sanitizeFontStack(trimmed);
    if (!sanitized) {
      setCustomFontError(
        'Use comma-separated font names (letters, numbers, quotes, spaces, hyphens).',
      );
      return;
    }
    setCustomFontError(null);
    setCustomFontMode(false);
    if (sanitized !== savedCustomStack) {
      applyEdit(updateThemeCustomFontStack(value, sanitized), 'Updated custom font stack');
    }
  };

  return (
    <section className="theme-panel">
      {library && (
        <ThemeLibraryCard
          items={analyzedLibrary}
          activeDocument={value}
          activeFingerprint={activeFingerprint}
          viewMode={libraryViewMode}
          onViewModeChange={handleLibraryViewChange}
          onSaveCurrent={(name) => {
            void handleSaveToLibrary(value, { name });
          }}
          onApplyEntry={handleApplyLibraryEntry}
          onPreviewEntry={(entry) => {
            if (entry) {
              hoverPreview.previewDocument(`saved:${entry.id}`, entry.document);
            } else {
              hoverPreview.clear();
            }
          }}
          onRenameEntry={handleRenameLibraryEntry}
          onDeleteEntry={handleDeleteLibraryEntry}
          onExportEntry={(_entry, filename) => notify?.(`Exported ${filename}`)}
        />
      )}

      <LiveThemesCard
        activeLiveTheme={activeLiveTheme}
        effectsActive={effectsActive}
        effectsMode={effectsMode}
        hoverPreviewEnabled={hoverPreviewEnabled}
        onApplyLiveTheme={selectLiveTheme}
        onEffectsModeChange={handleEffectsModeChange}
        onResetEffects={resetEffects}
        onPreviewLiveTheme={(liveTheme) => {
          if (liveTheme) {
            hoverPreview.preview(`live-theme:${liveTheme.id}`, () =>
              applyLiveTheme(value, liveTheme),
            );
          } else {
            hoverPreview.clear();
          }
        }}
      />

      <SettingCard
        title="Color Themes"
        action={
          <button
            className="theme-inline-reset"
            type="button"
            onClick={() => {
              clearColorDrafts();
              applyEdit({ ...DEFAULT_THEME_DOCUMENT }, 'Reset theme to site default');
            }}
          >
            Reset to site default
          </button>
        }
      >
        <div className="theme-studio-pad">
          <div className="theme-actions">
            <p className="theme-studio-intro">
              Static palettes without live motion. Picking one clears active background effects.
            </p>
            <SegmentedControl
              options={SCHEME_FILTERS}
              value={schemeFilter}
              ariaLabel="Filter theme presets"
              onChange={setSchemeFilter}
            />
          </div>

          <div
            className="theme-grid"
            role="group"
            aria-label="Theme presets"
            {...previewLeaveProps(hoverPreview.clear)}
          >
            <button
              type="button"
              className="theme-card"
              aria-pressed={!effectsActive && value.id === 'default'}
              onMouseEnter={() => previewPreset('default')}
              onFocus={() => previewPreset('default')}
              onClick={() => selectColorTheme('default', 'Site Default')}
            >
              <span className="theme-card-name">Site Default</span>
              <p className="theme-card-desc">Use the host site's built-in light or dark theme.</p>
            </button>
            {filteredPresets.map((preset) => (
              <button
                key={preset.id}
                type="button"
                className="theme-card"
                data-fs-jump-id={`preset:${preset.id}`}
                aria-pressed={!effectsActive && activePreset?.id === preset.id}
                data-base={effectsActive && activePreset?.id === preset.id ? 'true' : undefined}
                onMouseEnter={() => previewPreset(preset.id)}
                onFocus={() => previewPreset(preset.id)}
                onClick={() => selectColorTheme(preset.id, preset.name)}
              >
                <ThemeSwatches swatches={BUILTIN_PRESET_SWATCHES.get(preset.id) ?? []} />
                <span className="theme-card-name">{preset.name}</span>
                <p className="theme-card-desc">{preset.description}</p>
              </button>
            ))}
          </div>
        </div>
        <SettingRow
          title="Live hover preview"
          description="Preview color and live themes when hovering or focusing cards."
          htmlFor={hoverPreviewId}
          jumpId="hover-preview"
        >
          <Switch
            id={hoverPreviewId}
            checked={hoverPreviewEnabled}
            ariaLabel="Live hover preview"
            onChange={handleToggleHoverPreview}
          />
        </SettingRow>
      </SettingCard>

      <SettingCard jumpId="customize-colors">
        <PaletteCustomizationDisclosure
          value={value}
          activePreset={activePreset}
          draftResetKey={draftResetKey}
          onPreviewEdit={handlePreview}
          onApplyEdit={applyEdit}
        />
      </SettingCard>

      <CreativeStudioCard
        effects={effects}
        effectsActive={effectsActive}
        effectsMode={effectsMode}
        activeLiveTheme={activeLiveTheme}
        engineParams={engineParams}
        jumpId="creative-studio"
        onEffectsModeChange={handleEffectsModeChange}
        onPreviewEffects={previewEffects}
        onUpdateEffects={updateEffects}
        onResetEffects={resetEffects}
      />

      <SettingCard title="Typography" jumpId="typography">
        <SettingRow
          title="Typography"
          description="Applies across site text and Feed Sanity controls."
          htmlFor={fontId}
          stacked={isCustomFontActive}
        >
          <div className={isCustomFontActive ? 'theme-studio-stack' : undefined}>
            <select
              id={fontId}
              className="field"
              aria-label="Typography"
              value={isCustomFontActive ? CUSTOM_FONT_OPTION : fontPreset}
              onChange={(event) => selectFont(event.currentTarget.value)}
            >
              {FONT_IDS.map((id) => (
                <option key={id} value={id}>
                  {FONT_LABELS[id]}
                </option>
              ))}
              <option value={CUSTOM_FONT_OPTION}>Custom font stack…</option>
            </select>
            {isCustomFontActive && (
              <>
                <div className="theme-external-css-row">
                  <TextInput
                    className="field"
                    ariaLabel="Custom font stack"
                    placeholder='"Inter", "Segoe UI", sans-serif'
                    value={customFontDraft}
                    onValueChange={(next) => {
                      setCustomFontDraft(next);
                      setCustomFontError(null);
                    }}
                    onBlur={() => commitCustomFontStack(customFontDraft)}
                    onKeyDown={(event) =>
                      handleInlineFormKeyDown(
                        event,
                        () => commitCustomFontStack(customFontDraft),
                        () => {
                          setCustomFontDraft(savedCustomStack);
                          setCustomFontError(null);
                          if (!savedCustomStack) {
                            setCustomFontMode(false);
                          }
                        },
                      )
                    }
                  />
                  <button
                    type="button"
                    className="button"
                    onClick={() => commitCustomFontStack(customFontDraft)}
                  >
                    Apply
                  </button>
                </div>
                {customFontError && (
                  <div className="theme-contrast-warn" role="alert">
                    <span>{customFontError}</span>
                  </div>
                )}
              </>
            )}
          </div>
        </SettingRow>
      </SettingCard>

      <SettingCard jumpId="layout-density">
        <LayoutCustomizationDisclosure
          open={openDisclosures.layout}
          onToggle={() => toggleDisclosure('layout')}
          value={value}
          onPreviewEdit={handlePreview}
          onApplyEdit={applyEdit}
        />
      </SettingCard>

      <SettingCard title="Theme Import & Export" jumpId="import-export-theme">
        <ThemeTransferDisclosure
          open={openDisclosures.transfer}
          onToggle={() => toggleDisclosure('transfer')}
          document={value}
          onImport={handleImportDocument}
          {...(library ? { onSaveToLibrary: handleSaveToLibrary } : {})}
          {...(fetchThemeUrl ? { fetchThemeUrl } : {})}
          {...(notify ? { notify } : {})}
        />
      </SettingCard>

      <SettingCard title="Advanced">
        {effective && controller.audit && (
          <ThemeHealthDisclosure
            open={openDisclosures.health}
            onToggle={() => toggleDisclosure('health')}
            jumpId="theme-health"
            auditState={auditState}
            hasHeal={Boolean(controller.healNow)}
            onRunAudit={runAudit}
            onRunHeal={runHealAndAudit}
          />
        )}

        <CustomCssDisclosure
          open={openDisclosures.css}
          onToggle={() => toggleDisclosure('css')}
          jumpId="custom-css"
          customCss={value.customCss ?? ''}
          onCustomCssChange={(nextCss) => applyEdit(updateThemeCustomCss(value, nextCss))}
          hasStylesheetOption={hasStylesheetOption}
          savedStylesheetUrl={savedStylesheetUrl}
          stylesheetDraft={stylesheetDraft}
          onStylesheetDraftChange={setStylesheetDraft}
          onCommitStylesheetUrl={commitStylesheetUrl}
        />

        <ThemeWorkbenchDisclosure
          open={openDisclosures.workbench}
          onToggle={() => toggleDisclosure('workbench')}
          jumpId="theme-workbench"
          activeDocument={value}
          onPreviewDocument={handlePreview}
          onApplyDocument={(next, label) => {
            clearColorDrafts();
            applyEdit(next, label);
          }}
          {...(controller.onGlslError ? { onGlslError: controller.onGlslError } : {})}
          {...(library ? { onSaveToLibrary: handleSaveToLibrary } : {})}
          {...(notify ? { notify } : {})}
        />
      </SettingCard>
    </section>
  );
}

/**
 * First-class Appearance panel automatically attached to every `SiteAdapter`
 * that declares a `themeMapping`. Instant-applies valid `ThemeDocumentV1` edits
 * with Undo support and contributes all presets & styling controls to unified search.
 */
export function appearancePanel(
  saved: SavedValue<ThemeDocumentV1>,
  controller: ThemeController,
  onApply: (doc: ThemeDocumentV1) => void = (next) => controller.apply(resolveTheme(next)),
  library?: ThemeLibraryClient,
  extraReady?: Promise<void>,
  fetchThemeUrl?: ThemeUrlFetcher,
): OptionsPanel {
  const baseReady = library
    ? Promise.all([saved.ready, library.ready]).then(() => undefined)
    : saved.ready;
  const ready = extraReady ? Promise.all([baseReady, extraReady]).then(() => undefined) : baseReady;
  const saveDocument = async (next: ThemeDocumentV1): Promise<void> => {
    await saved.set(next);
    onApply(next);
    controller.clearPreview();
  };
  const selectDocument = (next: ThemeDocumentV1): void => {
    controller.preview(resolveTheme(next));
    void saveDocument(next);
  };
  let pendingDisclosure: AppearanceDisclosureId | null = null;
  let activeDisclosureOpener: ((id: AppearanceDisclosureId) => void) | undefined;
  const requestDisclosure = (id: AppearanceDisclosureId): void => {
    if (activeDisclosureOpener) {
      activeDisclosureOpener(id);
    } else {
      pendingDisclosure = id;
    }
  };
  const consumePendingDisclosure = (): AppearanceDisclosureId | null => {
    const next = pendingDisclosure;
    pendingDisclosure = null;
    return next;
  };
  const registerDisclosureOpener = (
    fn: ((id: AppearanceDisclosureId) => void) | undefined,
  ): void => {
    activeDisclosureOpener = fn;
  };
  const subscribeExternalChange = (listener: () => void): (() => void) =>
    saved.onChange((_next, source) => {
      if (source === 'external') {
        listener();
      }
    });
  return definePanel<ThemeDocumentV1>({
    section: 'Appearance',
    css,
    instant: true,
    ready,
    read: () => saved.get(),
    save: saveDocument,
    subscribe: (listener) => saved.onChange(() => listener()),
    swatch: () => {
      const palette = saved.get().palette;
      return palette ? { bg: palette.background, accent: palette.accent } : null;
    },
    searchItems: (): PanelSearchItem[] => [
      ...(library
        ? [
            {
              id: 'theme-library',
              title: 'My Themes library',
              description: 'Save, rename, export, or switch between your saved themes.',
              keywords: ['library', 'saved', 'my themes'],
            },
            ...library.list().map((entry) => ({
              id: `saved-theme:${entry.id}`,
              title: `My Theme: ${entry.document.meta.name}`,
              description: entry.document.meta.description ?? 'Saved theme in My Themes library.',
              keywords: ['saved', 'library', 'theme', entry.id, entry.document.id],
              onSelect: () => selectDocument(entry.document),
            })),
          ]
        : []),
      {
        id: 'typography',
        title: 'Typography / Site font',
        description: 'Change the font family across this site and Feed Sanity controls.',
        keywords: ['font', 'serif', 'mono', 'rounded', 'sans'],
      },
      {
        id: 'layout-density',
        title: 'Layout & Density',
        description: 'Customize card corners, density, avatar shape, feed width, and banner style.',
        keywords: ['layout', 'density', 'compact', 'radius', 'avatar', 'width', 'header'],
        onSelect: () => requestDisclosure('layout'),
      },
      {
        id: 'theme-workbench',
        title: 'Live Theme Workbench (ThemeSpec v2)',
        description:
          'Author, validate, live-preview, and export ThemeSpec v2 themes & WebGL 2 shaders.',
        keywords: ['workbench', 'themespec', 'v2', 'webgl2', 'glsl', 'shader', 'editor', 'studio'],
        onSelect: () => requestDisclosure('workbench'),
      },
      {
        id: 'hover-preview',
        title: 'Live hover preview',
        description: 'Preview color and live themes when hovering or focusing cards.',
        keywords: ['hover', 'preview', 'live', 'theme', 'focus'],
      },
      {
        id: 'live-effects-mode',
        title: 'Live effects intensity (Full / Calm)',
        description:
          'Switch between Full effects and Calm mode (click effects off, lower motion, no pointer reactivity).',
        keywords: [
          'fx',
          'effects',
          'calm',
          'subtle',
          'quiet',
          'reduced',
          'motion',
          'click',
          'live',
        ],
      },
      {
        id: 'import-export-theme',
        title: 'Import / Export theme (.fstheme.json)',
        description:
          'Export your active theme to a file or import one from a file, HTTPS URL, or JSON.',
        keywords: [
          'import',
          'export',
          'share',
          'json',
          'fstheme',
          'backup',
          'file',
          'url',
          'link',
          'https',
        ],
        onSelect: () => requestDisclosure('transfer'),
      },
      {
        id: 'custom-css',
        title: 'Custom CSS & stylesheet',
        description: 'Write inline CSS rules or link an external HTTPS stylesheet.',
        keywords: ['style', 'stylesheet', 'css', 'external', 'url', 'link'],
        onSelect: () => requestDisclosure('css'),
      },
      {
        id: 'theme-health',
        title: 'Theme health & layout audit',
        description: 'Scan contrast, unthemed surfaces, layout shifts, and header overlaps.',
        keywords: ['audit', 'auto-heal', 'contrast', 'wcag'],
        onSelect: () => requestDisclosure('health'),
      },
      {
        id: 'creative-studio',
        title: 'Creative Studio (Backgrounds, Glass, Prism & Click FX)',
        description:
          'Add Luminous Tide glowing surf, a Christmas Eve neighborhood under falling snow, a Sweet Shop gumball pile, Rainforest Canopy sunbeams, Coral Lagoon shoreline caustics, Event Horizon black hole, Digital Rain, Sunset Horizon, Aurora, Silk, Prism sheen, and click effects.',
        keywords: [
          'christmas',
          'xmas',
          'holiday',
          'winter',
          'snow',
          'snowy lane',
          'neighborhood',
          'houses',
          'train',
          'string lights',
          'frost',
          'sleigh',
          'snowcap',
          'snowflakes',
          'candy',
          'sweet shop',
          'sweets',
          'penny candy',
          'gumballs',
          'lollipop',
          'candy glaze',
          'icing',
          'sprinkles',
          'luminous tide',
          'ocean',
          'moon',
          'bioluminescent',
          'moonlit',
          'tide',
          'rainforest',
          'jungle',
          'canopy',
          'forest',
          'fireflies',
          'dappled',
          'petals',
          'coral',
          'lagoon',
          'shoreline',
          'beach',
          'island',
          'caustics',
          'sea glass',
          'seafoam',
          'manta',
          'event horizon',
          'black hole',
          'shader',
          'prism',
          'supernova',
          'digital rain',
          'neon horizon',
          'rain',
          'aurora',
          'silk',
          'deep space',
          'nebula',
          'stardust',
          'stars',
          'grid',
          'glass',
          'gradient',
          'neon',
          'click',
        ],
      },
      ...LIVE_THEMES.map((liveTheme) => ({
        id: `live-theme:${liveTheme.id}`,
        title: `Live Theme: ${liveTheme.name}`,
        description: liveTheme.tagline,
        keywords: [
          'live',
          'vibe',
          'studio',
          'effect',
          liveTheme.id,
          liveTheme.preset,
          liveTheme.effects.backdrop ?? '',
        ],
        onSelect: () => selectDocument(applyLiveTheme(saved.get(), liveTheme)),
      })),
      ...BUILTIN_THEMES.map((preset) => ({
        id: `preset:${preset.id}`,
        title: `Theme: ${preset.name}`,
        description: preset.description,
        keywords: ['theme', 'preset', preset.palette.colorScheme, preset.id],
        onSelect: () => selectDocument(applyThemePreset(saved.get(), preset.id)),
      })),
    ],
    onClose: () => {
      pendingDisclosure = null;
      controller.clearPreview();
    },
    Panel: (props) => (
      <AppearancePanelView
        {...props}
        controller={controller}
        {...(library ? { library } : {})}
        {...(fetchThemeUrl ? { fetchThemeUrl } : {})}
        subscribeExternalChange={subscribeExternalChange}
        consumePendingDisclosure={consumePendingDisclosure}
        registerDisclosureOpener={registerDisclosureOpener}
      />
    ),
  });
}
