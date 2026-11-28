// Declarative `ThemeSpec` v2 Catalog and `ThemeDocumentV1 -> ThemeSpec` converter.

import type { ThemeDocumentEffects, ThemeDocumentV1 } from '../theming/document';
import type { BackdropSpec, ThemeSpec } from './types';
import { LIVE_THEME_METAS } from '../theme-effects/model';
import { BUILTIN_THEMES } from '../theming/presets';
import { isThemeFontId } from '../theming/types';
import { defineTheme } from './compiler';
import { THEME_SPEC_FORMAT, THEME_SPEC_VERSION } from './types';

/** Built-in static color presets expressed as pure `ThemeSpec` v2 data. */
export const BUILTIN_THEME_SPECS: readonly ThemeSpec[] = BUILTIN_THEMES.map((preset) =>
  defineTheme({
    format: THEME_SPEC_FORMAT,
    schemaVersion: THEME_SPEC_VERSION,
    id: preset.id,
    meta: {
      name: preset.name,
      description: preset.description,
      ...(preset.swatches ? { swatches: preset.swatches } : {}),
      ...(preset.swatchGradient ? { swatchGradient: preset.swatchGradient } : {}),
    },
    palette: preset.palette,
    ...(preset.chrome?.ribbon ? { chrome: { ribbon: preset.chrome.ribbon } } : {}),
    ...(preset.chrome?.ambientGlow?.enabled
      ? {
          backdrop: {
            fps: 0,
            layers: [
              {
                kind: 'gradient',
                style: 'spots',
                spots: preset.chrome.ambientGlow.spots,
              },
            ],
          },
        }
      : {}),
  }),
);

/** Curated Live Themes expressed as unified `ThemeSpec` v2 data (shader-free metadata). */
export const LIVE_THEME_SPECS: readonly ThemeSpec[] = LIVE_THEME_METAS.map((liveTheme) =>
  defineTheme({
    format: THEME_SPEC_FORMAT,
    schemaVersion: THEME_SPEC_VERSION,
    id: liveTheme.id,
    meta: {
      name: liveTheme.name,
      description: liveTheme.tagline,
      swatchGradient: liveTheme.swatch,
    },
    palette: liveTheme.preset,
    ...(isThemeFontId(liveTheme.font) && liveTheme.font !== 'default'
      ? { typography: { preset: liveTheme.font } }
      : {}),
    ...(liveTheme.effects.backdrop &&
    liveTheme.effects.backdrop !== 'none' &&
    liveTheme.effects.backdrop !== 'custom-shader' &&
    liveTheme.effects.backdrop !== 'custom-scene'
      ? {
          backdrop: {
            use: liveTheme.effects.backdrop,
            ...(liveTheme.effects.intensity === undefined
              ? {}
              : { intensity: liveTheme.effects.intensity }),
            ...(liveTheme.effects.speed === undefined ? {} : { speed: liveTheme.effects.speed }),
          },
        }
      : {}),
    ...(liveTheme.effects.surface && liveTheme.effects.surface !== 'default'
      ? { material: liveTheme.effects.surface }
      : {}),
    ...(liveTheme.effects.click && liveTheme.effects.click !== 'none'
      ? { interactions: liveTheme.effects.click }
      : {}),
    ...(liveTheme.effects.backdropParams ? { paramValues: liveTheme.effects.backdropParams } : {}),
  }),
);

function documentBackdropToSpec(
  backdrop: ThemeDocumentEffects['backdrop'],
): BackdropSpec | undefined {
  if (!backdrop || backdrop.id === 'none') {
    return undefined;
  }
  const timing = {
    ...(backdrop.intensity === undefined ? {} : { intensity: backdrop.intensity }),
    ...(backdrop.speed === undefined ? {} : { speed: backdrop.speed }),
  };
  if (backdrop.id === 'custom-scene' && backdrop.scene) {
    return {
      fps: backdrop.scene.fps ?? 24,
      ...timing,
      layers: backdrop.scene.layers,
    };
  }
  if (backdrop.id === 'custom-shader' && backdrop.shader) {
    return {
      fps: backdrop.shader.fps ?? 24,
      ...timing,
      layers: [
        {
          kind: 'shader',
          glslVersion: 100,
          fragment: backdrop.shader.fragment,
          ...(backdrop.shader.renderScale === undefined
            ? {}
            : { renderScale: backdrop.shader.renderScale }),
        },
      ],
    };
  }
  return {
    use: backdrop.id,
    ...timing,
  };
}

