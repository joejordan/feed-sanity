import { describe, expect, it } from 'vitest';
import {
  accentHoverColor,
  classifyBrandMatch,
  compositeOver,
  hasChromaticShadowColor,
  hexWithAlpha,
  insetSurfaceColor,
  isNeutralColor,
  isOppositePolarityNeutral,
  isOppositePolaritySurfaceLeak,
  isPreservedLightHostDarkSurface,
  MIN_INSET_SURFACE_DELTA_L,
  mapBrandColorToPalette,
  mapHostNeutralToPalette,
  matchesBrandHue,
  matchUnmappedBrand,
  mixHex,
  parseCssColor,
  remapBoxShadow,
  remapBrandBoxShadow,
  remapHealedBoxShadow,
  rgbaContrastRatio,
  rgbToOklch,
  softBrandAccent,
} from './color';
import { detectConfirmedHostColorScheme, detectHostColorScheme } from './host-scheme';
import { findThemePreset } from './presets';

const warmPaper = findThemePreset('warm-paper')!.palette;
const mocha = findThemePreset('catppuccin-mocha')!.palette;

describe('core/theming/color', () => {
  it('parses hex, rgb, rgba, modern slash rgb, hsl, and named colors', () => {
    expect(parseCssColor('#0f1419')).toEqual({ r: 15, g: 20, b: 25, a: 1 });
    expect(parseCssColor('#fff')).toEqual({ r: 255, g: 255, b: 255, a: 1 });
    expect(parseCssColor('rgb(21, 32, 43)')).toEqual({ r: 21, g: 32, b: 43, a: 1 });
    expect(parseCssColor('rgba(0, 0, 0, 0.65)')).toEqual({ r: 0, g: 0, b: 0, a: 0.65 });
    expect(parseCssColor('rgb(231 233 234 / 50%)')).toEqual({ r: 231, g: 233, b: 234, a: 0.5 });
    expect(parseCssColor('hsl(204 88% 53%)')).toMatchObject({ a: 1 });
    expect(parseCssColor('transparent')).toEqual({ r: 0, g: 0, b: 0, a: 0 });
    expect(parseCssColor('var(--x-bg)')).toBeNull();
    // Tailwind v4 oklch() colors (achromatic, chromatic, percentage lightness, alpha)
    expect(parseCssColor('oklch(0 0 0)')).toEqual({ r: 0, g: 0, b: 0, a: 1 });
    expect(parseCssColor('oklch(1 0 0)')).toEqual({ r: 255, g: 255, b: 255, a: 1 });
    expect(parseCssColor('oklch(100% 0 none / 50%)')).toEqual({ r: 255, g: 255, b: 255, a: 0.5 });
    const twRed = parseCssColor('oklch(0.637 0.237 25.331)');
    expect(twRed).not.toBeNull();
    expect(twRed!.r).toBeGreaterThan(220);
    expect(twRed!.g).toBeLessThan(80);
    expect(twRed!.b).toBeLessThan(80);
    expect(parseCssColor('oklch(0.5 -0.1 20)')).toBeNull();
    // Tailwind v4 oklch() box-shadow tokens must be detected and remapped.
    expect(hasChromaticShadowColor('0 0 0 2px oklch(0.637 0.237 25.331)')).toBe(true);
    expect(remapBoxShadow('0 0 0 1px oklch(0.95 0 0 / 0.2)', 'dark', [], warmPaper)).not.toBeNull();
    // Tailwind v4 / LightningCSS oklab() colors (fraction, percentage lightness, compact slash alpha)
    const darkIndigoSlate = parseCssColor('oklab(0.13814 0.0132242 -0.0458318 / 0.9)');
    expect(darkIndigoSlate).not.toBeNull();
    expect(darkIndigoSlate!.r).toBeLessThan(15);
    expect(darkIndigoSlate!.b).toBeGreaterThan(20);
    expect(darkIndigoSlate!.a).toBeCloseTo(0.9, 3);
    const pctOklab = parseCssColor('oklab(19.8526% .0159222 -.0575102/.5)');
    expect(pctOklab).not.toBeNull();
    expect(pctOklab!.a).toBeCloseTo(0.5, 3);
    expect(parseCssColor('oklab(100% 0 0)')).toEqual({ r: 255, g: 255, b: 255, a: 1 });
    expect(parseCssColor('oklab(0 0 0)')).toEqual({ r: 0, g: 0, b: 0, a: 1 });
    // Browser float32 scientific-notation residuals and extreme finite overflow guard.
    const sciOklab = parseCssColor('oklab(0.599879 2.98023e-8 -2.98023e-8 / 0.9)');
    expect(sciOklab).not.toBeNull();
    expect(sciOklab!.a).toBeCloseTo(0.9, 3);
    expect(Math.abs(sciOklab!.r - sciOklab!.g)).toBeLessThanOrEqual(2);
    expect(parseCssColor('oklab(0.5 1e105 -1e105)')).toBeNull();
    expect(
      remapBoxShadow('0 0 0 1px oklab(0.249 0.017 -0.057)', 'dark', [], warmPaper, 0.065),
    ).not.toBeNull();
  });

  it('distinguishes neutral UI chrome (including X Dim slate) from chromatic status/brand hues', () => {
    // Black, white, grey, and X Dim (#15202b) are all UI neutrals.
    expect(isNeutralColor(parseCssColor('#000000')!)).toBe(true);
    expect(isNeutralColor(parseCssColor('#15202b')!)).toBe(true);
    expect(isNeutralColor(parseCssColor('#e7e9ea')!)).toBe(true);
    expect(isNeutralColor(parseCssColor('#536471')!)).toBe(true);

    // Brand blue, error red, and online green are chromatic.
    expect(isNeutralColor(parseCssColor('#1d9bf0')!)).toBe(false);
    expect(isNeutralColor(parseCssColor('#f4212e')!)).toBe(false);
    expect(isNeutralColor(parseCssColor('#00ba7c')!)).toBe(false);

    const xBlue = [rgbToOklch(parseCssColor('#1d9bf0')!)];
    expect(matchesBrandHue(parseCssColor('#1a8cd8')!, xBlue)).toBe(true);
    expect(matchesBrandHue(parseCssColor('#f4212e')!, xBlue)).toBe(false);
  });

  it('maps host dark and light neutral paint roles without ever painting transparent backgrounds', () => {
    // Transparent always returns null (never turns invisible wrappers opaque).
    expect(
      mapHostNeutralToPalette({ r: 0, g: 0, b: 0, a: 0 }, 'dark', 'background', warmPaper),
    ).toBeNull();

    // Dark host -> Warm Paper (light)
    expect(
      mapHostNeutralToPalette(parseCssColor('#000000')!, 'dark', 'background', warmPaper),
    ).toBe(warmPaper.background);
    expect(
      mapHostNeutralToPalette(parseCssColor('#202327')!, 'dark', 'background', warmPaper),
    ).toBe(warmPaper.surface);
    expect(
      mapHostNeutralToPalette(
        parseCssColor('rgba(0, 0, 0, 0.65)')!,
        'dark',
        'background',
        warmPaper,
      ),
    ).toContain('65%');
    expect(mapHostNeutralToPalette(parseCssColor('#e7e9ea')!, 'dark', 'text', warmPaper)).toBe(
      warmPaper.text,
    );
    expect(mapHostNeutralToPalette(parseCssColor('#71767b')!, 'dark', 'text', warmPaper)).toBe(
      warmPaper.textMuted,
    );
    expect(mapHostNeutralToPalette(parseCssColor('#2f3336')!, 'dark', 'border', warmPaper)).toBe(
      warmPaper.border,
    );
    // Canvas-matched borders (#000 on dark host, #fff on light host) stay canvas-matched so
    // invisible button borders and avatar cutouts never turn into visible rings.
    expect(mapHostNeutralToPalette(parseCssColor('#000000')!, 'dark', 'border', warmPaper)).toBe(
      warmPaper.background,
    );
    // Translucent hairline borders derive their subtlety from alpha over foreground ink
    // rather than double-attenuating low-contrast `palette.border`.
    expect(
      mapHostNeutralToPalette(
        parseCssColor('rgba(255, 255, 255, 0.2)')!,
        'dark',
        'border',
        warmPaper,
      ),
    ).toBe(hexWithAlpha(warmPaper.text, 0.2));
    expect(
      mapHostNeutralToPalette(parseCssColor('rgba(0, 0, 0, 0.15)')!, 'light', 'border', mocha),
    ).toBe(hexWithAlpha(mocha.text, 0.15));
    expect(
      mapHostNeutralToPalette(parseCssColor('rgba(0, 0, 0, 0.1)')!, 'dark', 'border', warmPaper),
    ).toBe(hexWithAlpha(warmPaper.background, 0.1));

    // Light host -> Catppuccin Mocha (dark)
    expect(mapHostNeutralToPalette(parseCssColor('#ffffff')!, 'light', 'background', mocha)).toBe(
      mocha.background,
    );
    expect(mapHostNeutralToPalette(parseCssColor('#ffffff')!, 'light', 'border', mocha)).toBe(
      mocha.background,
    );
    expect(mapHostNeutralToPalette(parseCssColor('#cfd9de')!, 'light', 'border', mocha)).toBe(
      mocha.border,
    );
    expect(mapHostNeutralToPalette(parseCssColor('#0f1419')!, 'light', 'text', mocha)).toBe(
      mocha.text,
    );
  });

  it('composites alpha layers and computes WCAG contrast accurately', () => {
    const halfBlack = compositeOver({ r: 0, g: 0, b: 0, a: 0.5 }, { r: 255, g: 255, b: 255, a: 1 });
    expect(halfBlack).toEqual({ r: 128, g: 128, b: 128, a: 1 });
    expect(
      rgbaContrastRatio({ r: 0, g: 0, b: 0, a: 1 }, { r: 255, g: 255, b: 255, a: 1 }),
    ).toBeCloseTo(21, 1);
    expect(rgbaContrastRatio(parseCssColor('#e7e9ea')!, parseCssColor('#f4efe6')!)).toBeLessThan(
      1.5,
    );
  });

  it('detects confirmed vs unconfirmed host color scheme and catches X Dim opposite-polarity neutrals', () => {
    document.body.style.backgroundColor = '';
    document.documentElement.style.backgroundColor = '';
    document.documentElement.removeAttribute('data-theme');
    document.documentElement.className = '';
    document.body.innerHTML = '';

    // Unstyled transparent document returns null from confirmed detector (never locks a guess).
    expect(detectConfirmedHostColorScheme(document)).toBeNull();
    expect(detectHostColorScheme(document)).toBe('light');

    // Detects dark canvas painted on `#react-root` when `body` stays transparent.
    document.body.innerHTML = '<div id="react-root" style="background-color: rgb(0, 0, 0);"></div>';
    expect(detectConfirmedHostColorScheme(document)).toBe('dark');
    document.body.innerHTML = '';

    // Detects YouTube-style bare `<html dark>` / `<html light>` boolean attributes (ignoring `"false"` / `"0"`).
    document.documentElement.setAttribute('dark', '');
    expect(detectConfirmedHostColorScheme(document)).toBe('dark');
    document.documentElement.setAttribute('dark', 'false');
    expect(detectConfirmedHostColorScheme(document)).toBeNull();
    document.documentElement.setAttribute('dark', '0');
    expect(detectConfirmedHostColorScheme(document)).toBeNull();
    document.documentElement.removeAttribute('dark');
    document.documentElement.setAttribute('light', '');
    expect(detectConfirmedHostColorScheme(document)).toBe('light');
    document.documentElement.removeAttribute('light');

    // Detects `data-color-scheme` / `data-bs-theme` even when an earlier attribute is `"auto"`,
    // checks `document.body` classes/attributes, and ignores unrelated or ambiguous class names.
    document.documentElement.setAttribute('data-theme', 'auto');
    document.documentElement.setAttribute('data-color-scheme', 'dark');
    expect(detectConfirmedHostColorScheme(document)).toBe('dark');
    document.documentElement.removeAttribute('data-theme');
    document.documentElement.removeAttribute('data-color-scheme');
    document.documentElement.setAttribute('data-bs-theme', 'dark');
    expect(detectConfirmedHostColorScheme(document)).toBe('dark');
    document.documentElement.removeAttribute('data-bs-theme');
    document.documentElement.className = 'highlight spotlight';
    expect(detectConfirmedHostColorScheme(document)).toBeNull();
    document.documentElement.className = 'theme-dark theme-light';
    expect(detectConfirmedHostColorScheme(document)).toBeNull();
    document.documentElement.className = 'is_darkmode';
    expect(detectConfirmedHostColorScheme(document)).toBe('dark');
    document.documentElement.className = '';

    document.body.className = 'theme-dark';
    expect(detectConfirmedHostColorScheme(document)).toBe('dark');
    document.body.className = '';
    document.body.setAttribute('data-theme', 'light');
    expect(detectConfirmedHostColorScheme(document)).toBe('light');
    document.body.removeAttribute('data-theme');

    // Detects dark canvas painted on `#root`, `#app`, `#__next`, and `[role="main"]`.
    for (const html of [
      '<div id="root" style="background-color: rgb(15, 15, 15);"></div>',
      '<div id="app" style="background-color: rgb(15, 15, 15);"></div>',
      '<div id="__next" style="background-color: rgb(15, 15, 15);"></div>',
      '<div role="main" style="background-color: rgb(15, 15, 15);"></div>',
    ]) {
      document.body.innerHTML = html;
      expect(detectConfirmedHostColorScheme(document)).toBe('dark');
    }
    document.body.innerHTML = '';

    document.body.style.backgroundColor = 'rgb(0, 0, 0)';
    expect(detectHostColorScheme(document)).toBe('dark');
    document.body.style.backgroundColor = 'rgb(255, 255, 255)';
    expect(detectHostColorScheme(document)).toBe('light');
    document.body.style.backgroundColor = '';

    // X Dim (#38444d) and dark chrome (#3e4144) are flagged as opposite-polarity on Light themes.
    expect(isOppositePolarityNeutral(parseCssColor('#38444d')!, 'light')).toBe(true);
    expect(isOppositePolarityNeutral(parseCssColor('#3e4144')!, 'light')).toBe(true);
  });

  it('classifies solid vs soft brand tints and remaps brand box-shadow rings cleanly', () => {
    const xBlue = [rgbToOklch(parseCssColor('#1d9bf0')!)];
    const solidBlue = parseCssColor('#1d9bf0')!;
    const softBlue = parseCssColor('#8ecdf8')!;
    const warningYellow = parseCssColor('#ffd400')!;

    expect(classifyBrandMatch(solidBlue, xBlue)).toBe('solid');
    expect(classifyBrandMatch(softBlue, xBlue)).toBe('soft');
    expect(classifyBrandMatch(warningYellow, xBlue)).toBeNull();

    expect(mapBrandColorToPalette(solidBlue, 'solid', mocha)).toBe(mocha.accent);
    expect(mapBrandColorToPalette(softBlue, 'soft', mocha)).toBe(
      mixHex(mocha.accent, mocha.surface, 0.5),
    );

    expect(hasChromaticShadowColor('0px 2px 8px rgba(0, 0, 0, 0.4)')).toBe(false);
    expect(hasChromaticShadowColor('rgb(29, 155, 240) 0px 0px 0px 2px inset')).toBe(true);

    // Multi-layer skin-tone selection ring: preserves neutral inner gap, remaps brand outer ring.
    const remapped = remapBrandBoxShadow(
      'rgb(15, 20, 25) 0px 0px 0px 2px, rgb(29, 155, 240) 0px 0px 0px 4px',
      xBlue,
      mocha,
    );
    expect(remapped).toBe(`rgb(15, 20, 25) 0px 0px 0px 2px, ${mocha.accent} 0px 0px 0px 4px`);

    // Soft brand shadow remaps to softBrandAccent and translucent shadow preserves alpha.
    expect(remapBrandBoxShadow('rgb(142, 205, 248) 0px 0px 0px 2px', xBlue, mocha)).toBe(
      `${softBrandAccent(mocha)} 0px 0px 0px 2px`,
    );
    expect(remapBrandBoxShadow('rgba(29, 155, 240, 0.5) 0px 0px 6px', xBlue, mocha)).toContain(
      '/ 50%) 0px 0px 6px',
    );

    // Zero-alpha brand colors never match.
    expect(classifyBrandMatch({ r: 29, g: 155, b: 240, a: 0 }, xBlue)).toBeNull();

    // Dark blue-accent preset (`midnight-slate`) softBrandAccent is recognized as already mapped and never clobbered.
    const midnight = findThemePreset('midnight-slate')!.palette;
    const fbBlue = [rgbToOklch(parseCssColor('#0866ff')!)];
    const midnightAccentRgba = parseCssColor(midnight.accent)!;
    const midnightSoftRgba = parseCssColor(softBrandAccent(midnight))!;
    expect(
      matchUnmappedBrand(midnightSoftRgba, fbBlue, midnightAccentRgba, midnightSoftRgba),
    ).toBeNull();
    expect(
      remapBrandBoxShadow(
        `${softBrandAccent(midnight)} 0px 0px 0px 2px`,
        fbBlue,
        midnight,
        midnightAccentRgba,
      ),
    ).toBeNull();

    // Strict CSS color parsing & box-shadow injection defense: reject trailing garbage, malformed slash-alpha, and CSS breakout payloads.
    expect(parseCssColor('rgb(29, 155, 240 / 1 ")')).toBeNull();
    expect(parseCssColor('rgb(29, 155, 240")')).toBeNull();
    expect(parseCssColor('rgb(0 0 0 };*{background:red / 1)')).toBeNull();
    expect(parseCssColor('rgb(0 0 0 / )')).toBeNull();
    const maliciousShadow =
      'var(--a, rgb(29, 155, 240 / 1 "));}}body{background:red!important}/*"))';
    expect(hasChromaticShadowColor(maliciousShadow)).toBe(false);
    expect(remapBrandBoxShadow(maliciousShadow, xBlue, mocha)).toBeNull();
    expect(
      remapBrandBoxShadow('rgb(29, 155, 240) 0 0 0 2px; } body { color: red }', xBlue, mocha),
    ).toBeNull();

    // Dark-host darker low-chroma brand chip (e.g. Gmail dark `#004a77`) classifies as soft on dark host.
    const gmailBlue = [rgbToOklch(parseCssColor('#1a73e8')!)];
    expect(classifyBrandMatch(parseCssColor('#004a77')!, gmailBlue, undefined, 'dark')).toBe(
      'soft',
    );

    // remapBoxShadow handles hairline border shadows, 3–8px canvas cutout rings, & dark-to-light white popover glows while preserving drop shadows.
    expect(
      remapBoxShadow('rgb(47, 51, 54) 0px 0px 0px 1px inset', 'dark', xBlue, warmPaper),
    ).toEqual({
      css: `${warmPaper.border} 0px 0px 0px 1px inset`,
      hasBrand: false,
      uniformColor: warmPaper.border,
      mappedCount: 1,
    });
    expect(remapBoxShadow('rgb(255, 255, 255) 0px 0px 0px 4px', 'light', [], mocha)).toEqual({
      css: `${mocha.background} 0px 0px 0px 4px`,
      hasBrand: false,
      uniformColor: mocha.background,
      mappedCount: 1,
    });
    expect(remapBoxShadow('rgb(8, 5, 27) 0px 0px 0px 4px', 'dark', [], warmPaper, 0.065)).toEqual({
      css: `${warmPaper.background} 0px 0px 0px 4px`,
      hasBrand: false,
      uniformColor: warmPaper.background,
      mappedCount: 1,
    });
    // Non-canvas-tier 4px rings (e.g. `#fff` on a dark host) stay untouched rather than turning into `palette.border`.
    expect(remapBoxShadow('rgb(255, 255, 255) 0px 0px 0px 4px', 'dark', [], mocha)).toBeNull();
    expect(
      remapBoxShadow('rgba(255, 255, 255, 0.2) 0px 0px 15px', 'dark', xBlue, warmPaper)?.css,
    ).toContain('rgb(0 0 0 /');
    expect(remapBoxShadow('rgba(0, 0, 0, 0.35) 0px 4px 12px', 'dark', xBlue, warmPaper)).toBeNull();

    // remapHealedBoxShadow catches Tailwind v4 multi-layer canvas cutout rings on cross-polarity & tinted same-polarity themes,
    // is idempotent once remapped, and preserves intentional same-polarity high-contrast rings.
    const twCutoutShadow =
      'rgba(0, 0, 0, 0) 0px 0px 0px 0px, rgba(0, 0, 0, 0) 0px 0px 0px 0px, rgba(0, 0, 0, 0) 0px 0px 0px 0px, rgba(0, 0, 0, 0) 0px 0px 0px 0px, rgb(255, 255, 255) 0px 0px 0px 4px';
    const mochaBgRgba = parseCssColor(mocha.background)!;
    const warmPaperBgRgba = parseCssColor(warmPaper.background)!;
    const healedDark = remapHealedBoxShadow(twCutoutShadow, {
      hostScheme: 'light',
      brandOklch: [],
      palette: mocha,
      paletteBgRgba: mochaBgRgba,
    });
    expect(healedDark).toEqual({
      css: `rgba(0, 0, 0, 0) 0px 0px 0px 0px, rgba(0, 0, 0, 0) 0px 0px 0px 0px, rgba(0, 0, 0, 0) 0px 0px 0px 0px, rgba(0, 0, 0, 0) 0px 0px 0px 0px, ${mocha.background} 0px 0px 0px 4px`,
      hasBrand: false,
      uniformColor: mocha.background,
      mappedCount: 1,
    });
    expect(
      remapHealedBoxShadow(healedDark!.css, {
        hostScheme: 'light',
        brandOklch: [],
        palette: mocha,
        paletteBgRgba: mochaBgRgba,
      }),
    ).toBeNull();
    expect(
      remapHealedBoxShadow(twCutoutShadow, {
        hostScheme: 'light',
        brandOklch: [],
        palette: warmPaper,
        paletteBgRgba: warmPaperBgRgba,
      })?.css,
    ).toContain(`${warmPaper.background} 0px 0px 0px 4px`);
    expect(
      remapHealedBoxShadow('rgb(255, 255, 255) 0px 0px 0px 4px', {
        hostScheme: 'light',
        brandOklch: [],
        palette: { ...warmPaper, background: '#ffffff' },
        paletteBgRgba: { r: 255, g: 255, b: 255, a: 1 },
      }),
    ).toBeNull();
    // Same-polarity pure white cutout already matching a white surface card (`paletteSurfaceRgba`) stays untouched.
    expect(
      remapHealedBoxShadow('rgb(255, 255, 255) 0px 0px 0px 4px', {
        hostScheme: 'light',
        brandOklch: [],
        palette: { ...warmPaper, surface: '#ffffff' },
        paletteBgRgba: warmPaperBgRgba,
        paletteSurfaceRgba: { r: 255, g: 255, b: 255, a: 1 },
      }),
    ).toBeNull();
    // Intentional white ring on dark host under dark theme stays untouched.
    expect(
      remapHealedBoxShadow('rgb(255, 255, 255) 0px 0px 0px 2px', {
        hostScheme: 'dark',
        brandOklch: [],
        palette: mocha,
        paletteBgRgba: mochaBgRgba,
      }),
    ).toBeNull();

    // Dark host -> light theme (`warmPaper`): cutout rings, hairlines, and blurred white popover
    // glows remap cleanly and stay idempotent on re-heal without clobbering light specular edges.
    const healedDarkCutout = remapHealedBoxShadow('rgb(8, 5, 27) 0px 0px 0px 4px', {
      hostScheme: 'dark',
      brandOklch: [],
      palette: warmPaper,
      paletteBgRgba: warmPaperBgRgba,
      neutralMaxChroma: 0.065,
    });
    expect(healedDarkCutout).toEqual({
      css: `${warmPaper.background} 0px 0px 0px 4px`,
      hasBrand: false,
      uniformColor: warmPaper.background,
      mappedCount: 1,
    });
    expect(
      remapHealedBoxShadow(healedDarkCutout!.css, {
        hostScheme: 'dark',
        brandOklch: [],
        palette: warmPaper,
        paletteBgRgba: warmPaperBgRgba,
        neutralMaxChroma: 0.065,
      }),
    ).toBeNull();
    const healedDarkHairline = remapHealedBoxShadow('rgb(47, 51, 54) 0px 0px 0px 1px inset', {
      hostScheme: 'dark',
      brandOklch: [],
      palette: warmPaper,
      paletteBgRgba: warmPaperBgRgba,
    });
    expect(healedDarkHairline).toEqual({
      css: `${warmPaper.border} 0px 0px 0px 1px inset`,
      hasBrand: false,
      uniformColor: warmPaper.border,
      mappedCount: 1,
    });
    expect(
      remapHealedBoxShadow(healedDarkHairline!.css, {
        hostScheme: 'dark',
        brandOklch: [],
        palette: warmPaper,
        paletteBgRgba: warmPaperBgRgba,
      }),
    ).toBeNull();
    expect(
      remapHealedBoxShadow('inset 0px 2px 0px rgb(255 255 255 / 50%)', {
        hostScheme: 'dark',
        brandOklch: [],
        palette: warmPaper,
        paletteBgRgba: warmPaperBgRgba,
      }),
    ).toBeNull();
    const healedPopoverGlow = remapHealedBoxShadow('rgba(255, 255, 255, 0.2) 0px 0px 15px', {
      hostScheme: 'dark',
      brandOklch: [],
      palette: warmPaper,
      paletteBgRgba: warmPaperBgRgba,
    });
    expect(healedPopoverGlow?.css).toContain('rgb(0 0 0 /');
    expect(
      remapHealedBoxShadow(healedPopoverGlow!.css, {
        hostScheme: 'dark',
        brandOklch: [],
        palette: warmPaper,
        paletteBgRgba: warmPaperBgRgba,
      }),
    ).toBeNull();

    // Host-scheme detection recognizes `dim` classes and site-declared root selectors like `shreddit-app`.
    document.body.innerHTML = '<shreddit-app class="theme-dim"></shreddit-app>';
    expect(detectConfirmedHostColorScheme(document, [':root', 'shreddit-app'])).toBe('dark');
    document.body.innerHTML = '';
  });

  it('computes perceptible accentHoverColor shifts across light, dark mid-tone, and dark pastel accents', () => {
    // Light theme always darkens toward black.
    expect(accentHoverColor('#b45309', 'light', 0.14)).toBe(mixHex('#b45309', '#000000', 0.14));
    // Dark theme mid-tone accent (L < 0.72) lightens toward white.
    expect(accentHoverColor('#5448ee', 'dark', 0.14)).toBe(mixHex('#5448ee', '#ffffff', 0.14));
    // Dark theme bright pastel accent (L >= 0.72) darkens toward black instead of washing out.
    expect(accentHoverColor('#cba6f7', 'dark', 0.14)).toBe(mixHex('#cba6f7', '#000000', 0.14));
  });

  it('keeps insetSurfaceColor distinct from palette.surface on preset, crisp-light, and flat dark palettes', () => {
    const oklchDeltaL = (a: string, b: string): number =>
      Math.abs(rgbToOklch(parseCssColor(a)!).L - rgbToOklch(parseCssColor(b)!).L);

    // Presets with distinct `surfaceAlt` reuse `surfaceAlt` directly.
    expect(insetSurfaceColor(warmPaper)).toBe(warmPaper.surfaceAlt);
    expect(insetSurfaceColor(mocha)).toBe(mocha.surfaceAlt);

    // Near-white generated crisp-light palette (`#f6fafa` on `#ffffff`, delta L ~0.016) steps clearly off white.
    const crispLight = {
      ...warmPaper,
      background: '#eff5f6',
      surface: '#ffffff',
      surfaceAlt: '#f6fafa',
      text: '#192829',
    };
    const lightInset = insetSurfaceColor(crispLight);
    expect(lightInset).not.toBe(crispLight.surface);
    expect(lightInset).not.toBe(crispLight.surfaceAlt);
    expect(oklchDeltaL(crispLight.surface, lightInset)).toBeGreaterThanOrEqual(
      MIN_INSET_SURFACE_DELTA_L,
    );

    // Flat dark custom palette (`surface === surfaceAlt`) steps visibly lighter toward text.
    const flatDark = { ...mocha, surface: '#1c1c1e', surfaceAlt: '#1c1c1e' };
    const darkInset = insetSurfaceColor(flatDark);
    expect(darkInset).not.toBe(flatDark.surface);
    expect(oklchDeltaL(flatDark.surface, darkInset)).toBeGreaterThanOrEqual(
      MIN_INSET_SURFACE_DELTA_L,
    );
  });

  it('enforces shared neutral-surface polarity policy across light, dark, and unconfirmed hosts', () => {
    const black = parseCssColor('#000000')!;
    const darkChrome = parseCssColor('#18191a')!;
    const white = parseCssColor('#ffffff')!;
    const translucentHover = parseCssColor('rgba(0, 0, 0, 0.08)')!;

    // Confirmed light host + light theme: dark surfaces are preserved islands, never polarity leaks.
    expect(isPreservedLightHostDarkSurface(black, 'light', 'light')).toBe(true);
    expect(isPreservedLightHostDarkSurface(darkChrome, 'light', 'light')).toBe(true);
    expect(isPreservedLightHostDarkSurface(white, 'light', 'light')).toBe(false);
    expect(isOppositePolaritySurfaceLeak(black, 'light', 'light')).toBe(false);
    expect(isOppositePolaritySurfaceLeak(darkChrome, 'light', 'light')).toBe(false);
    expect(mapHostNeutralToPalette(black, 'light', 'background', warmPaper)).toBeNull();
    // Translucent dark hover washes (`a < 0.35`) still map cleanly onto subtle foreground ink.
    expect(mapHostNeutralToPalette(translucentHover, 'light', 'background', warmPaper)).toBe(
      hexWithAlpha(warmPaper.text, 0.08),
    );

    // Dark host or unconfirmed host + light theme: dark surfaces ARE leaks.
    expect(isPreservedLightHostDarkSurface(black, 'dark', 'light')).toBe(false);
    expect(isPreservedLightHostDarkSurface(black, undefined, 'light')).toBe(false);
    expect(isOppositePolaritySurfaceLeak(black, 'dark', 'light')).toBe(true);
    expect(isOppositePolaritySurfaceLeak(darkChrome, undefined, 'light')).toBe(true);
    expect(mapHostNeutralToPalette(black, 'dark', 'background', warmPaper)).toBe(
      warmPaper.background,
    );

    // Light host, dark host, or unconfirmed host + dark theme: stray white surfaces ARE leaks;
    // dark surfaces are never leaks.
    expect(isPreservedLightHostDarkSurface(black, 'light', 'dark')).toBe(false);
    expect(isOppositePolaritySurfaceLeak(white, 'light', 'dark')).toBe(true);
    expect(isOppositePolaritySurfaceLeak(white, 'dark', 'dark')).toBe(true);
    expect(isOppositePolaritySurfaceLeak(white, undefined, 'dark')).toBe(true);
    expect(isOppositePolaritySurfaceLeak(black, 'dark', 'dark')).toBe(false);
    expect(isOppositePolaritySurfaceLeak(black, 'light', 'dark')).toBe(false);
  });
});
