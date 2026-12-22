import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MaterialSpec } from '../theme-engine/types';
import type { BackdropInstance } from './backdrops';
import type { SceneSpec } from './renderers/scene-host';
import type { FrameStepper } from './testing';
import { CLICK_FX_Z_INDEX, compileEmitterGroups, EMITTER_PRESETS } from '../theme-engine/emitters';
import { compileMaterialCss } from '../theme-engine/materials';
import {
  contrastRatio,
  findActiveLiveTheme,
  findThemePreset,
  liveThemeToDocument,
  parseThemeDocument,
  resolveTheme,
  serializeThemeDocument,
} from '../theming';
import { isOppositePolarityNeutral, parseCssColor, SNOW_TINT } from '../theming/color';
import {
  LAMPS_OUT_EVENING,
  LAMPS_OUT_SMALL_HOURS,
  lampsOutShare,
  SLEIGH_GAP_CHRISTMAS_EVE,
  SLEIGH_GAP_ORDINARY,
  sleighGapSeconds,
} from './calendar';
import {
  BACKDROP_OPTIONS,
  BACKDROP_PARAM_SPECS,
  BACKDROP_REGISTRY,
  CLICK_EFFECT_OPTIONS,
  compileSurfaceFinishCss,
  compileUiSurfaceCss,
  createEffectsLayerController,
  DEFAULT_THEME_EFFECTS,
  LIVE_THEMES,
  readThemeEffectsConfig,
  SURFACE_FINISH_OPTIONS,
} from './index';
import { LIGHT_PATTERNS } from './param-specs';
import { createForegroundLayer, FOREGROUND_OWN_VALUE } from './renderers/foreground';
import { FROST_SIZE, paintFrost } from './renderers/frost';
import { rgbCss } from './renderers/palette';
import { POINTER_FPS_HOLD_MS, SETTLE_MS } from './renderers/scene-host';
import {
  CAR_SECONDS,
  CLOSE_FLAKES,
  FIRST_CAR,
  FIRST_TRAIN,
  FROST_CORNERS,
  PARALLAX,
  SNOWY_LANE_SCENE,
} from './renderers/snowy-lane';
import { HOUSE_KINDS, HOUSE_WIDTHS, paintHouse } from './renderers/snowy-lane-houses';
import { createPainter, LIGHT_STYLES } from './renderers/snowy-lane-kit';
import { hazeLook, resolveLaneLook } from './renderers/snowy-lane-look';
import { PLANE_BLEED, paintVillage, releaseVillage } from './renderers/snowy-lane-village';
import {
  BULB_COLORS,
  BULB_TONES,
  bulbColor,
  bulbCss,
  bulbGlow,
  CHASE_RATE,
  lightStep,
  TWINKLE_RATE,
} from './renderers/string-lights';
import {
  countCalls,
  FRAME_STEP_MS,
  installCanvasRecorder,
  installFrameStepper,
  layersOf,
  luminance,
  recordingContext,
  sceneHarness,
  scenePalette,
} from './testing';

const christmasEve = LIVE_THEMES.find((vibe) => vibe.id === 'christmas-eve')!;
const christmasPreset = findThemePreset('christmas-eve')!;
const warmPaper = findThemePreset('warm-paper')!.palette;

/** Frames the stepper needs to move a scene's clocks on by `seconds`. */
const framesFor = (seconds: number): number => Math.ceil((seconds * 1000) / FRAME_STEP_MS);

const foregroundHost = (): HTMLElement | null =>
  document.querySelector<HTMLElement>(`[data-feed-sanity="${FOREGROUND_OWN_VALUE}"]`);

describe('The calendar and the clock', () => {
  it('brings the sleigh every few minutes most of the year and almost constantly on Christmas Eve', () => {
    expect(sleighGapSeconds(new Date(2026, 6, 4))).toBe(SLEIGH_GAP_ORDINARY);
    expect(sleighGapSeconds(new Date(2026, 10, 30))).toBe(SLEIGH_GAP_ORDINARY);
    expect(sleighGapSeconds(new Date(2026, 11, 24))).toBe(SLEIGH_GAP_CHRISTMAS_EVE);
    expect(sleighGapSeconds(new Date(2026, 11, 25))).toBeLessThan(SLEIGH_GAP_ORDINARY / 2);
    // After the 25th the sky goes back to normal.
    expect(sleighGapSeconds(new Date(2026, 11, 26))).toBe(SLEIGH_GAP_ORDINARY);
    expect(sleighGapSeconds(new Date(2026, 11, 31))).toBe(SLEIGH_GAP_ORDINARY);

    // Through December each day brings them a little more often than the last.
    let previous = SLEIGH_GAP_ORDINARY;
    for (let day = 1; day <= 24; day++) {
      const gap = sleighGapSeconds(new Date(2026, 11, day));
      expect(gap, `December ${day}`).toBeLessThan(previous);
      previous = gap;
    }
  });

  it('has the street go to bed as the night goes on, and never all of it', () => {
    const at = (hour: number, minute = 0): number =>
      lampsOutShare(new Date(2026, 11, 24, hour, minute));
    expect(at(18)).toBe(LAMPS_OUT_EVENING);
    expect(at(20)).toBeLessThan(0.15);
    // People turn in from about ten, a few at a time.
    expect(at(23)).toBeGreaterThan(at(22));
    expect(at(0, 30)).toBeGreaterThan(at(23));
    expect(at(3)).toBe(LAMPS_OUT_SMALL_HOURS);
    // Midnight is not a jump.
    expect(at(23, 59)).toBeCloseTo(at(0), 1);
    // And they are up again by breakfast.
    expect(at(7, 30)).toBeLessThan(at(5) / 1.5);
    for (let hour = 0; hour < 24; hour++) {
      expect(at(hour), `${hour}:00`).toBeGreaterThanOrEqual(LAMPS_OUT_EVENING);
      expect(at(hour), `${hour}:00`).toBeLessThanOrEqual(LAMPS_OUT_SMALL_HOURS);
    }
    expect(LAMPS_OUT_SMALL_HOURS).toBeLessThan(0.7);
  });
});

describe('String light blink patterns', () => {
  it('blinks in the patterns a controller box offered', () => {
    const bulbs = Array.from({ length: 200 }, (_, index) => index);
    expect(bulbs.every((i) => bulbGlow('steady', i, i % BULB_TONES, 3) === 1)).toBe(true);
    expect(bulbs.every((i) => bulbGlow('off', i, i % BULB_TONES, 3) === 0)).toBe(true);

    // Chase: two lit, two dark, and the whole pattern moves one bulb along each step.
    const oneStep = 1 / CHASE_RATE + 0.001;
    const chaseAt = (time: number, kick = 0): number[] =>
      bulbs.slice(0, 8).map((i) => bulbGlow('chase', i, i % BULB_TONES, time, kick));
    expect(chaseAt(0).filter((glow) => glow === 1)).toHaveLength(4);
    expect(chaseAt(0.01)).toEqual(chaseAt(0));
    expect(chaseAt(oneStep)).not.toEqual(chaseAt(0));
    expect(chaseAt(0, 4)).toEqual(chaseAt(0));
    // A typed character steps it along just as a tick of the clock does.
    expect(chaseAt(0, 1)).toEqual(chaseAt(oneStep));
    expect(lightStep('chase', 1)).toBe(Math.floor(CHASE_RATE));

    // Twinkle: most bulbs burn, a changing few are dark.
    const dark = (time: number): number[] =>
      bulbs.filter((i) => bulbGlow('twinkle', i, i % BULB_TONES, time) < 1);
    expect(dark(0).length).toBeGreaterThan(bulbs.length * 0.08);
    expect(dark(0).length).toBeLessThan(bulbs.length * 0.3);
    expect(dark(1)).not.toEqual(dark(0));
    expect(dark(0.1)).toEqual(dark(0));
    expect(lightStep('twinkle', 1)).toBe(Math.floor(TWINKLE_RATE));

    // Fade: each colour swells and dims in turn, and never goes fully out.
    for (let time = 0; time < 14; time += 0.25) {
      for (let tone = 0; tone < BULB_TONES; tone++) {
        const glow = bulbGlow('fade', tone, tone, time);
        expect(glow).toBeGreaterThan(0.1);
        expect(glow).toBeLessThanOrEqual(1);
        expect(Math.abs(glow - bulbGlow('fade', tone, tone, time + 0.05))).toBeLessThan(0.05);
      }
    }
    expect(bulbGlow('fade', 0, 0, 2)).not.toBeCloseTo(bulbGlow('fade', 0, 2, 2), 2);
    expect(LIGHT_PATTERNS).toEqual(['twinkle', 'chase', 'fade', 'steady', 'off']);
  });

  it('shows a bulb as dark glass unlit and hot and pale when lit', () => {
    for (let tone = 0; tone < BULB_TONES; tone++) {
      const unlit = luminance(bulbColor(tone, 0));
      const half = luminance(bulbColor(tone, 0.5));
      const lit = luminance(bulbColor(tone, 1));
      expect(unlit).toBeLessThan(half);
      expect(half).toBeLessThan(lit);
      expect(bulbColor(tone, 0.5)).toEqual(BULB_COLORS[tone]);
      // The ready-made colour strings follow the same curve, and clamp past either end.
      expect(bulbCss(tone, 0)).not.toBe(bulbCss(tone, 1));
      expect(bulbCss(tone, -3)).toBe(bulbCss(tone, 0));
      expect(bulbCss(tone, 9)).toBe(bulbCss(tone, 1));
    }
  });
});

