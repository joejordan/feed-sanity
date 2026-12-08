import { afterEach, describe, expect, it, vi } from 'vitest';
import { compileEmitterGroups, EMITTER_PRESETS } from '../theme-engine/emitters';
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
import {
  BACKDROP_OPTIONS,
  BACKDROP_PARAM_SPECS,
  BACKDROP_REGISTRY,
  CLICK_EFFECT_OPTIONS,
  compileSurfaceFinishCss,
  compileUiSurfaceCss,
  DEFAULT_THEME_EFFECTS,
  LIVE_THEMES,
  readThemeEffectsConfig,
  SURFACE_FINISH_OPTIONS,
} from './index';
import {
  createGumballWorld,
  GUTTER_WIDTH,
  gumballCapacity,
  POINTER_RADIUS,
} from './renderers/gumballs';
import { PENNY_CANDY_SCENE, TOSS_COUNT } from './renderers/penny-candy';
import { resolveCandyLook, SWEET_TONES } from './renderers/penny-candy-look';
import { createSweetSprites, SWEET_KINDS } from './renderers/penny-candy-sprites';
import {
  countCalls,
  installCanvasRecorder,
  installFrameStepper,
  layersOf,
  luminance,
  sceneHarness,
  scenePalette,
} from './testing';

const sweetShop = LIVE_THEMES.find((vibe) => vibe.id === 'sweet-shop')!;
const sweetShopPreset = findThemePreset('sweet-shop')!;
const midnight = findThemePreset('midnight-slate')!.palette;
const prism = findThemePreset('prism-aurora')!.palette;

/** A world with a floor and walls, stepped at the scene's own pace. */
function world(width = 900, height = 600) {
  const made = createGumballWorld(42, SWEET_TONES);
  made.resize(width, height);
  const run = (seconds: number): void => {
    for (let t = 0; t < seconds; t += 1 / 30) {
      made.step(1 / 30, null);
    }
  };
  return { made, run };
}

describe('Gumball pile physics', () => {
  it('lets a pour fall, bounce and come to rest on the floor inside the walls', () => {
    const { made, run } = world();
    made.pour(14);
    expect(made.balls).toHaveLength(14);
    expect(made.quiet).toBe(false);
    // Every ball starts above the top edge, down one of the side gutters.
    for (const ball of made.balls) {
      expect(ball.y).toBeLessThan(0);
      expect(ball.x <= 900 * GUTTER_WIDTH || ball.x >= 900 * (1 - GUTTER_WIDTH)).toBe(true);
      expect(ball.tone).toBeLessThan(SWEET_TONES);
    }

    run(8);
    expect(made.quiet).toBe(true);
    for (const ball of made.balls) {
      expect(ball.x).toBeGreaterThanOrEqual(ball.r - 0.5);
      expect(ball.x).toBeLessThanOrEqual(900 - ball.r + 0.5);
      expect(ball.y).toBeLessThanOrEqual(600 - ball.r + 0.5);
      expect(ball.vx).toBe(0);
      expect(ball.vy).toBe(0);
    }
    // Resting balls sit against each other, never inside each other.
    for (const [i, a] of made.balls.entries()) {
      for (const b of made.balls.slice(i + 1)) {
        expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(a.r + b.r - 1.5);
      }
    }
  });

  it('comes to rest even when the balls have to stack several deep', () => {
    // A floor too narrow to hold them side by side, so they pile up.
    const { made, run } = world(150, 600);
    made.toss(75, 300, 30);
    run(12);
    expect(made.quiet).toBe(true);
    const highest = Math.min(...made.balls.map((ball) => ball.y));
    expect(highest).toBeLessThan(600 - 60);
    for (const ball of made.balls) {
      expect(ball.y).toBeLessThanOrEqual(600 - ball.r + 0.5);
    }
  });

  it('is repeatable, and a quiet pile costs nothing until something disturbs it', () => {
    const first = world();
    const second = world();
    first.made.pour(10);
    second.made.pour(10);
    first.run(6);
    second.run(6);
    expect(second.made.balls.map((b) => [b.x, b.y])).toEqual(
      first.made.balls.map((b) => [b.x, b.y]),
    );

    const before = first.made.balls.map((b) => [b.x, b.y]);
    first.run(2);
    expect(first.made.balls.map((b) => [b.x, b.y])).toEqual(before);

    // A still frame gets the settled pile at once.
    const still = world();
    still.made.pour(12);
    still.made.settle();
    expect(still.made.quiet).toBe(true);
    expect(still.made.balls.every((b) => b.y > 0)).toBe(true);
  });

  it('gives way when the pointer is pushed through it', () => {
    const { made, run } = world();
    made.pour(12);
    run(8);
    const target = made.balls[0]!;
    const startX = target.x;
    // A pointer nowhere near the pile leaves it asleep.
    made.step(1 / 30, { x: target.x, y: 100, vx: 0, vy: 0 });
    expect(made.quiet).toBe(true);

    // Swept into the ball from its left, moving right.
    made.step(1 / 30, { x: target.x - POINTER_RADIUS * 0.6, y: target.y, vx: 600, vy: 0 });
    expect(made.quiet).toBe(false);
    run(1);
    expect(target.x).toBeGreaterThan(startX + 4);
  });

  it('throws a handful from a click and bursts once the floor cannot hold any more', () => {
    const { made, run } = world(600, 500);
    expect(gumballCapacity(100)).toBe(36);
    expect(gumballCapacity(5000)).toBe(96);

    made.toss(300, 250, 5);
    expect(made.balls).toHaveLength(5);
    // A click throws them upward.
    expect(made.balls.every((b) => b.vy < 0)).toBe(true);
    expect(made.bursting).toBe(false);

    while (!made.bursting) {
      made.toss(300, 250, 5);
    }
    // Over capacity: every ball is flung off, and nothing more can be added until they have gone.
    const during = made.balls.length;
    expect(during).toBeGreaterThan(gumballCapacity(600));
    made.toss(300, 250, 5);
    made.pour(5);
    expect(made.balls).toHaveLength(during);
    run(5);
    expect(made.balls).toHaveLength(0);
    expect(made.bursting).toBe(false);
    expect(made.quiet).toBe(true);
    // And once it has emptied, the floor takes a fresh pour.
    made.pour(6);
    expect(made.balls).toHaveLength(6);

    made.clear();
    expect(made.balls).toHaveLength(0);
    expect(made.quiet).toBe(true);
  });
});

