import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type {
  CompiledGlslError,
  ThemeDocumentV1,
  ThemeEngineCapabilities,
  ThemeSpec,
} from '../../core/theming';
import { isRecord } from '../../core/storage';
import { WORKBENCH_TEMPLATES } from '../../core/theme-engine/workbench-templates';
import {
  compiledThemeToDocument,
  parseThemeSpec,
  planBackdropGraph,
  serializeThemeSpec,
  THEME_FILE_EXTENSION,
  themeDocumentToSpec,
} from '../../core/theming';
import { Badge, Disclosure, downloadJsonFile, UiIcon } from '../primitives';

export interface ThemeWorkbenchProps {
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly jumpId?: string;
  readonly activeDocument: ThemeDocumentV1;
  readonly onPreviewDocument: (doc: ThemeDocumentV1 | null) => void;
  readonly onApplyDocument: (doc: ThemeDocumentV1, toastLabel?: string) => void;
  readonly onGlslError?: (listener: (err: CompiledGlslError) => void) => () => void;
  readonly onSaveToLibrary?: (doc: ThemeDocumentV1) => Promise<boolean>;
  readonly notify?: (message: string, onUndo?: () => void) => void;
}

type WorkbenchSnippetId = 'particles' | 'ping-pong' | 'signal';

function formatRendererTierPill(
  compiled: NonNullable<ReturnType<typeof parseThemeSpec>['compiled']>,
): string {
  const plan = planBackdropGraph(compiled.backdrop);
  if (plan.batches.length === 0) {
    return '0 canvases · Static CSS';
  }
  if (plan.isStaticOnly) {
    return '0 canvases · CSS';
  }
  let webglCount = 0;
  let webglPasses = 0;
  let canvas2dCount = 0;
  for (const batch of plan.batches) {
    if (batch.kind === 'webgl') {
      webglCount += 1;
      webglPasses += batch.buffers.length + 1;
    } else if (batch.kind === 'canvas2d') {
      canvas2dCount += 1;
    }
  }
  const totalCanvases = webglCount + canvas2dCount;
  const canvasLabel = `${totalCanvases} ${totalCanvases === 1 ? 'canvas' : 'canvases'}`;
  if (webglCount > 0) {
    const passLabel = `${webglPasses} ${webglPasses === 1 ? 'pass' : 'passes'}`;
    return canvas2dCount > 0
      ? `${canvasLabel} · WebGL 2 (${passLabel}) + 2D`
      : `${canvasLabel} · WebGL 2 (${passLabel})`;
  }
  return `${canvasLabel} · 2D`;
}

function formatPrettyJson(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function insertWorkbenchSnippet(rawDraft: string, kind: WorkbenchSnippetId): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawDraft);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) {
    return null;
  }
  const spec: Record<string, unknown> = parsed;
  if (kind === 'signal') {
    const signals = isRecord(spec.signals) ? { ...spec.signals } : {};
    signals.pulse = {
      kind: 'expr',
      expr: '0.2 + abs(mod($signal.time * 0.25, 2) - 1) * 0.8',
      clamp: [0.2, 1],
    };
    spec.signals = signals;
    return formatPrettyJson(spec);
  }

  const backdrop: Record<string, unknown> = isRecord(spec.backdrop)
    ? { ...spec.backdrop }
    : { fps: 24, intensity: 0.85 };
  const layers = Array.isArray(backdrop.layers) ? [...backdrop.layers] : [];

  if (kind === 'particles') {
    layers.push({
      kind: 'particles',
      shape: 'glow',
      count: 32,
      sizeMin: 1.5,
      sizeMax: 3.5,
      speed: 0.25,
      angle: 270,
      spread: 60,
      twinkle: true,
      clickBurst: true,
      color: 'accent',
      parallax: 0.2,
    });
    backdrop.layers = layers;
    spec.backdrop = backdrop;
    return formatPrettyJson(spec);
  }

  const buffers = Array.isArray(backdrop.buffers) ? [...backdrop.buffers] : [];
  if (!buffers.some((b) => isRecord(b) && b.id === 'trail')) {
    buffers.push({
      id: 'trail',
      pingPong: true,
      scale: 0.35,
      fragment: `void mainImage(out vec4 fragColor, in vec2 fragCoord) {
  vec2 uv = fragCoord / u_resolution;
  vec4 prev = texture2D(u_prev, uv) * 0.9;
  vec2 p = uv - u_pointer.xy;
  float spot = exp(-dot(p, p) * 28.0) * u_pointer.z;
  fragColor = vec4(max(prev.rgb, u_accent * spot), 1.0);
}`,
    });
  }
  const hasShaderLayer = layers.some((l) => isRecord(l) && l.kind === 'shader');
  if (!hasShaderLayer) {
    layers.push({
      kind: 'shader',
      renderScale: 0.5,
      textures: { trail: 'trail' },
      fragment: `void mainImage(out vec4 fragColor, in vec2 fragCoord) {
  vec2 uv = fragCoord / u_resolution;
  vec3 trail = texture2D(u_trail, uv).rgb;
  fragColor = vec4(u_bg + trail * 0.8, 1.0);
}`,
    });
  }
  backdrop.buffers = buffers;
  backdrop.layers = layers;
  spec.backdrop = backdrop;
  return formatPrettyJson(spec);
}