describe('Snowy Lane artwork', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('turns a dark palette into a lit night and a light one into a snowy morning', () => {
    const night = resolveLaneLook(scenePalette(christmasPreset.palette));
    const native = resolveLaneLook(scenePalette(null));
    const morning = resolveLaneLook(scenePalette(warmPaper, 'light'));
    expect(night.light).toBe(false);
    expect(morning.light).toBe(true);
    expect(luminance(night.skyTop)).toBeLessThan(30);
    expect(luminance(night.skyTop)).toBeLessThan(luminance(night.skyLow));
    expect(luminance(night.snow)).toBeGreaterThan(luminance(night.skyLow) + 80);
    // Lit windows are the brightest thing on the street at night, and a dark pane the dimmest.
    expect(luminance(night.window)).toBeGreaterThan(luminance(night.snow));
    expect(luminance(night.glass)).toBeLessThan(luminance(night.walls[0]) + 10);
    // A light page gets a pale sky, so text over the open gutters stays readable.
    expect(luminance(morning.skyTop)).toBeGreaterThan(190);
    expect(luminance(morning.snow)).toBe(255);
    // Flakes are white at night and a cold grey-blue by day, where white would vanish.
    expect(night.flake).toEqual([255, 255, 255]);
    expect(luminance(morning.flake)).toBeLessThan(190);
    // The theme tints the sky and colours the doors; the site's own palette is left to the scene.
    expect(night.skyTop).not.toEqual(native.skyTop);
    expect(night.door).not.toEqual(native.door);
    expect(night.key).not.toBe(morning.key);
    expect(resolveLaneLook(scenePalette(christmasPreset.palette)).key).toBe(night.key);

    // Further off, everything solid drifts toward the sky while the lights keep their colour.
    const far = hazeLook(night, 0.5);
    expect(hazeLook(night, 0)).toBe(night);
    expect(luminance(far.roof)).toBeGreaterThan(luminance(night.roof));
    expect(luminance(far.snow)).toBeLessThan(luminance(night.snow));
    expect(far.walls[0]).not.toEqual(night.walls[0]);
    expect(far.window).toEqual(night.window);
    expect(far.warm).toEqual(night.warm);
    expect(far.key).toBe(night.key);
  });

  it('builds every kind of house from the same parts, either way round', () => {
    const look = resolveLaneLook(scenePalette(christmasPreset.palette));
    const build = (
      kind: (typeof HOUSE_KINDS)[number],
      lights: (typeof LIGHT_STYLES)[number],
      flip: boolean,
      lit = true,
    ) => {
      const p = createPainter(
        recordingContext(() => undefined),
        look,
        7,
        lit,
      );
      paintHouse(p, kind, 500, 600, 1, {
        wall: look.walls[1],
        lights,
        dark: 0,
        flip,
        wreaths: true,
      });
      return p;
    };
    for (const kind of HOUSE_KINDS) {
      for (const flip of [false, true]) {
        const p = build(kind, 'colour', flip);
        // One chimney with a fire under it, lamps on in the windows, bulbs along the roof.
        expect(p.chimneys, kind).toHaveLength(1);
        expect(p.chimneys[0]!.y, kind).toBeLessThan(600 - 60);
        expect(p.bulbs.length, kind).toBeGreaterThan(0);
        // Nothing strays past the house's own width, give or take its eaves.
        const reach = HOUSE_WIDTHS[kind] / 2 + 14;
        for (const [index, bulb] of p.bulbs.entries()) {
          expect(Math.abs(bulb.x - 500), kind).toBeLessThanOrEqual(reach);
          expect(bulb.y, kind).toBeLessThanOrEqual(600 + 4);
          expect(bulb.tone).toBe(index % BULB_TONES);
          expect(bulb.index).toBe(index);
        }
        for (const pane of [...p.windows, ...p.screens]) {
          expect(pane.x, kind).toBeGreaterThan(500 - reach);
          expect(pane.x + pane.w, kind).toBeLessThan(500 + reach);
        }
      }
      // Warm strings and icicle lights burn steadily, so they are painted and never animated.
      for (const lights of ['warm', 'icicle', 'none'] as const) {
        expect(build(kind, lights, false).bulbs, `${kind} ${lights}`).toHaveLength(0);
      }
      // Unplugged, the same house stands there with no bulbs on it.
      const plugged = build(kind, 'colour', false);
      const unplugged = build(kind, 'colour', false, false);
      expect(unplugged.bulbs, kind).toHaveLength(0);
      expect(unplugged.windows, kind).toEqual(plugged.windows);
      expect(unplugged.chimneys, kind).toEqual(plugged.chimneys);
    }
    expect(LIGHT_STYLES).toEqual(['colour', 'warm', 'icicle', 'none']);
  });

  it('paints the lane in depth and reports where its moving parts go', () => {
    const recorder = installCanvasRecorder();
    const look = resolveLaneLook(scenePalette(christmasPreset.palette));
    const village = paintVillage(document, look, 1440, 900, 1)!;
    expect(village).not.toBeNull();
    expect(recorder.calls.length).toBeGreaterThan(0);
    expect(village.unit).toBe(1);
    expect([village.width, village.height]).toEqual([1440, 900]);

    // Three planes in front of the sky, each nearer, bigger and moving further than the last.
    const [hill, street, near] = village.planes;
    expect(hill.depth).toBeLessThan(street.depth);
    expect(street.depth).toBeLessThan(near.depth);
    expect(near.depth).toBe(1);
    expect(hill.scale).toBeLessThan(street.scale);
    expect(street.scale).toBeLessThan(near.scale);
    expect(near.scale).toBe(1);
    for (const plane of village.planes) {
      // Each layer carries spare width either side for parallax, and starts on a whole pixel.
      expect(plane.left).toBe(-PLANE_BLEED);
      expect(plane.width).toBe(1440 + PLANE_BLEED * 2);
      expect(plane.layer.canvas.width).toBe(plane.width);
      expect(plane.layer.canvas.height).toBe(plane.height);
      expect(Number.isInteger(plane.top)).toBe(true);
      expect(plane.top + plane.height).toBeLessThanOrEqual(900);
      expect(plane.bulbs.length).toBeGreaterThan(0);
      expect(plane.chimneys.length).toBeGreaterThan(0);
      expect(plane.windows.length).toBeGreaterThan(0);
      // Only what can be seen is handed over, grouped by colour, each with its place on its string.
      let lastTone = 0;
      for (const bulb of plane.bulbs) {
        expect(bulb.x).toBeGreaterThanOrEqual(plane.left);
        expect(bulb.x).toBeLessThanOrEqual(plane.left + plane.width);
        expect(bulb.y).toBeGreaterThan(plane.top);
        expect(bulb.y).toBeLessThan(900);
        expect(bulb.tone).toBeGreaterThanOrEqual(lastTone);
        expect(bulb.tone).toBeLessThan(BULB_TONES);
        expect(bulb.size).toBeGreaterThan(0);
        lastTone = bulb.tone;
      }
      expect(new Set(plane.bulbs.map((bulb) => bulb.index)).size).toBe(plane.bulbs.length);
    }
    // The sky stops where the hillside takes over, and the planes cover everything below it.
    expect(village.back.canvas.height).toBe(village.backHeight);
    expect(village.backHeight).toBeGreaterThan(hill.top);
    expect(village.backHeight).toBeLessThan(hill.top + hill.height);
    expect(street.top).toBeLessThan(hill.top + hill.height);
    expect(near.top).toBeLessThan(street.top + street.height);
    expect(near.top + near.height).toBe(900);

    // The two big houses and the lit fir stand in the side gutters, and carry the big bulbs.
    const inGutter = (x: number): boolean => x < 1440 * 0.27 || x > 1440 * 0.73;
    const big = near.bulbs.filter((bulb) => bulb.size > 1.2);
    expect(big.length).toBeGreaterThan(0);
    expect(big.every((bulb) => inGutter(bulb.x))).toBe(true);
    // Somebody walks past a front room on each side, and the manor has a television on upstairs.
    expect(near.passers.some((pane) => pane.x < 1440 * 0.27)).toBe(true);
    expect(near.passers.some((pane) => pane.x > 1440 * 0.73)).toBe(true);
    expect(near.screens.some((screen) => screen.x < 1440 * 0.27)).toBe(true);

    // The moon hangs low on the left. The railway runs along the ridge below it, the road
    // along the bottom of the view, and the water tower's light is up on the hill to the right.
    expect(village.moon.x).toBeLessThan(1440 * 0.3);
    expect(village.moon.y).toBeLessThan(900 * 0.5);
    for (const x of [0, 720, 1440]) {
      expect(village.rail(x)).toBeGreaterThan(village.moon.y + village.moon.r);
      expect(village.rail(x)).toBeLessThan(village.backHeight);
    }
    expect(village.road).toBeGreaterThan(near.top);
    expect(village.road).toBeLessThan(900);
    expect(village.stars.length).toBeGreaterThan(0);
    expect(hill.beacons).toHaveLength(1);
    expect(hill.beacons[0]!.x).toBeGreaterThan(1440 * 0.8);
    // Cars to send down the road, and the light of their headlamps.
    expect(village.cars.length).toBeGreaterThan(1);
    expect(village.beam).not.toBeNull();

    // Unplugging the lights takes every bulb away and leaves each house where it was.
    const unplugged = paintVillage(document, look, 1440, 900, 1, false)!;
    for (const [index, plane] of unplugged.planes.entries()) {
      expect(plane.bulbs).toHaveLength(0);
      expect(plane.chimneys).toEqual(village.planes[index]!.chimneys);
      expect(plane.windows).toEqual(village.planes[index]!.windows);
    }

    // A phone-width viewport shrinks everything rather than dropping the houses.
    const small = paintVillage(document, look, 400, 700, 1)!;
    expect(small.unit).toBe(0.5);
    expect(small.planes[2].bulbs.some((bulb) => bulb.size > 1.2)).toBe(true);
    // A wide window has room for more of the street.
    const wide = paintVillage(document, look, 2560, 1440, 1)!;
    expect(wide.unit).toBe(1.3);
    expect(wide.planes[1].chimneys.length).toBeGreaterThan(street.chimneys.length);
    expect(wide.planes[2].chimneys.length).toBeGreaterThan(near.chimneys.length);

    // A snowy morning has the same street, with no stars over it and no beams on the road.
    const morning = paintVillage(
      document,
      resolveLaneLook(scenePalette(warmPaper, 'light')),
      1440,
      900,
      1,
    )!;
    expect(morning.stars).toHaveLength(0);
    expect(morning.beam).toBeNull();
    expect(morning.planes[2].chimneys).toEqual(near.chimneys);

    releaseVillage(village);
    expect(village.back.canvas.width).toBe(0);
    expect(village.planes.every((plane) => plane.layer.canvas.width === 0)).toBe(true);
    expect(village.cars.every((sprite) => sprite.canvas.width === 0)).toBe(true);
    releaseVillage(null);
  });

  it('grows frost out of whichever corner it is asked for', () => {
    const transforms: Array<readonly [string, unknown, unknown]> = [];
    const calls: string[] = [];
    const g = recordingContext((name, args) => {
      calls.push(name);
      if (name === 'translate' || name === 'scale') {
        transforms.push([name, args[0], args[1]]);
      }
    });

    paintFrost(g, [255, 255, 255], 7, false, false, false);
    expect(transforms).toEqual([
      ['translate', 0, 0],
      ['scale', 1, 1],
    ]);
    // Feathers: far more barbs than stems.
    expect(countCalls(calls, 'lineTo')).toBeGreaterThan(300);

    transforms.length = 0;
    paintFrost(g, [255, 255, 255], 7, false, true, true);
    expect(transforms).toEqual([
      ['translate', FROST_SIZE, FROST_SIZE],
      ['scale', -1, -1],
    ]);
    expect(countCalls(calls, 'save')).toBe(countCalls(calls, 'restore'));
  });
});