function docTypographyToSpec(
  typography: ThemeDocumentV1['typography'],
  prevEngineTypography?: ThemeSpec['typography'],
): ThemeSpec['typography'] {
  const scale = prevEngineTypography?.scale;
  const lineHeight = prevEngineTypography?.lineHeight;
  if (!typography && scale === undefined && lineHeight === undefined) {
    return undefined;
  }
  return {
    ...(typography?.preset ? { preset: typography.preset } : {}),
    ...(typography?.customStack ? { stack: typography.customStack } : {}),
    ...(scale === undefined ? {} : { scale }),
    ...(lineHeight === undefined ? {} : { lineHeight }),
  };
}

/** Converts any active `ThemeDocumentV1` into a clean `ThemeSpec` v2 document. */
export function themeDocumentToSpec(doc: ThemeDocumentV1): ThemeSpec {
  const docBackdrop = documentBackdropToSpec(doc.effects?.backdrop);
  const docParamValues: Record<string, string | number | boolean> = {
    ...(doc.effects?.backdrop?.params ?? {}),
    ...(doc.effects?.surface?.params ?? {}),
    ...(doc.effects?.click?.params ?? {}),
  };
  if (doc.engineSpec) {
    const {
      layout: _prevLayout,
      typography: prevTypo,
      chrome: _prevChrome,
      css: prevCss,
      backdrop: prevBackdrop,
      material: prevMaterial,
      interactions: prevInteractions,
      paramValues: prevParamValues,
      ...baseSpec
    } = doc.engineSpec;
    const nextTypo = docTypographyToSpec(doc.typography, prevTypo);
    const nextCss =
      doc.customCss || prevCss?.sites
        ? {
            ...(doc.customCss ? { global: doc.customCss } : {}),
            ...(prevCss?.sites ? { sites: prevCss.sites } : {}),
          }
        : undefined;
    const nextBackdrop = docBackdrop ?? prevBackdrop;
    const nextMaterial =
      doc.effects?.surface && doc.effects.surface.finish !== 'default'
        ? doc.effects.surface.finish
        : prevMaterial;
    const nextInteractions =
      doc.effects?.click && doc.effects.click.id !== 'none'
        ? doc.effects.click.id
        : prevInteractions;
    const mergedParamValues = { ...(prevParamValues ?? {}), ...docParamValues };
    return defineTheme({
      ...baseSpec,
      id: doc.id,
      meta: {
        ...baseSpec.meta,
        name: doc.meta.name,
        ...(doc.meta.description ? { description: doc.meta.description } : {}),
        ...(doc.meta.swatches ? { swatches: doc.meta.swatches } : {}),
      },
      palette: doc.palette,
      ...(nextTypo ? { typography: nextTypo } : {}),
      ...(doc.layout ? { layout: doc.layout } : {}),
      ...(doc.chrome?.ribbon ? { chrome: { ribbon: doc.chrome.ribbon } } : {}),
      ...(Object.keys(mergedParamValues).length > 0 ? { paramValues: mergedParamValues } : {}),
      ...(nextBackdrop ? { backdrop: nextBackdrop } : {}),
      ...(nextMaterial ? { material: nextMaterial } : {}),
      ...(nextInteractions ? { interactions: nextInteractions } : {}),
      ...(nextCss ? { css: nextCss } : {}),
    });
  }

  const nextTypo = docTypographyToSpec(doc.typography);

  return defineTheme({
    format: THEME_SPEC_FORMAT,
    schemaVersion: THEME_SPEC_VERSION,
    id: doc.id,
    meta: {
      name: doc.meta.name,
      ...(doc.meta.description ? { description: doc.meta.description } : {}),
      ...(doc.meta.author ? { author: doc.meta.author } : {}),
      ...(doc.meta.version ? { version: doc.meta.version } : {}),
      ...(doc.meta.license ? { license: doc.meta.license } : {}),
      ...(doc.meta.homepage ? { homepage: doc.meta.homepage } : {}),
      ...(doc.meta.tags ? { tags: doc.meta.tags } : {}),
      ...(doc.meta.swatches ? { swatches: doc.meta.swatches } : {}),
    },
    palette: doc.palette,
    ...(nextTypo ? { typography: nextTypo } : {}),
    ...(doc.layout ? { layout: doc.layout } : {}),
    ...(doc.chrome?.ribbon ? { chrome: { ribbon: doc.chrome.ribbon } } : {}),
    ...(doc.effects?.backdrop?.shader?.params
      ? { params: doc.effects.backdrop.shader.params }
      : {}),
    ...(Object.keys(docParamValues).length > 0 ? { paramValues: docParamValues } : {}),
    ...(docBackdrop ? { backdrop: docBackdrop } : {}),
    ...(doc.effects?.surface && doc.effects.surface.finish !== 'default'
      ? { material: doc.effects.surface.finish }
      : {}),
    ...(doc.effects?.click && doc.effects.click.id !== 'none'
      ? { interactions: doc.effects.click.id }
      : {}),
    ...(doc.customCss ? { css: { global: doc.customCss } } : {}),
  });
}