function capabilityBadges(caps: ThemeEngineCapabilities): readonly string[] {
  const badges: string[] = [];
  if (caps.usesResources) {
    badges.push(
      `${caps.resourceCount} procedural ${caps.resourceCount === 1 ? 'resource' : 'resources'}`,
    );
  }
  if (caps.hasLayout) {
    badges.push('Layout tokens');
  }
  if (caps.usesReactiveCss) {
    badges.push('Reactive CSS');
  }
  if (caps.hasMaterial) {
    badges.push('Material');
  }
  if (caps.hasInteractions) {
    badges.push('Click FX');
  }
  if (caps.hasCustomCss) {
    badges.push('Scoped CSS');
  }
  return badges;
}

/**
 * In-extension Live Theme Workbench for authoring, validating, previewing, and
 * exporting unified `ThemeSpec` v2 themes (Tier 1 layout/tokens, Tier 2 scenes &
 * procedural resources, Tier 3 WebGL 2 multi-pass shaders).
 */
export function ThemeWorkbenchDisclosure({
  open,
  onToggle,
  jumpId,
  activeDocument,
  onPreviewDocument,
  onApplyDocument,
  onGlslError,
  onSaveToLibrary,
  notify,
}: ThemeWorkbenchProps) {
  const editorId = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [runtimeGlslError, setRuntimeGlslError] = useState<CompiledGlslError | null>(null);
  const previewingRef = useRef(false);
  const onPreviewRef = useRef(onPreviewDocument);
  onPreviewRef.current = onPreviewDocument;

  const activeDraft = useMemo(
    () => (open ? (draft ?? serializeThemeSpec(WORKBENCH_TEMPLATES[0]!.spec)) : ''),
    [open, draft],
  );
  const compiled = useMemo(() => (open ? parseThemeSpec(activeDraft) : null), [open, activeDraft]);
  const compiledTheme = compiled?.ok ? (compiled.compiled ?? null) : null;
  const parsedDoc = useMemo(
    () => (compiledTheme ? compiledThemeToDocument(compiledTheme) : null),
    [compiledTheme],
  );
  const rendererTierPill = useMemo(
    () => (compiledTheme ? formatRendererTierPill(compiledTheme) : null),
    [compiledTheme],
  );

  const updateDraft = (next: string): void => {
    setRuntimeGlslError(null);
    setDraft(next);
  };

  const stopPreview = (): void => {
    if (!previewingRef.current && !previewing) {
      return;
    }
    previewingRef.current = false;
    setPreviewing(false);
    onPreviewRef.current(null);
  };

  useEffect(() => {
    if (!open || !previewing || !onGlslError) {
      setRuntimeGlslError(null);
      return;
    }
    return onGlslError((err) => {
      setRuntimeGlslError(err);
    });
  }, [open, previewing, onGlslError]);

  // Drive live preview from the memoized compiled document (zero redundant JSON parses)
  // and guarantee teardown if the disclosure closes externally or the tab unmounts.
  useEffect(() => {
    if (!open && previewingRef.current) {
      previewingRef.current = false;
      setPreviewing(false);
      onPreviewRef.current(null);
      return;
    }
    if (previewing && parsedDoc) {
      previewingRef.current = true;
      onPreviewRef.current(parsedDoc);
    }
  }, [open, previewing, parsedDoc]);

  useEffect(
    () => () => {
      if (previewingRef.current) {
        previewingRef.current = false;
        onPreviewRef.current(null);
      }
    },
    [],
  );

  const loadSpec = (spec: ThemeSpec, label: string): void => {
    updateDraft(serializeThemeSpec(spec));
    notify?.(`Loaded "${label}" into Theme Workbench`);
  };

  const handleFormatJson = (): void => {
    try {
      const parsed: unknown = JSON.parse(activeDraft);
      updateDraft(formatPrettyJson(parsed));
    } catch {
      notify?.('Fix JSON syntax errors before formatting');
    }
  };

  const handleInsertSnippet = (kind: WorkbenchSnippetId, label: string): void => {
    const next = insertWorkbenchSnippet(activeDraft, kind);
    if (!next) {
      notify?.('Fix JSON syntax errors before inserting a snippet');
      return;
    }
    updateDraft(next);
    notify?.(`Inserted ${label} snippet`);
  };

  const toggleLivePreview = (): void => {
    if (previewing) {
      stopPreview();
      return;
    }
    if (parsedDoc) {
      previewingRef.current = true;
      setPreviewing(true);
    }
  };

  const handleApply = (): void => {
    if (!parsedDoc) {
      return;
    }
    previewingRef.current = false;
    setPreviewing(false);
    onApplyDocument(parsedDoc, `Applied ThemeSpec "${parsedDoc.meta.name}"`);
  };

  const handleExport = (): void => {
    if (!compiledTheme) {
      return;
    }
    const filename = `${compiledTheme.spec.id}${THEME_FILE_EXTENSION}`;
    downloadJsonFile(filename, serializeThemeSpec(compiledTheme.spec));
    notify?.(`Exported ${filename}`);
  };

  const errors = compiled?.diagnostics.filter((d) => d.severity === 'error') ?? [];
  const warnings = compiled?.diagnostics.filter((d) => d.severity === 'warning') ?? [];
  const caps = compiledTheme?.capabilities;

  return (
    <Disclosure
      label="Live Theme Workbench (ThemeSpec v2)"
      open={open}
      onToggle={() => {
        if (open) {
          stopPreview();
        }
        onToggle();
      }}
      {...(jumpId ? { jumpId } : {})}
    >
      {open && (
        <div className="theme-drawer-pad">
          <p className="theme-studio-intro">
            Author unified <code>ThemeSpec</code> v2 themes with live validation, cross-site{' '}
            <code>layout</code> tokens, procedural <code>resources</code>, Canvas 2D scenes, and
            WebGL 2 multi-pass shaders.
          </p>

          <div
            className="theme-transfer-actions"
            role="group"
            aria-label="Workbench starter templates"
          >
            {WORKBENCH_TEMPLATES.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                className="button"
                title={tpl.tagline}
                onClick={() => loadSpec(tpl.spec, tpl.name)}
              >
                {tpl.name}
              </button>
            ))}
            <button
              type="button"
              className="button"
              onClick={() =>
                loadSpec(themeDocumentToSpec(activeDocument), activeDocument.meta.name)
              }
            >
              Load active theme
            </button>
          </div>

          <div className="theme-transfer-actions" role="group" aria-label="Workbench editor tools">
            <button type="button" className="button" onClick={handleFormatJson}>
              Format JSON
            </button>
            <button
              type="button"
              className="button"
              onClick={() => handleInsertSnippet('particles', 'Particles')}
            >
              + Particles
            </button>
            <button
              type="button"
              className="button"
              onClick={() => handleInsertSnippet('ping-pong', 'Ping-Pong FBO')}
            >
              + Ping-Pong FBO
            </button>
            <button
              type="button"
              className="button"
              onClick={() => handleInsertSnippet('signal', 'Signal')}
            >
              + Signal
            </button>
          </div>

          <label className="theme-transfer-sublabel" htmlFor={editorId}>
            ThemeSpec v2 JSON
          </label>
          <textarea
            id={editorId}
            className="field theme-transfer-textarea"
            rows={12}
            spellCheck={false}
            aria-label="ThemeSpec v2 JSON editor"
            value={activeDraft}
            onChange={(event) => updateDraft(event.currentTarget.value)}
          />

          {caps && (
            <div className="theme-transfer-pills" role="status" aria-label="Compiled capabilities">
              <Badge tone={caps.trust === 'data-only' ? 'accent' : 'warning'}>
                Trust: {caps.trust}
              </Badge>
              {rendererTierPill && <Badge tone="neutral">{rendererTierPill}</Badge>}
              {capabilityBadges(caps).map((label) => (
                <Badge key={label} tone="neutral">
                  {label}
                </Badge>
              ))}
            </div>
          )}

          {runtimeGlslError && (
            <div className="theme-transfer-error" role="alert">
              <strong>
                WebGL {runtimeGlslError.stage} error
                {runtimeGlslError.passId ? ` (${runtimeGlslError.passId})` : ''}
                {runtimeGlslError.line === undefined ? '' : ` · line ${runtimeGlslError.line}`}
              </strong>
              <p>{runtimeGlslError.message}</p>
            </div>
          )}

          {errors.length > 0 && (
            <div className="theme-transfer-error" role="alert">
              <strong>{errors.length} validation error(s)</strong>
              <ul className="theme-audit-list">
                {errors.map((err) => (
                  <li key={`${err.path}:${err.message}`}>
                    <code>{err.path}</code>: {err.message}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {warnings.length > 0 && (
            <div className="theme-contrast-warn" role="status">
              <ul className="theme-audit-list">
                {warnings.map((warn) => (
                  <li key={`${warn.path}:${warn.message}`}>
                    <code>{warn.path}</code>: {warn.message}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="theme-transfer-actions">
            <button
              type="button"
              className="button primary"
              disabled={!parsedDoc}
              onClick={handleApply}
            >
              Apply theme
            </button>
            <button
              type="button"
              className="button"
              aria-pressed={previewing}
              disabled={!parsedDoc && !previewing}
              onClick={toggleLivePreview}
            >
              {previewing ? 'Stop preview' : 'Live preview'}
            </button>
            {onSaveToLibrary && (
              <button
                type="button"
                className="button"
                disabled={!parsedDoc}
                onClick={() => {
                  if (parsedDoc) {
                    void onSaveToLibrary(parsedDoc);
                  }
                }}
              >
                Save to My Themes
              </button>
            )}
            <button
              type="button"
              className="button"
              disabled={!compiledTheme}
              onClick={handleExport}
            >
              <UiIcon name="download" size={13} />
              Export v2
            </button>
          </div>
        </div>
      )}
    </Disclosure>
  );
}