describe('Foreground decoration layer', () => {
  afterEach(() => {
    foregroundHost()?.remove();
    vi.restoreAllMocks();
  });

  it('stays inside the element it is given, for a scene shown in one part of the window', () => {
    installCanvasRecorder();
    const pane = document.body.appendChild(document.createElement('div'));
    const layer = createForegroundLayer(document, pane);
    layer.addCanvas('top:0;left:0');
    expect(foregroundHost()?.parentElement).toBe(pane);
    expect(foregroundHost()?.style.position).toBe('absolute');
    // Preact may rebuild the pane's children: the layer goes back where it was.
    pane.replaceChildren();
    layer.tend();
    expect(foregroundHost()?.parentElement).toBe(pane);
    layer.destroy();
    pane.remove();
  });

  it('is only in the page while it holds something, and never takes a click', () => {
    installCanvasRecorder();
    const layer = createForegroundLayer(document);
    expect(foregroundHost()).toBeNull();

    const strip = layer.addCanvas('top:0;left:0')!;
    const host = foregroundHost()!;
    expect(host.parentElement).toBe(document.documentElement);
    expect(host.getAttribute('aria-hidden')).toBe('true');
    expect(host.style.pointerEvents).toBe('none');
    expect(host.style.position).toBe('fixed');
    expect(host.style.opacity).toBe('1');
    // Above anything the page draws, below the click effects and Feed Sanity's own popups.
    expect(Number(host.style.zIndex)).toBeGreaterThan(2_000_000_000);
    expect(Number(host.style.zIndex)).toBeLessThan(CLICK_FX_Z_INDEX);
    // Decorations live in a shadow root, out of sight of the page's own queries.
    expect(host.shadowRoot?.querySelectorAll('canvas')).toHaveLength(1);
    expect(document.querySelectorAll('canvas')).toHaveLength(0);

    expect(strip.resize(800, 60, 2)).toBe(true);
    expect(strip.canvas.width).toBe(1600);
    expect(strip.canvas.style.width).toBe('800px');
    expect(strip.resize(800, 60, 2)).toBe(false);
    expect(strip.resize(801, 60, 2)).toBe(true);

    // A second decoration shares the layer, and taking it away leaves the first in place.
    const flake = document.createElement('span');
    layer.add(flake);
    expect(host.shadowRoot?.contains(flake)).toBe(true);
    layer.remove(flake);
    expect(foregroundHost()).toBe(host);

    // If the page drops the layer, it goes back with its decorations intact.
    host.remove();
    expect(foregroundHost()).toBeNull();
    layer.tend();
    expect(foregroundHost()).toBe(host);
    expect(host.shadowRoot?.querySelectorAll('canvas')).toHaveLength(1);

    // Retiring fades it for good; the last decoration takes the layer with it.
    layer.retire();
    expect(host.style.opacity).toBe('0');
    strip.release();
    expect(strip.canvas.width).toBe(0);
    expect(foregroundHost()).toBeNull();
    layer.destroy();
  });
});

describe('Scene host settling', () => {
  /** A scene that paints nothing and notes whether each frame it was handed read as settled. */
  const seen: boolean[] = [];
  const spec: SceneSpec = {
    factories: [() => ({ kind: 'canvas2d', render: (frame) => seen.push(frame.settled) })],
    cssFallback: () => '',
    fps: 30,
  };
  const harness = sceneHarness(spec, 'snowy-lane', 'dark');
  afterEach(() => {
    harness.cleanup();
    vi.useRealTimers();
    seen.length = 0;
  });

  it('tells a scene when its colours have stopped changing, and paints once more if it is paused', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    installCanvasRecorder();
    const frames = installFrameStepper({ ownClock: true });
    const palette = christmasPreset.palette;
    const scene = harness.mount({}, palette);
    frames.run(2);
    // Nothing has changed since it was mounted.
    expect(seen.every(Boolean)).toBe(true);

    // A colour being picked: unsettled at every step, and for a moment after the last.
    seen.length = 0;
    for (const accent of ['#2f9e62', '#2f9e70']) {
      scene.update(harness.context({}, { ...palette, accent }));
      frames.run(2);
    }
    expect(seen.some(Boolean)).toBe(false);
    frames.run(framesFor(SETTLE_MS / 1000) + 1);
    expect(seen.at(-1)).toBe(true);
    // The same colours sent again are no change.
    seen.length = 0;
    scene.update(harness.context({}, { ...palette, accent: '#2f9e70' }));
    expect(seen).toEqual([true]);

    // Paused, there is no later frame to see it settle, so the host paints one when it does.
    seen.length = 0;
    scene.update(harness.context({ paused: true }, { ...palette, accent: '#aa3344' }));
    expect(seen).toEqual([false]);
    vi.advanceTimersByTime(SETTLE_MS);
    expect(seen).toEqual([false, true]);
    vi.advanceTimersByTime(SETTLE_MS * 4);
    expect(seen).toEqual([false, true]);
  });

  it('counts a window being resized as unsettled, but not the size a scene starts at', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    // With no ResizeObserver the host listens for the window's own resize event.
    vi.stubGlobal('ResizeObserver', undefined);
    installCanvasRecorder();
    installFrameStepper({ ownClock: true });
    const view = document.defaultView!;
    const width = view.innerWidth;
    try {
      harness.mount({ paused: true });
      expect(seen.every(Boolean)).toBe(true);
      seen.length = 0;
      view.innerWidth = width + 120;
      view.dispatchEvent(new Event('resize'));
      expect(seen).toEqual([false]);
      vi.advanceTimersByTime(SETTLE_MS);
      expect(seen).toEqual([false, true]);
    } finally {
      view.innerWidth = width;
    }
  });
});

describe('Scene host frame rate', () => {
  /** One frame of a 60Hz display. */
  const DISPLAY_MS = 17;
  let painted = 0;
  const capped = (extra: Partial<SceneSpec> = {}): SceneSpec => ({
    factories: [
      () => ({
        kind: 'canvas2d',
        render: () => {
          painted += 1;
        },
      }),
    ],
    cssFallback: () => '',
    fps: 30,
    ...extra,
  });
  const smooth = sceneHarness(capped({ pointerFps: 60 }), 'snowy-lane', 'dark');
  const plain = sceneHarness(capped(), 'snowy-lane', 'dark');
  afterEach(() => {
    smooth.cleanup();
    plain.cleanup();
  });

  /** Frames painted over the next `count` frames of the display. */
  const paintedIn = (frames: FrameStepper, count: number): number => {
    painted = 0;
    frames.run(count);
    return painted;
  };
  const moveTo = (clientX: number): void => {
    document.dispatchEvent(new PointerEvent('pointermove', { clientX, clientY: 300 }));
  };

  it('draws a scene more often while the pointer is moving it, and for a moment after', () => {
    installCanvasRecorder();
    const frames = installFrameStepper({ stepMs: DISPLAY_MS });
    smooth.mount({});
    frames.run(4);
    // Capped at 30, it is drawn on every other frame of the display.
    expect(paintedIn(frames, 20)).toBe(10);

    // A pointer arriving slides the scene to meet it, and from then on every frame is drawn,
    // bar the one it takes to notice.
    moveTo(100);
    expect(paintedIn(frames, 20)).toBeGreaterThanOrEqual(19);
    moveTo(700);
    expect(paintedIn(frames, 20)).toBe(20);
    // It carries on while the scene glides to where the pointer stopped...
    expect(paintedIn(frames, 20)).toBe(20);
    // ...and goes back to its own pace once that has settled and the hold has run out.
    frames.run(Math.ceil((3000 + POINTER_FPS_HOLD_MS) / DISPLAY_MS));
    expect(paintedIn(frames, 20)).toBe(10);
  });

  it('keeps a scene that asks for no more to its cap', () => {
    installCanvasRecorder();
    const frames = installFrameStepper({ stepMs: DISPLAY_MS });
    plain.mount({});
    frames.run(4);
    moveTo(100);
    expect(paintedIn(frames, 20)).toBe(10);
    moveTo(700);
    expect(paintedIn(frames, 20)).toBe(10);
  });
});