describe('Penny Candy colours and sweets', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('keeps a full set of bright sweet colours and lets the theme lead them', () => {
    const native = resolveCandyLook(scenePalette(null, 'light'));
    const shop = resolveCandyLook(scenePalette(sweetShopPreset.palette));
    const dark = resolveCandyLook(scenePalette(midnight));
    const duo = resolveCandyLook(scenePalette(prism));
    expect(native.candy).toHaveLength(SWEET_TONES);
    expect(shop.light).toBe(true);
    expect(dark.light).toBe(false);

    // The first sweet follows the accent; the rest stay the fixed flavours.
    expect(shop.candy[0]).not.toEqual(native.candy[0]);
    expect(shop.candy[1]).toEqual(native.candy[1]);
    expect(dark.candy[3]).toEqual(native.candy[3]);
    // A second accent takes the mint slot.
    expect(duo.candy[3]).not.toEqual(native.candy[3]);

    // Every sweet is vivid enough to read as a sweet on either wall.
    for (const look of [native, shop, dark, duo]) {
      for (const color of look.candy) {
        expect(Math.max(...color) - Math.min(...color)).toBeGreaterThan(110);
      }
    }
    // A light wall stays bright under the sweets, so page text over it stays readable.
    expect(luminance(shop.base)).toBeGreaterThan(225);
    expect(luminance(shop.stripe)).toBeGreaterThan(200);
    expect(luminance(dark.base)).toBeLessThan(40);

    expect(resolveCandyLook(scenePalette(sweetShopPreset.palette)).key).toBe(shop.key);
    expect(dark.key).not.toBe(shop.key);
  });

  it('paints each sweet once and hands the same sprite back afterwards', () => {
    const recorder = installCanvasRecorder();
    const look = resolveCandyLook(scenePalette(sweetShopPreset.palette));
    const sprites = createSweetSprites(document, look);
    expect(sprites.key).toBe(look.key);
    expect(recorder.calls).toHaveLength(0);

    for (const kind of [...SWEET_KINDS, 'gumball'] as const) {
      const before = recorder.calls.length;
      const sprite = sprites.get(kind, 2);
      expect(sprite).not.toBeNull();
      expect(recorder.calls.length).toBeGreaterThan(before);
      const painted = recorder.calls.length;
      expect(sprites.get(kind, 2)).toBe(sprite);
      expect(recorder.calls.length).toBe(painted);
      expect(sprites.get(kind, 3)).not.toBe(sprite);
    }
    // Every kind keeps its own sprite for a colour.
    expect(new Set(SWEET_KINDS.map((kind) => sprites.get(kind, 2))).size).toBe(SWEET_KINDS.length);
    const kept = sprites.get('gumball', 2)!;
    sprites.release();
    expect(kept.width).toBe(0);
  });
});