describe('Snowy Lane scene', () => {
  const harness = sceneHarness(SNOWY_LANE_SCENE, 'snowy-lane', 'dark');
  afterEach(() => {
    harness.cleanup();
    vi.useRealTimers();
  });

  const decorations = () => {
    const root = foregroundHost()?.shadowRoot;
    return {
      canvases: root?.querySelectorAll('canvas').length ?? 0,
      flakes: root?.querySelectorAll('span').length ?? 0,
    };
  };
  /** The lane with nothing moving in it but what a test switches on. */
  const quiet = {
    lights: 'steady',
    life: false,
    sleigh: false,
    closeSnow: false,
    frost: false,
    snowfall: 0,
  } as const;
  /** With the lights unplugged too, nothing is drawn additively except headlamps. */
  const dark = { ...quiet, lights: 'off' } as const;
  /** Calls made on canvases that are not on screen, which is where the lane is painted. */
  const offscreenCalls = (recorder: ReturnType<typeof installCanvasRecorder>): number =>
    recorder.calls.length - recorder.main.length - recorder.shadow.length;

  it('blits the sky and three planes behind the page, and keeps the top of the screen clear', () => {
    const recorder = installCanvasRecorder();
    const frames = installFrameStepper();
    harness.mount();
    expect(harness.container?.querySelector('canvas')?.dataset.fsRenderer).toBe('canvas2d');
    expect(recorder.main).not.toContain('clearRect');

    // In front of the page: frost in the two bottom corners and a few flakes. Nothing along the top.
    expect(decorations()).toEqual({ canvases: FROST_CORNERS, flakes: CLOSE_FLAKES });
    const corners = [...(foregroundHost()?.shadowRoot?.querySelectorAll('canvas') ?? [])];
    for (const corner of corners) {
      expect(corner.style.cssText).toMatch(/bottom:\s*0/);
      expect(corner.style.cssText).not.toMatch(/(^|;)\s*top:/);
      expect(corner.width).toBe(FROST_SIZE);
    }
    // Each frame starts with one copy of the sky, which replaces the frame before it, and
    // goes on to the three planes and whatever moves on them.
    recorder.blits.length = 0;
    frames.run(1);
    expect(recorder.blits[0]).toBe('copy');
    expect(countCalls(recorder.blits, 'copy')).toBe(1);
    expect(countCalls(recorder.blits, 'source-over')).toBeGreaterThan(3);
    expect(frames.pending).toBe(1);
  });

  it('switches the lights on house by house, then leaves a steady street alone', () => {
    const recorder = installCanvasRecorder();
    const frames = installFrameStepper();
    harness.mount({ backdropParams: quiet });
    // A lit bulb's halo is the only thing drawn additively on a quiet street.
    const haloes = (): number => {
      recorder.blits.length = 0;
      frames.run(1);
      return countCalls(recorder.blits, 'lighter');
    };
    const lit = [haloes()];
    for (let second = 0; second < 6; second += 0.5) {
      frames.run(framesFor(0.5));
      lit.push(haloes());
    }
    // None at first, then more and more, never fewer, until the whole street is on.
    expect(lit[0]).toBe(0);
    expect(lit.every((count, index) => index === 0 || count >= lit[index - 1]!)).toBe(true);
    expect(new Set(lit).size).toBeGreaterThan(3);
    expect(lit.at(-1)).toBeGreaterThan(0);
    expect(lit.at(-1)).toBe(lit.at(-2));
  });

  it('brightens the lights for a typed character and sends a flash through them from a click', () => {
    // A halo is drawn larger the brighter its bulb burns, so their sizes add up to the street's glow.
    let glow = 0;
    installCanvasRecorder((name, args, state) => {
      if (name === 'drawImage' && state.globalCompositeOperation === 'lighter') {
        glow += Number(args[3]);
      }
    });
    const frames = installFrameStepper();
    const scene = harness.mount({ backdropParams: quiet });
    const glowOver = (count: number): number => {
      glow = 0;
      frames.run(count);
      return glow / count;
    };
    frames.run(framesFor(4.5));
    const steady = glowOver(1);
    expect(steady).toBeGreaterThan(0);
    expect(glowOver(5)).toBeCloseTo(steady, 5);

    document.dispatchEvent(new Event('beforeinput', { bubbles: true }));
    expect(glowOver(1)).toBeGreaterThan(steady);
    frames.run(framesFor(0.5));
    expect(glowOver(1)).toBeCloseTo(steady, 5);

    scene.burst?.(0.5, 0.4);
    expect(glowOver(8)).toBeGreaterThan(steady);
    frames.run(framesFor(1.5));
    expect(glowOver(1)).toBeCloseTo(steady, 5);

    // Unplugged, there is nothing left to glow.
    scene.update(harness.context({ backdropParams: dark }));
    expect(glowOver(3)).toBe(0);
  });

  it('brings a car down the road and a train along the ridge while the street is alive', () => {
    const recorder = installCanvasRecorder();
    const frames = installFrameStepper();
    const scene = harness.mount({ backdropParams: { ...dark, life: true } });
    const lamps = (): number => {
      recorder.blits.length = 0;
      frames.run(1);
      return countCalls(recorder.blits, 'lighter');
    };
    expect(lamps()).toBe(0);
    // The first car, with its beam and its tail lamps, and then the road is empty again.
    frames.run(framesFor(FIRST_CAR + 1));
    expect(lamps()).toBeGreaterThan(0);
    frames.run(framesFor(CAR_SECONDS));
    expect(lamps()).toBe(0);
    // Then the train, with one lamp at the front.
    frames.run(framesFor(FIRST_TRAIN - FIRST_CAR - CAR_SECONDS));
    expect(lamps()).toBeGreaterThan(0);

    // With street life switched off it is gone at once, and nothing else sets out.
    scene.update(harness.context({ backdropParams: dark }));
    expect(lamps()).toBe(0);
    frames.run(framesFor(20));
    expect(lamps()).toBe(0);
  });

  it('has more of the street in bed the later the viewer is up', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const glass = rgbCss(resolveLaneLook(scenePalette(null)).glass);
    /** How many window panes the first frame paints over with dark glass. */
    const darkPanes = (hour: number): number => {
      vi.setSystemTime(new Date(2026, 11, 24, hour));
      let panes = 0;
      installCanvasRecorder((name, _args, state) => {
        if (name === 'fillRect' && state.fillStyle === glass) {
          panes += 1;
        }
      });
      installFrameStepper();
      const lane = { paused: true, backdropParams: { ...dark, life: true } };
      const scene = harness.mount(lane);
      panes = 0;
      scene.update(harness.context(lane));
      harness.cleanup();
      return panes;
    };
    const evening = darkPanes(19);
    const smallHours = darkPanes(3);
    expect(evening).toBeGreaterThan(0);
    expect(smallHours).toBeGreaterThan(evening * 2);
    // The same hour always finds the same windows dark.
    expect(darkPanes(19)).toBe(evening);

    // With street life switched off nobody is in to turn a lamp out, so a paused street that
    // had some dark shows every one of them lit.
    let panes = 0;
    installCanvasRecorder((name, _args, state) => {
      if (name === 'fillRect' && state.fillStyle === glass) {
        panes += 1;
      }
    });
    installFrameStepper();
    const lived = { paused: true, backdropParams: { ...dark, life: true } };
    const scene = harness.mount(lived);
    panes = 0;
    scene.update(harness.context(lived));
    expect(panes).toBe(evening);
    panes = 0;
    scene.update(harness.context({ paused: true, backdropParams: dark }));
    expect(panes).toBe(0);
  });

  it('carries the evening on when the lane is repainted for a new colour', () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(new Date(2026, 11, 24, 19));
    const palette = christmasPreset.palette;
    const glass = rgbCss(resolveLaneLook(scenePalette(palette)).glass);
    let panes = 0;
    const recorder = installCanvasRecorder((name, _args, state) => {
      if (name === 'fillRect' && state.fillStyle === glass) {
        panes += 1;
      }
    });
    const frames = installFrameStepper({ ownClock: true });
    const lane = { backdropParams: { ...dark, life: true } };
    const scene = harness.mount(lane, palette);
    const darkPanes = (): number => {
      panes = 0;
      frames.run(1);
      return panes;
    };
    const evening = darkPanes();
    expect(evening).toBeGreaterThan(0);

    // Hours later a new accent has the lane painted again. Starting the street off afresh
    // would put most of it to bed at a stroke; it keeps the lamps it had instead.
    vi.setSystemTime(new Date(2026, 11, 25, 3));
    const before = offscreenCalls(recorder);
    scene.update(harness.context(lane, { ...palette, accent: '#2f9e62' }));
    frames.run(framesFor(SETTLE_MS / 1000) + 2);
    expect(offscreenCalls(recorder)).toBeGreaterThan(before);
    expect(darkPanes()).toBe(evening);
  });

  it('slides each plane against the pointer, the near street furthest', () => {
    const shifts = new Set<number>();
    installCanvasRecorder((name, args) => {
      if (name === 'setTransform' && Number(args[4]) !== 0) {
        shifts.add(Number(Number(args[4]).toFixed(2)));
      }
    });
    const frames = installFrameStepper();
    harness.mount({ backdropParams: quiet });
    frames.run(5);
    expect([...shifts]).toEqual([]);

    // A pointer held at the right-hand edge pulls everything left: the hill least, the street most.
    document.dispatchEvent(
      new PointerEvent('pointermove', { clientX: window.innerWidth, clientY: 300 }),
    );
    frames.run(framesFor(6));
    shifts.clear();
    frames.run(1);
    const [nearShift, streetShift, hillShift] = [...shifts].sort((a, b) => a - b);
    expect(shifts.size).toBe(3);
    expect(nearShift).toBeCloseTo(-PARALLAX / 2, 1);
    expect(nearShift!).toBeLessThan(streetShift!);
    expect(streetShift!).toBeLessThan(hillShift!);
    expect(hillShift!).toBeLessThan(0);
    // No plane ever slides further than the spare width it carries.
    expect(PARALLAX / 2).toBeLessThan(PLANE_BLEED);
  });

  /**
   * Steps the scene a frame at a time and says where each flake of the near snow was drawn.
   * The near snow is the last thing a frame draws, all of it from one sprite.
   */
  const watchNearSnow = (): {
    readonly frames: FrameStepper;
    readonly nearSnow: () => Array<readonly [number, number]>;
  } => {
    let sprites: Array<readonly [unknown, number, number]> = [];
    installCanvasRecorder((name, args) => {
      if (name === 'drawImage' && args.length === 5) {
        const [sprite, x, y, size] = args as [unknown, number, number, number];
        sprites.push([sprite, x + size / 2, y + size / 2]);
      }
    });
    const frames = installFrameStepper();
    const nearSnow = (): Array<readonly [number, number]> => {
      sprites = [];
      frames.run(1);
      const sprite = sprites.at(-1)?.[0];
      const from = sprites.findLastIndex((drawn) => drawn[0] !== sprite) + 1;
      return sprites.slice(from).map(([, x, y]) => [x, y] as const);
    };
    return { frames, nearSnow };
  };
  const movePointerTo = (clientX: number, clientY: number): void => {
    document.dispatchEvent(new PointerEvent('pointermove', { clientX, clientY }));
  };
  const windless = { backdropParams: { ...quiet, snowfall: 1, wind: 0 } };

  it('blows the near snow aside around the pointer without throwing any flake across it', () => {
    const { frames, nearSnow } = watchNearSnow();

    // Follows one flake for 40 frames, with the pointer swept across it or kept out of the
    // window. The snow falls and sways the same way every time the scene is mounted, so the
    // two paths differ only by what the pointer did.
    const follow = (swept: boolean): { readonly path: number[]; readonly widest: number } => {
      const scene = harness.mount(windless);
      const [flake] = nearSnow()
        .map((at, index) => ({ at, index }))
        .filter(
          ({ at }) => at[0] > 200 && at[0] < window.innerWidth - 200 && at[1] > 100 && at[1] < 300,
        );
      expect(flake).toBeDefined();
      const { index } = flake!;
      // Bring the pointer in beside the flake, well clear of it, and let it be felt.
      if (swept) {
        movePointerTo(flake!.at[0] - 160, flake!.at[1] + 60);
      }
      frames.run(framesFor(1.5));

      // Now sweep it across the flake. The smoothed pointer passes right over where it hangs.
      let before = nearSnow();
      let widest = 0;
      const path: number[] = [];
      const rest = before[index]![0];
      for (let step = 0; step < 40; step++) {
        if (swept) {
          movePointerTo(rest - 160 + step * 10, before[index]![1] + 4);
        }
        const after = nearSnow();
        const strides = after.map(([x], i) => x - before[i]![0]);
        const wind = [...strides].sort((a, b) => a - b)[Math.floor(strides.length / 2)]!;
        widest = Math.max(widest, Math.abs(strides[index]! - wind));
        path.push(after[index]![0]);
        before = after;
      }
      scene.destroy();
      return { path, widest };
    };
    const alone = follow(false);
    const blown = follow(true);
    const pushed = Math.max(...blown.path.map((x, step) => Math.abs(x - alone.path[step]!)));
    // It was moved aside, a little at a time: thrown from one side of the pointer to the
    // other it would cover several times this in a single frame.
    expect(pushed).toBeGreaterThan(4);
    expect(blown.widest).toBeLessThan(12);
  });

  it('lets go of a flake it blew out of the bottom of the window before it falls in again', () => {
    const { nearSnow } = watchNearSnow();
    harness.mount(windless);
    const floor = window.innerHeight;

    // Rest the pointer on the bottom edge, under a flake with a long way still to fall.
    let before = nearSnow();
    const [flake] = before
      .map((at, index) => ({ at, index }))
      .filter(({ at }) => at[0] > 200 && at[0] < window.innerWidth - 200 && at[1] < floor - 250)
      .sort((a, b) => b.at[1] - a.at[1]);
    expect(flake).toBeDefined();
    const { index } = flake!;
    let reentry: number | undefined;
    for (let step = 0; step < framesFor(20) && reentry === undefined; step++) {
      movePointerTo(before[index]![0], floor - 10);
      const after = nearSnow();
      if (after[index]![1] < before[index]![1] - floor / 2) {
        reentry = after[index]![1];
      }
      before = after;
    }
    // Pushed down past the pointer on its way out, it starts again above the window rather
    // than appearing part of the way into it.
    expect(reentry).toBeLessThan(-10);
  });

  it('keeps the lane it has painted while its colours are being picked, and repaints when they settle', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const recorder = installCanvasRecorder();
    const frames = installFrameStepper({ ownClock: true });
    const palette = christmasPreset.palette;
    const painting = (run: () => void): number => {
      const before = offscreenCalls(recorder);
      run();
      return offscreenCalls(recorder) - before;
    };
    let scene: BackdropInstance | undefined;
    // What painting the lane once costs, to judge the rest against.
    const once = painting(() => {
      scene = harness.mount({ backdropParams: quiet }, palette);
    });
    expect(once).toBeGreaterThan(0);
    expect(painting(() => frames.run(5))).toBe(0);

    // Dragging a colour picker sends a new accent at every step, and none of them repaints it.
    const picking = painting(() => {
      for (const accent of ['#2f9e62', '#2f9e70', '#2f9e80']) {
        scene?.update(harness.context({ backdropParams: quiet }, { ...palette, accent }));
        frames.run(2);
      }
    });
    expect(picking).toBeLessThan(once / 4);
    // Once the colour has held still for a moment, the lane is painted with it, once.
    expect(painting(() => frames.run(framesFor(SETTLE_MS / 1000) + 1))).toBeGreaterThan(once / 2);
    expect(painting(() => frames.run(10))).toBe(0);

    // Paused, the old painting is kept too, and the new one made when the host says so.
    const held = painting(() => {
      scene?.update(
        harness.context({ backdropParams: quiet, paused: true }, { ...palette, accent: '#aa3344' }),
      );
    });
    expect(held).toBeLessThan(once / 4);
    expect(painting(() => vi.advanceTimersByTime(SETTLE_MS))).toBeGreaterThan(once / 2);

    // Unplugging the lights is one switch, not a drag, so that repaint does not wait.
    const unplug = painting(() => {
      scene?.update(
        harness.context({ backdropParams: dark, paused: true }, { ...palette, accent: '#aa3344' }),
      );
    });
    expect(unplug).toBeGreaterThan(once / 2);
  });

  it('draws the lane it has stretched to fit while the window is being resized', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    // With no ResizeObserver the host listens for the window's own resize event.
    vi.stubGlobal('ResizeObserver', undefined);
    const recorder = installCanvasRecorder();
    const frames = installFrameStepper({ ownClock: true });
    const view = document.defaultView!;
    const width = view.innerWidth;
    try {
      harness.mount({ backdropParams: quiet });
      frames.run(3);
      const before = offscreenCalls(recorder);
      recorder.blits.length = 0;
      view.innerWidth = width + 160;
      view.dispatchEvent(new Event('resize'));
      // Nothing is painted afresh: the sky and the three planes are drawn as they are.
      expect(offscreenCalls(recorder)).toBe(before);
      expect(recorder.blits).toEqual(['copy', 'source-over', 'source-over', 'source-over']);
      // When the window has held still, the lane is painted for its new size.
      frames.run(framesFor(SETTLE_MS / 1000) + 2);
      expect(offscreenCalls(recorder)).toBeGreaterThan(before);
      recorder.blits.length = 0;
      frames.run(1);
      expect(recorder.blits.length).toBeGreaterThan(4);
    } finally {
      view.innerWidth = width;
    }
  });

  it('takes each foreground decoration down from its own tuner, and the layer with the last one', () => {
    installCanvasRecorder();
    installFrameStepper();
    const scene = harness.mount();
    expect(decorations()).toEqual({ canvases: FROST_CORNERS, flakes: CLOSE_FLAKES });

    scene.update(harness.context({ backdropParams: { frost: false } }));
    expect(decorations()).toEqual({ canvases: 0, flakes: CLOSE_FLAKES });
    // With no snow falling there is none in front of the page either, and the empty layer goes.
    scene.update(harness.context({ backdropParams: { frost: false, snowfall: 0 } }));
    expect(foregroundHost()).toBeNull();

    scene.update(harness.context({ backdropParams: { closeSnow: false } }));
    expect(decorations()).toEqual({ canvases: FROST_CORNERS, flakes: 0 });
    // Unplugging the lights leaves both alone: neither of them is a light.
    scene.update(harness.context({ backdropParams: { lights: 'off' } }));
    expect(decorations()).toEqual({ canvases: FROST_CORNERS, flakes: CLOSE_FLAKES });
  });

  it('keeps the frost and close snow through a colour change and remakes them for the other scheme', () => {
    installCanvasRecorder();
    installFrameStepper();
    const scene = harness.mount({}, christmasPreset.palette);
    const hung = (): Element[] => [
      ...(foregroundHost()?.shadowRoot?.querySelectorAll('canvas, span') ?? []),
    ];
    const before = hung();
    expect(before).toHaveLength(FROST_CORNERS + CLOSE_FLAKES);

    // A new accent repaints the lane's doors, and leaves everything in front of the page as it was.
    scene.update(harness.context({}, { ...christmasPreset.palette, accent: '#2f9e62' }));
    const recoloured = hung();
    expect(recoloured).toHaveLength(before.length);
    expect(recoloured.every((el, index) => el === before[index])).toBe(true);

    // A light palette needs darker frost and flakes, so those are made again.
    scene.update(harness.context({}, warmPaper));
    const morning = hung();
    expect(morning).toHaveLength(before.length);
    expect(morning.filter((el) => before.includes(el))).toHaveLength(0);
  });

  it('holds still when paused, with the whole street lit and the close snow hidden', () => {
    const recorder = installCanvasRecorder();
    const frames = installFrameStepper();
    const scene = harness.mount({ paused: true, backdropParams: { life: false, sleigh: false } });
    expect(frames.pending).toBe(0);
    // It keeps the frost, and hides the flakes that would hang in front of the text.
    const flakes = [...(foregroundHost()?.shadowRoot?.querySelectorAll('span') ?? [])];
    expect(flakes).toHaveLength(CLOSE_FLAKES);
    expect(flakes.every((flake) => flake.style.visibility === 'hidden')).toBe(true);
    // A still frame shows every bulb lit, not a street caught halfway through switching on.
    recorder.blits.length = 0;
    scene.update(harness.context({ paused: true, backdropParams: { life: false, sleigh: false } }));
    const still = countCalls(recorder.blits, 'lighter');
    expect(still).toBeGreaterThan(0);

    scene.update(harness.context({ backdropParams: { life: false, sleigh: false } }));
    expect(flakes.every((flake) => flake.style.visibility === 'visible')).toBe(true);
    frames.run(framesFor(5));
    recorder.blits.length = 0;
    frames.run(1);
    expect(countCalls(recorder.blits, 'lighter')).toBe(still);
  });

  it('fades the foreground out with a backdrop that is crossfaded away, then leaves nothing behind', () => {
    vi.useFakeTimers();
    installCanvasRecorder();
    const frames = installFrameStepper();
    const layer = createEffectsLayerController(document);
    const lane = { ...DEFAULT_THEME_EFFECTS, backdrop: 'snowy-lane' as const };
    layer.sync(lane, christmasPreset.palette, 'dark');
    expect(foregroundHost()?.style.opacity).toBe('1');

    // Switching with a transition keeps the old backdrop up while it fades, and its foreground fades too.
    layer.sync({ ...DEFAULT_THEME_EFFECTS, backdrop: 'aurora' }, null, 'dark', {
      transition: true,
    });
    expect(foregroundHost()?.style.opacity).toBe('0');
    frames.run(1);
    vi.advanceTimersByTime(3000);
    expect(foregroundHost()).toBeNull();

    // Without a transition the layer goes at once, whichever way the theme changes.
    layer.sync(lane, null, 'light');
    expect(foregroundHost()).not.toBeNull();
    layer.sync({ ...DEFAULT_THEME_EFFECTS, backdrop: 'aurora' }, null, 'dark');
    expect(foregroundHost()).toBeNull();
    layer.sync(lane, null, 'dark');
    layer.dispose();
    expect(foregroundHost()).toBeNull();
    expect(document.querySelectorAll('canvas')).toHaveLength(0);
    expect(frames.pending).toBe(0);
  });

  it('keeps close snow off when mounted or switched into Calm mode and restores it in Full mode', () => {
    installCanvasRecorder();
    const frames = installFrameStepper();
    const layer = createEffectsLayerController(document);
    try {
      const luminousTide = LIVE_THEMES.find((vibe) => vibe.id === 'luminous-tide')!;
      const luminousEffects = {
        ...DEFAULT_THEME_EFFECTS,
        ...luminousTide.effects,
      };
      const christmasEffects = {
        ...DEFAULT_THEME_EFFECTS,
        ...christmasEve.effects,
      };

      // Switching from Luminous Tide to Christmas Eve in Calm mode keeps foreground flakes off
      // while retaining the static corner frost.
      layer.sync(luminousEffects, null, 'dark', { effectsMode: 'calm' });
      layer.sync(christmasEffects, christmasPreset.palette, 'dark', { effectsMode: 'calm' });
      frames.run(2);
      expect(decorations()).toEqual({ canvases: FROST_CORNERS, flakes: 0 });

      // Switching to Full restores foreground close snow; returning to Calm removes it in-place.
      layer.sync(christmasEffects, christmasPreset.palette, 'dark', { effectsMode: 'full' });
      frames.run(2);
      expect(decorations()).toEqual({ canvases: FROST_CORNERS, flakes: CLOSE_FLAKES });

      layer.sync(christmasEffects, christmasPreset.palette, 'dark', { effectsMode: 'calm' });
      frames.run(2);
      expect(decorations()).toEqual({ canvases: FROST_CORNERS, flakes: 0 });
    } finally {
      layer.dispose();
    }
  });

  it('softens snowfall density, traffic, beacons, TV flicker, and twinkling bulbs on canvas in Calm mode', () => {
    const flakeCss = rgbCss(resolveLaneLook(scenePalette(christmasPreset.palette)).flake);
    const tvAlphas: number[] = [];
    let snowFlakes = 0;
    const recorder = installCanvasRecorder((name, _args, state) => {
      if (name === 'fillRect' && state.fillStyle === 'rgb(120,170,255)') {
        tvAlphas.push(Number(state.globalAlpha));
      } else if (name === 'fillRect' && state.fillStyle === flakeCss) {
        snowFlakes += 1;
      }
    });
    const frames = installFrameStepper();
    const layer = createEffectsLayerController(document);
    try {
      // 1. Traffic & rooftop beacons stay completely off in Calm mode (even with life + sleigh on).
      const darkTraffic = {
        ...DEFAULT_THEME_EFFECTS,
        backdrop: 'snowy-lane' as const,
        backdropParams: { ...dark, life: true, sleigh: true, snowfall: 0 },
      };
      layer.sync(darkTraffic, christmasPreset.palette, 'dark', { effectsMode: 'calm' });
      recorder.blits.length = 0;
      frames.run(framesFor(FIRST_TRAIN + 2));
      expect(countCalls(recorder.blits, 'lighter')).toBe(0);

      // 2. TV window brightness holds steady at 0.5 (globalAlpha = 0.3 + 0.5 * 0.4 = 0.5) in Calm,
      //    and varies across frames in Full mode.
      expect(tvAlphas.length).toBeGreaterThan(0);
      expect(tvAlphas.every((alpha) => Math.abs(alpha - 0.5) < 1e-6)).toBe(true);

      tvAlphas.length = 0;
      layer.sync(darkTraffic, christmasPreset.palette, 'dark', { effectsMode: 'full' });
      frames.run(framesFor(2));
      expect(new Set(tvAlphas.map((alpha) => alpha.toFixed(4))).size).toBeGreaterThan(1);

      // 3. Snowfall density is thinned in Calm mode (~0.45x Full flake count).
      const snowy = {
        ...DEFAULT_THEME_EFFECTS,
        backdrop: 'snowy-lane' as const,
        backdropParams: { ...dark, snowfall: 1, wind: 0 },
      };
      layer.sync(snowy, christmasPreset.palette, 'dark', { effectsMode: 'full' });
      snowFlakes = 0;
      frames.run(1);
      const fullFlakes = snowFlakes;

      layer.sync(snowy, christmasPreset.palette, 'dark', { effectsMode: 'calm' });
      snowFlakes = 0;
      frames.run(1);
      const calmFlakes = snowFlakes;
      expect(calmFlakes).toBeGreaterThan(0);
      expect(calmFlakes).toBeLessThan(fullFlakes * 0.55);

      // 4. Abrupt twinkling strings soften to smooth fade in Calm mode (still lit, zero hard off-steps).
      const twinkling = {
        ...DEFAULT_THEME_EFFECTS,
        backdrop: 'snowy-lane' as const,
        backdropParams: { ...quiet, lights: 'twinkle' as const, snowfall: 0 },
      };
      layer.sync(twinkling, christmasPreset.palette, 'dark', { effectsMode: 'calm' });
      frames.run(framesFor(5));
      recorder.blits.length = 0;
      frames.run(1);
      const calmLitBulbs = countCalls(recorder.blits, 'lighter');
      expect(calmLitBulbs).toBeGreaterThan(0);
    } finally {
      layer.dispose();
    }
  });

  it('registers the backdrop with tuners and reacts to every click', () => {
    expect(BACKDROP_REGISTRY['snowy-lane'].reactsToClicks).toBe(true);
    expect(BACKDROP_OPTIONS.find((option) => option.id === 'snowy-lane')?.name).toBe('Snowy Lane');
    expect(BACKDROP_PARAM_SPECS['snowy-lane'].map((spec) => spec.key)).toEqual([
      'snowfall',
      'wind',
      'lights',
      'life',
      'sleigh',
      'closeSnow',
      'frost',
    ]);
    // A setting this backdrop does not have is dropped along with values out of range.
    const parsed = readThemeEffectsConfig({
      backdrop: 'snowy-lane',
      backdropParams: { snowfall: 5, lights: 'disco', frost: false, sleigh: 'yes', strand: true },
    });
    expect(parsed.backdropParams).toEqual({ snowfall: 1.6, frost: false });
    expect(SNOWY_LANE_SCENE.cssFallback(scenePalette(christmasPreset.palette))).toContain(
      'linear-gradient(180deg',
    );
  });
});

describe('Christmas Eve Live Theme, Snowcap finish and Snowflakes click effect', () => {
  it('ships a readable evergreen palette with a garland ribbon', () => {
    const p = christmasPreset.palette;
    expect(p.colorScheme).toBe('dark');
    expect(contrastRatio(p.text, p.background)).toBeGreaterThanOrEqual(7);
    expect(contrastRatio(p.text, p.surfaceAlt)).toBeGreaterThanOrEqual(7);
    expect(contrastRatio(p.textMuted, p.surface)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(p.textMuted, p.surfaceAlt)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(p.accentText, p.accent)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(p.accentSecondary!, p.surface)).toBeGreaterThanOrEqual(7);
    expect(contrastRatio(p.danger, p.surface)).toBeGreaterThanOrEqual(4.5);
    expect(christmasPreset.chrome?.ribbon?.stops.at(0)).toBe('transparent');
    expect(christmasPreset.chrome?.ribbon?.stops.at(-1)).toBe('transparent');
    expect(christmasPreset.chrome?.ambientGlow?.spots).toHaveLength(3);
    expect(christmasPreset.swatches).toHaveLength(6);
  });

  it('round-trips through .fstheme.json as pure data', () => {
    expect(christmasEve.effects).toMatchObject({
      backdrop: 'snowy-lane',
      surface: 'snowcap',
      click: 'snowflakes',
    });
    const doc = liveThemeToDocument(christmasEve);
    expect(doc.typography?.preset).toBe('serif');
    expect(findActiveLiveTheme(doc)?.id).toBe('christmas-eve');
    const restored = parseThemeDocument(JSON.parse(serializeThemeDocument(doc)));
    expect(restored.ok).toBe(true);
    expect(restored.errors).toEqual([]);
    expect(restored.warnings).toEqual([]);
    expect(restored.document).toEqual(doc);
    expect(restored.capabilities).toMatchObject({
      trust: 'data-only',
      backdropEngine: 'snowy-lane',
      surfaceFinish: 'snowcap',
    });
    expect(resolveTheme(restored.document!)?.fontFamily).toContain('Georgia');
  });

  it('piles a drift on the top edge of cards, with icicles under it and candlelight below', () => {
    const surfaces = { leafCards: ['.card'], feedCards: ['.post'], primaryCtas: ['.cta'] };
    const effects = { ...DEFAULT_THEME_EFFECTS, surface: 'snowcap' as const };
    const css = compileSurfaceFinishCss(christmasPreset.palette, 'dark', effects, surfaces);
    const blocks = css.split('\n\n');
    const card = blocks.find((block) => block.startsWith('.card'))!;
    const images = layersOf(card, 'background-image');
    const sizes = layersOf(card, 'background-size');
    const places = layersOf(card, 'background-position');
    // The band along the edge, four kinds of lump and their undersides, four icicles, then
    // the shadow under the snow and the candlelight.
    const LUMPS = [1, 2, 3, 4];
    const ICICLES = [9, 10, 11, 12];
    const WASHES = [0, 13, 14];
    expect(images.map((image) => image.slice(0, image.indexOf('(')))).toEqual([
      'linear-gradient',
      ...Array.from({ length: 8 }, () => 'radial-gradient'),
      ...Array.from({ length: 4 }, () => 'conic-gradient'),
      'linear-gradient',
      'radial-gradient',
    ]);
    expect(sizes).toHaveLength(images.length);
    expect(places).toHaveLength(images.length);
    // Lumps and icicles repeat along the edge. The washes are drawn once, so the top of the
    // band does not come round again under the bottom border.
    const repeats = layersOf(card, 'background-repeat');
    expect(WASHES.map((wash) => repeats[wash])).toEqual(['no-repeat', 'no-repeat', 'no-repeat']);
    expect(repeats.filter((repeat) => repeat === 'repeat-x')).toHaveLength(12);

    const every = (layer: number): number => Number.parseFloat(sizes[layer]!);
    const deep = (layer: number): number => Number.parseFloat(sizes[layer]!.split(' ')[1]!);
    const starts = (layer: number): number => Number.parseFloat(places[layer]!);
    // No two kinds of lump come at the same spacing, so the edge they make does not repeat.
    expect(new Set(LUMPS.map(every)).size).toBe(LUMPS.length);
    for (const lump of LUMPS) {
      expect(images[lump]).toMatch(/^radial-gradient\(ellipse [\d.]+px [\d.]+px at 50% 0%, /);
      // Its underside is the same lump in the same place, hanging a little lower.
      const underside = lump + LUMPS.length;
      expect(every(underside)).toBe(every(lump));
      expect(starts(underside)).toBe(starts(lump));
      expect(deep(underside)).toBeGreaterThan(deep(lump));
    }
    for (const icicle of ICICLES) {
      // A narrow sweep either side of straight up, from a point on the bottom of its tile.
      const [, from] = /^conic-gradient\(from ([\d.]+)deg at 50% 100%, /.exec(images[icicle]!)!;
      expect(Number(from)).toBeGreaterThan(330);
      // The point hangs under the middle of a lump, and reaches below it.
      const point = starts(icicle) + every(icicle) / 2;
      const hangsFrom = LUMPS.filter((lump) => {
        const lumpsAlong = (point - starts(lump) - every(lump) / 2) / every(lump);
        return Math.abs(lumpsAlong - Math.round(lumpsAlong)) < 1e-6;
      });
      expect(hangsFrom.length, `icicle ${icicle}`).toBeGreaterThan(0);
      expect(deep(icicle)).toBeGreaterThan(Math.min(...hangsFrom.map(deep)));
    }

    // The snow stands above the top edge too, in three layers that narrow toward the top. The
    // drift runs under that edge, which is cleared so the card's own outline does not cut it in two.
    const above = layersOf(card, 'box-shadow').filter((shadow) => /^0 -[\d.]+px 0 /.test(shadow));
    const narrowing = above.map((shadow) => Number.parseFloat(shadow.split(' ')[3]!));
    expect(narrowing).toHaveLength(3);
    expect(narrowing).toEqual([...narrowing].sort((a, b) => b - a));
    expect(new Set(narrowing).size).toBe(3);
    expect(card).toContain('border-top-color: transparent !important;');
    expect(card).toContain('background-origin: border-box !important;');
    expect(card).not.toContain('backdrop-filter');

    // Every second card, and every third, wears a different stretch of the same drift.
    const second = blocks.find((block) => block.startsWith('.card:nth-child(even)'))!;
    const third = blocks.find((block) => block.startsWith('.card:nth-child(3n)'))!;
    expect(second).toContain('.card:only-child:is(:nth-child(even) > *)');
    const slid = (block: string, layer: number): number =>
      Number.parseFloat(layersOf(block, 'background-position')[layer]!) - starts(layer);
    const step = slid(second, LUMPS[0]!);
    for (const layer of [...LUMPS, ...LUMPS.map((lump) => lump + LUMPS.length), ...ICICLES]) {
      expect(slid(second, layer)).toBeCloseTo(step, 6);
      expect(slid(third, layer)).toBeCloseTo(2 * step, 6);
    }
    // A step is no whole number of any lump's spacing, or the drift would land where it started.
    for (const lump of LUMPS) {
      expect(step % every(lump)).not.toBe(0);
      expect((2 * step) % every(lump)).not.toBe(0);
    }
    for (const wash of WASHES) {
      expect(layersOf(second, 'background-position')[wash]).toBe(places[wash]);
    }
    // A menu opens alone, so only cards are staggered.
    expect(css).not.toContain('[role="menu"]:nth-child');

    const hover = blocks.find((block) => block.startsWith('.post:hover'))!;
    expect(hover.match(/inset/g)).toHaveLength(3);

    // Snow is near white on a dark card and a cold blue on a light one, where white would not show.
    const snowOn = (sheet: string): string =>
      /radial-gradient\([^,]+, (rgb\([^)]+\))/.exec(sheet)![1]!;
    const light = compileSurfaceFinishCss(warmPaper, 'light', effects, surfaces);
    expect(SNOW_TINT.dark).not.toBe(SNOW_TINT.light);
    expect(snowOn(card)).not.toBe(snowOn(light));
    // The snow tuner thins it out.
    expect(
      compileSurfaceFinishCss(
        christmasPreset.palette,
        'dark',
        { ...effects, surfaceParams: { snow: 0.3 } },
        surfaces,
      ),
    ).not.toBe(css);
    // No edge of a card is a colour the healer takes for one the site left unthemed, however
    // deep the snow: it would repaint all four sides, and the outline would cut the drift in two.
    for (const [palette, scheme] of [
      [christmasPreset.palette, 'dark'],
      [warmPaper, 'light'],
    ] as const) {
      for (const snow of [0.3, 1, 1.8]) {
        const sheet = compileSurfaceFinishCss(
          palette,
          scheme,
          { ...effects, surfaceParams: { snow } },
          surfaces,
        );
        const edges = sheet
          .split('\n\n')
          .find((block) => block.startsWith('.card'))!
          .split('\n')
          .filter((row) => /^\s*border(?:-top)?-color:/.test(row))
          .map((row) => parseCssColor(layersOf(row, row.trim().split(':')[0]!)[0]!));
        expect(edges).toHaveLength(2);
        for (const edge of edges) {
          expect(edge).not.toBeNull();
          expect(isOppositePolarityNeutral(edge!, scheme), `${scheme} at ${snow}`).toBe(false);
        }
      }
    }
    expect(SURFACE_FINISH_OPTIONS.find((option) => option.value === 'snowcap')?.label).toBe(
      'Snowcap',
    );
    expect(compileUiSurfaceCss(christmasPreset.palette, effects)).toContain('.dialog, .qp-root');
  });

  it('draws a tapering sweep from safe parts only, and colours the top border on its own', () => {
    const css = compileMaterialCss(
      {
        cards: {
          gradients: [
            {
              kind: 'conic',
              from: 350,
              at: '50% 100%',
              stops: [
                { color: 'transparent', at: '0deg' },
                { color: 'accent', at: '4%' },
                { color: 'transparent', at: '20deg' },
              ],
              tile: { size: '40px 12px' },
            },
            // A length is no place on a sweep, and one in the list would void every image in it.
            {
              kind: 'conic',
              from: Number.NaN,
              at: 'url(x)',
              stops: [
                { color: 'accent', at: '4px' },
                { color: 'transparent', at: '10deg); } body { color: red' },
              ],
            },
            { kind: 'conic', from: 9999, at: '10px 20%', stops: [{ color: 'accent' }] },
            // Two keywords for the same axis are no position either.
            { kind: 'conic', from: 0, at: 'top top', stops: [{ color: 'accent' }] },
          ],
          border: 'accent',
          borderTop: 'white',
          gradientsUnderBorder: true,
        },
      },
      christmasPreset.palette,
      'dark',
      { leafCards: ['.card'] },
    );
    const [taper, unplaced, capped, doubled] = layersOf(css, 'background-image');
    expect(taper).toMatch(
      /^conic-gradient\(from 350deg at 50% 100%, \S+ 0deg, \S+ 4%, \S+ 20deg\)$/,
    );
    expect(unplaced).toMatch(/^conic-gradient\(from 0deg at 50% 50%, \S+, \S+\)$/);
    expect(capped).toMatch(/^conic-gradient\(from 360deg at 10px 20%, \S+\)$/);
    expect(doubled).toMatch(/^conic-gradient\(from 0deg at 50% 50%, \S+\)$/);
    // The gradients start at the outer edge of the border only where a slot asks for it.
    expect(css).toContain('background-origin: border-box !important;');
    expect(css).not.toContain('url(');
    expect(css).not.toContain('red');
    expect(css).not.toContain('NaN');
    // The top edge is named after the border as a whole, so it is the one that holds.
    expect(css).toMatch(/border-color: \S+ !important;\n {2}border-top-color: \S+ !important;/);
  });

  it('staggers only the tiles that repeat sideways from a pixel offset', () => {
    const stripe = { kind: 'linear', angle: 90, stops: [{ color: 'accent' }] } as const;
    const material = (tileStagger: number): MaterialSpec => ({
      cards: {
        tileStagger,
        gradients: [
          { ...stripe, tile: { size: '20px 6px', position: '4px 0' } },
          { ...stripe, tile: { size: '20px 6px', repeat: 'repeat-y', position: '4px 0' } },
          { ...stripe, tile: { size: '20px 6px', position: '50% 0' } },
          stripe,
        ],
      },
    });
    const compile = (spec: MaterialSpec): string =>
      compileMaterialCss(spec, christmasPreset.palette, 'dark', {
        leafCards: ['.card, .panel'],
        popups: ['.menu'],
      });
    const css = compile(material(30));
    expect(css).toContain(
      [
        '.card:nth-child(even),',
        '.card:only-child:is(:nth-child(even) > *),',
        '.panel:nth-child(even),',
        '.panel:only-child:is(:nth-child(even) > *) {',
        '  background-position: 34px 0, 4px 0, 50% 0, 0 0 !important;',
        '}',
      ].join('\n'),
    );
    expect(css).toContain('background-position: 64px 0, 4px 0, 50% 0, 0 0 !important;');
    expect(css).not.toContain('.menu:nth-child');
    expect(css).not.toContain('background-origin');
    // The stagger rules come after the card's own rule, which they have to outrank.
    expect(css.indexOf(':nth-child(even)')).toBeGreaterThan(css.indexOf('background-image:'));

    // Nothing to slide, or no distance to slide it, leaves the card with its one rule.
    for (const still of [0, Number.NaN]) {
      expect(compile(material(still))).not.toContain('nth-child');
    }
    expect(compile({ cards: { tileStagger: 30, gradients: [stripe] } })).not.toContain('nth-child');
    // A slot that is no object at all is passed over, as it is everywhere else.
    expect(compile({ cards: 'snow' } as unknown as MaterialSpec)).toBe('');
    // A stagger cannot throw a trim further than a few card widths.
    expect(compile(material(99_999))).toContain('background-position: 516px 0, ');
  });

  it('shakes loose a puff of snow and a flurry of six-armed flakes', () => {
    const ctx = {
      palette: christmasPreset.palette,
      scheme: 'dark' as const,
      params: { style: 'both', scale: 1 },
      signals: {},
    };
    const particles = compileEmitterGroups(EMITTER_PRESETS.snowflakes?.click, ctx);
    const [puff, ...flakes] = particles;
    expect(puff?.css).toContain('radial-gradient(circle');
    expect(flakes.length).toBeGreaterThan(4);
    for (const flake of flakes) {
      // Three hairlines crossing at the centre make six arms.
      expect(flake.css.match(/linear-gradient\(/g)).toHaveLength(3);
      expect(flake.css).toContain('linear-gradient(60deg');
      expect(flake.css).toContain('border-radius:50%');
      expect(flake.width).toBe(flake.height);
    }
    // On a light page the flakes take a cold tint of the text instead of white.
    const day = compileEmitterGroups(EMITTER_PRESETS.snowflakes?.click, {
      ...ctx,
      palette: warmPaper,
      scheme: 'light',
    });
    expect(day[1]?.css).not.toBe(flakes[0]?.css);

    // The style tuner keeps one half or the other.
    expect(
      compileEmitterGroups(EMITTER_PRESETS.snowflakes?.click, {
        ...ctx,
        params: { style: 'puff', scale: 1 },
      }),
    ).toHaveLength(1);
    expect(
      compileEmitterGroups(EMITTER_PRESETS.snowflakes?.click, {
        ...ctx,
        params: { style: 'flakes', scale: 1 },
      }),
    ).toHaveLength(flakes.length);
    expect(CLICK_EFFECT_OPTIONS.find((option) => option.value === 'snowflakes')?.label).toBe(
      'Snowflakes',
    );
  });

  it('tosses snowflakes mostly below the pointer with a varied lateral spread per burst', () => {
    const ctx = {
      palette: christmasPreset.palette,
      scheme: 'dark' as const,
      params: { style: 'both', scale: 1 },
      signals: {},
    };
    const parseTranslate = (frame: Keyframe): readonly [number, number] => {
      const match = /translate\((-?[\d.]+)px,\s*(-?[\d.]+)px\)/.exec(String(frame.transform ?? ''));
      expect(match).not.toBeNull();
      return [Number(match![1]), Number(match![2])];
    };

    const seeds = [1, 17, 42, 99, 2026];
    const signatures = new Set<string>();
    for (const seed of seeds) {
      const [puff, ...flakes] = compileEmitterGroups(EMITTER_PRESETS.snowflakes?.click, ctx, seed);
      // Both the puff and every flake start below the pointer so they stay out of the way of clicks.
      expect(puff!.dy).toBeGreaterThan(8);
      let leftCount = 0;
      let rightCount = 0;
      let totalFrames = 0;
      let belowPointerFrames = 0;
      for (const flake of flakes) {
        expect(flake.dy).toBeGreaterThan(8);
        const end = parseTranslate(flake.frames.at(-1)!);
        const finalX = flake.dx + end[0];
        const finalY = flake.dy + end[1];
        if (finalX < 0) {
          leftCount += 1;
        } else if (finalX > 0) {
          rightCount += 1;
        }
        expect(finalY).toBeGreaterThan(40);
        for (const frame of flake.frames) {
          const [, ty] = parseTranslate(frame);
          totalFrames += 1;
          if (flake.dy + ty > 0) {
            belowPointerFrames += 1;
          }
        }
      }
      // Every burst fans across both sides and keeps virtually all motion below the pointer.
      expect(leftCount).toBeGreaterThanOrEqual(2);
      expect(rightCount).toBeGreaterThanOrEqual(2);
      expect(belowPointerFrames / totalFrames).toBeGreaterThanOrEqual(0.9);
      signatures.add(
        flakes.map((f) => `${f.width}:${f.dx.toFixed(1)}:${f.frames.at(-1)?.transform}`).join('|'),
      );
    }
    // Distinct seeds yield distinct flurries, while repeating a seed stays deterministic.
    expect(signatures.size).toBe(seeds.length);
    expect(compileEmitterGroups(EMITTER_PRESETS.snowflakes?.click, ctx, 42)).toEqual(
      compileEmitterGroups(EMITTER_PRESETS.snowflakes?.click, ctx, 42),
    );
  });
});