describe('Penny Candy scene', () => {
  const harness = sceneHarness(PENNY_CANDY_SCENE, 'penny-candy', 'light');
  afterEach(harness.cleanup);

  it('paints the wall once, then stamps sweets, sprinkles and a settled pile on a still frame', () => {
    const recorder = installCanvasRecorder();
    const frames = installFrameStepper();
    harness.mount({ paused: true });
    // Paused: one composed frame and no animation loop.
    expect(frames.pending).toBe(0);
    expect(harness.container?.querySelector('canvas')?.dataset.fsRenderer).toBe('canvas2d');
    // The wall, a seeded pile of gumballs, and the sweets that fit the viewport.
    expect(countCalls(recorder.main, 'drawImage')).toBeGreaterThan(12);
    expect(countCalls(recorder.main, 'stroke')).toBeGreaterThan(0);
    expect(recorder.blits[0]).toBe('copy');
    expect(recorder.main).not.toContain('clearRect');
  });

  it('turns each part off from its own tuner', () => {
    const recorder = installCanvasRecorder();
    installFrameStepper();
    const scene = harness.mount({ paused: true });
    const everything = countCalls(recorder.main, 'drawImage');

    recorder.main.length = 0;
    scene.update(
      harness.context({
        paused: true,
        backdropParams: { sweets: 0, sprinkles: 0, gumballs: false },
      }),
    );
    // Only the wall is left: one blit, and no sprinkle strokes.
    expect(countCalls(recorder.main, 'drawImage')).toBe(1);
    expect(countCalls(recorder.main, 'stroke')).toBe(0);
    expect(everything).toBeGreaterThan(1);
  });

  it('throws gumballs on a click and drops one for each burst of typing', () => {
    const recorder = installCanvasRecorder();
    const frames = installFrameStepper();
    const quiet = { backdropParams: { sweets: 0, sprinkles: 0 } };
    const scene = harness.mount(quiet);
    frames.run(3);
    const perFrame = (): number => {
      recorder.main.length = 0;
      frames.run(1);
      return countCalls(recorder.main, 'drawImage');
    };
    const seeded = perFrame();
    expect(seeded).toBeGreaterThan(5);

    scene.burst?.(0.5, 0.5);
    expect(perFrame()).toBe(seeded + TOSS_COUNT);

    // Typing drops them one at a time, however fast the keys come.
    document.dispatchEvent(new Event('beforeinput', { bubbles: true }));
    document.dispatchEvent(new Event('beforeinput', { bubbles: true }));
    expect(perFrame()).toBe(seeded + TOSS_COUNT + 1);
    // Keys that enter no text, such as the ones that scroll the page, are not typing.
    document.dispatchEvent(new KeyboardEvent('keydown', { key: ' ' }));
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }));
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', ctrlKey: true }));
    frames.run(4);
    expect(perFrame()).toBe(seeded + TOSS_COUNT + 1);

    // With pointer reactions off, neither clicks nor keys reach the pile.
    scene.update(harness.context({ ...quiet, interactive: false }));
    scene.burst?.(0.5, 0.5);
    document.dispatchEvent(new Event('beforeinput', { bubbles: true }));
    frames.run(4);
    expect(perFrame()).toBe(seeded + TOSS_COUNT + 1);
  });

  it('leaves the pile alone while paused, and answers a backlog of clicks only briefly', () => {
    const recorder = installCanvasRecorder();
    installFrameStepper();
    const params = { backdropParams: { sweets: 0, sprinkles: 0 } };
    const scene = harness.mount({ ...params, paused: true });
    const drawn = (effects: Parameters<typeof harness.context>[0]): number => {
      recorder.main.length = 0;
      scene.update(harness.context(effects));
      return countCalls(recorder.main, 'drawImage');
    };
    const seeded = drawn({ ...params, paused: true });
    expect(seeded).toBeGreaterThan(5);

    // Clicks made on a still frame throw nothing, however many there are.
    for (let i = 0; i < 40; i++) {
      scene.burst?.(0.5, 0.5);
    }
    expect(drawn({ ...params, paused: true })).toBe(seeded);

    // Coming back with clicks still uncounted throws a couple of handfuls, not the whole lot.
    for (let i = 0; i < 40; i++) {
      scene.burst?.(0.5, 0.5);
    }
    const resumed = drawn(params);
    expect(resumed).toBeGreaterThan(seeded);
    expect(resumed).toBeLessThanOrEqual(seeded + TOSS_COUNT * 2);
  });

  it('registers the backdrop with tuners and reacts to every click', () => {
    expect(BACKDROP_REGISTRY['penny-candy'].reactsToClicks).toBe(true);
    expect(BACKDROP_OPTIONS.find((option) => option.id === 'penny-candy')?.name).toBe(
      'Penny Candy',
    );
    expect(BACKDROP_PARAM_SPECS['penny-candy'].map((spec) => spec.key)).toEqual([
      'sweets',
      'sprinkles',
      'stripes',
      'gumballs',
      'pinwheels',
    ]);
    const parsed = readThemeEffectsConfig({
      backdrop: 'penny-candy',
      backdropParams: { sweets: 9, gumballs: 'yes', pinwheels: false, unknown: 1 },
    });
    expect(parsed.backdropParams).toEqual({ sweets: 1.6, pinwheels: false });
    expect(PENNY_CANDY_SCENE.cssFallback(scenePalette(sweetShopPreset.palette))).toContain(
      'repeating-linear-gradient(114deg',
    );
  });
});

describe('Sweet Shop Live Theme, Candy Glaze finish and Sprinkles click effect', () => {
  it('ships a readable daylight palette with a sweet-counter ribbon', () => {
    const p = sweetShopPreset.palette;
    expect(p.colorScheme).toBe('light');
    expect(contrastRatio(p.text, p.background)).toBeGreaterThanOrEqual(7);
    expect(contrastRatio(p.text, p.surfaceAlt)).toBeGreaterThanOrEqual(7);
    expect(contrastRatio(p.textMuted, p.surface)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(p.textMuted, p.surfaceAlt)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(p.accent, p.surface)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(p.accentText, p.accent)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(p.danger, p.surface)).toBeGreaterThanOrEqual(4.5);
    expect(sweetShopPreset.chrome?.ribbon?.stops).toHaveLength(7);
    expect(sweetShopPreset.chrome?.ambientGlow?.spots).toHaveLength(3);
    expect(sweetShopPreset.swatches).toHaveLength(6);
  });

  it('round-trips through .fstheme.json as pure data', () => {
    expect(sweetShop.effects).toMatchObject({
      backdrop: 'penny-candy',
      surface: 'glaze',
      click: 'sprinkles',
    });
    expect(sweetShop.effects.customShader).toBeUndefined();
    const doc = liveThemeToDocument(sweetShop);
    expect(doc.typography?.preset).toBe('rounded');
    expect(findActiveLiveTheme(doc)?.id).toBe('sweet-shop');

    const restored = parseThemeDocument(JSON.parse(serializeThemeDocument(doc)));
    expect(restored.ok).toBe(true);
    expect(restored.errors).toEqual([]);
    expect(restored.warnings).toEqual([]);
    expect(restored.document).toEqual(doc);
    expect(restored.capabilities).toMatchObject({
      trust: 'data-only',
      backdropEngine: 'penny-candy',
      surfaceFinish: 'glaze',
    });
    expect(resolveTheme(restored.document!)?.fontFamily).toContain('ui-rounded');
  });

  it('drips icing along the top of cards as tiled trims over stretched washes', () => {
    const surfaces = { leafCards: ['.card'], feedCards: ['.post'], primaryCtas: ['.cta'] };
    const css = compileSurfaceFinishCss(
      sweetShopPreset.palette,
      'light',
      { ...DEFAULT_THEME_EFFECTS, surface: 'glaze' },
      surfaces,
    );
    const card = css.split('\n\n').find((block) => block.startsWith('.card'))!;
    const list = (property: string): string[] => layersOf(card, property);
    // Scallops, two lengths of drip and the band they hang from, then the shine and the colour below.
    const images = list('background-image');
    const repeats = list('background-repeat');
    const sizes = list('background-size');
    expect(images).toHaveLength(6);
    expect(sizes).toHaveLength(images.length);
    expect(list('background-position')).toHaveLength(images.length);
    // The three rows of icing repeat along the edge; everything else stretches over the card.
    expect(repeats).toEqual(['repeat-x', 'repeat-x', 'repeat-x', 'repeat', 'repeat', 'repeat']);
    expect(sizes.slice(0, 3).every((size) => /^\d+px \d+px$/.test(size))).toBe(true);
    expect(sizes.slice(3)).toEqual(['auto', 'auto', 'auto']);
    expect(card).toContain('radial-gradient(circle at 50% 0%');
    expect(card).not.toContain('backdrop-filter');

    // Hover stripes are inset only, and the button is lit from above.
    const hover = css.split('\n\n').find((block) => block.startsWith('.post:hover'))!;
    expect(hover.match(/inset/g)).toHaveLength(3);
    expect(css.split('\n\n').find((block) => block.startsWith('.cta'))).toContain(
      'linear-gradient(180deg',
    );

    // The icing tuner scales the drips; every finish without a trim keeps a single list.
    const thin = compileSurfaceFinishCss(
      sweetShopPreset.palette,
      'light',
      { ...DEFAULT_THEME_EFFECTS, surface: 'glaze', surfaceParams: { icing: 0.3 } },
      surfaces,
    );
    expect(thin).not.toBe(css);
    expect(
      compileSurfaceFinishCss(
        sweetShopPreset.palette,
        'light',
        { ...DEFAULT_THEME_EFFECTS, surface: 'caustic' },
        surfaces,
      ),
    ).not.toContain('background-size');
    expect(SURFACE_FINISH_OPTIONS.find((option) => option.value === 'glaze')?.label).toBe(
      'Candy Glaze',
    );
    expect(
      compileUiSurfaceCss(sweetShopPreset.palette, { ...DEFAULT_THEME_EFFECTS, surface: 'glaze' }),
    ).toContain('.dialog, .qp-root');
  });

  it('drops a tile that is not two plain lengths instead of emitting it', () => {
    const css = compileMaterialCss(
      {
        cards: {
          gradients: [
            {
              kind: 'linear',
              angle: 90,
              stops: [{ color: 'accent' }, { color: 'transparent' }],
              tile: { size: '10px 10px; color: red', repeat: 'repeat-y', position: 'url(x)' },
            },
            {
              kind: 'linear',
              angle: 90,
              stops: [{ color: 'accent' }, { color: 'transparent' }],
              tile: { size: '12px 40%', repeat: 'repeat-y', position: '4px -2px' },
            },
            {
              kind: 'linear',
              angle: 90,
              stops: [{ color: 'accent' }, { color: 'transparent' }],
              tile: { size: '8px 8px', repeat: 'sideways' as 'repeat', position: 'left top' },
            },
          ],
        },
      },
      sweetShopPreset.palette,
      'light',
      { leafCards: ['.card'] },
    );
    expect(css).toContain('background-size: auto, 12px 40%, 8px 8px !important;');
    expect(css).toContain('background-repeat: repeat, repeat-y, repeat-x !important;');
    expect(css).toContain('background-position: 0 0, 4px -2px, 0 0 !important;');
    expect(css).not.toContain('red');
    expect(css).not.toContain('url(');
  });

  it('bursts into a spinning peppermint and sprinkles that fall under gravity', () => {
    const ctx = {
      palette: sweetShopPreset.palette,
      scheme: 'light' as const,
      params: { style: 'both', scale: 1 },
      signals: {},
    };
    const particles = compileEmitterGroups(EMITTER_PRESETS.sprinkles?.click, ctx);
    const [peppermint, ...sprinkles] = particles;
    expect(peppermint?.css).toContain('conic-gradient(');
    expect(peppermint?.easing).toBeUndefined();
    expect(sprinkles.length).toBeGreaterThan(6);
    for (const sprinkle of sprinkles) {
      // A rounded rod, wider than it is tall, timed evenly so the fall speeds up.
      expect(sprinkle.css).toContain('border-radius:999px');
      expect(sprinkle.width).toBeGreaterThan(sprinkle.height);
      expect(sprinkle.easing).toBe('linear');
    }
    // Sprinkles come in every sweet colour.
    expect(new Set(sprinkles.map((s) => /background:([^;]+)/.exec(s.css)?.[1])).size).toBe(
      SWEET_TONES,
    );
    // Each one rises first and ends below where it started.
    const heights = (sprinkles[0]?.frames ?? []).map((frame) =>
      Number(/translate\([^,]+, (-?[\d.]+)px\)/.exec(String(frame.transform))?.[1]),
    );
    expect(Math.min(...heights)).toBeLessThan(-4);
    expect(heights.at(-1)).toBeGreaterThan(20);

    // The style tuner keeps one half or the other.
    expect(
      compileEmitterGroups(EMITTER_PRESETS.sprinkles?.click, {
        ...ctx,
        params: { style: 'swirl', scale: 1 },
      }),
    ).toHaveLength(1);
    expect(
      compileEmitterGroups(EMITTER_PRESETS.sprinkles?.click, {
        ...ctx,
        params: { style: 'sprinkles', scale: 1 },
      }),
    ).toHaveLength(sprinkles.length);
    expect(CLICK_EFFECT_OPTIONS.find((option) => option.value === 'sprinkles')?.label).toBe(
      'Sprinkles',
    );
  });
});
