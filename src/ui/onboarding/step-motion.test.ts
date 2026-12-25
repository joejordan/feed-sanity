import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { animateStep, measureStep } from './step-motion';

/** The frame waiting to be drawn, run by hand. */
let nextFrame: FrameRequestCallback | undefined;

beforeEach(() => {
  nextFrame = undefined;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    nextFrame = callback;
    return 1;
  });
  vi.stubGlobal('cancelAnimationFrame', () => {
    nextFrame = undefined;
  });
});
afterEach(() => vi.unstubAllGlobals());

function drawAt(now: number): void {
  const callback = nextFrame;
  nextFrame = undefined;
  callback?.(now);
}

/** An element `width` wide at `left`, which records how it is animated. */
function fakePart(className: string, left: number, width: number) {
  const animation = {
    currentTime: 0,
    effect: { getComputedTiming: () => ({ endTime: 1000 }) },
    pause: vi.fn(),
    finish: vi.fn(),
  };
  const animate = vi.fn((_frames: Keyframe[]) => animation);
  const element = document.createElement('span');
  element.className = className;
  Object.assign(element, {
    getBoundingClientRect: () => new DOMRect(left, 0, width, 3),
    animate,
  });
  return { element, animation, animate };
}

/** A step with its marker at `markerAt`, and with the moon hidden unless it has a width. */
function fakeStep(markerAt: number, moonWidth = 0) {
  const moon = fakePart('ob-moon', 0, moonWidth);
  const marker = fakePart('ob-step-marker', markerAt, 40);
  const part = fakePart('', 0, 300);
  const page = document.createElement('main');
  const content = document.createElement('div');
  content.className = 'ob-content';
  content.append(moon.element, part.element);
  page.append(marker.element, content);
  return { page, moon, marker, part };
}

function move(from: number, to: number) {
  const step = fakeStep(to);
  return { ...step, stop: animateStep(step.page, measureStep(fakeStep(from).page)) };
}

describe('animateStep', () => {
  it.each([
    ['forward', 100, 200],
    ['back', 200, 100],
  ])('stretches the marker %s, past its place and into it', (_, from, to) => {
    const { marker } = move(from, to);
    /** Both edges of the marker in every frame. */
    const edges = (marker.animate.mock.calls[0]?.[0] ?? []).map(({ transform }) => {
      const [x, scale] = /translateX\((.+)px\) scaleX\((.+)\)/
        .exec(String(transform))!
        .slice(1)
        .map(Number) as [number, number];
      return { left: to + x, right: to + x + 40 * scale };
    });
    expect(edges[0]).toEqual({ left: from, right: from + 40 });
    expect(edges.at(-1)?.left).toBeCloseTo(to, 0);
    expect(edges.at(-1)?.right).toBeCloseTo(to + 40, 0);

    const widths = edges.map(({ left, right }) => right - left);
    expect(Math.max(...widths)).toBeGreaterThan(60);
    expect(Math.min(...widths)).toBeGreaterThan(20);
    // How far its front edge runs past its place.
    const overshoot =
      to > from
        ? Math.max(...edges.map(({ right }) => right)) - (to + 40)
        : to - Math.min(...edges.map(({ left }) => left));
    expect(overshoot).toBeGreaterThan(3);
  });

  it('brings the page in from the side the step is on', () => {
    const firstFrame = ({ part }: ReturnType<typeof move>) => part.animate.mock.calls[0]?.[0][0];
    expect(firstFrame(move(100, 200))).toEqual({ transform: 'translateX(64px)', opacity: 0 });
    expect(firstFrame(move(200, 100))).toEqual({ transform: 'translateX(-64px)', opacity: 0 });
  });

  it('glides the moon only between steps that both show it', () => {
    for (const [before, after, times] of [
      [80, 60, 1],
      [0, 60, 0],
      [80, 0, 0],
    ] as const) {
      const step = fakeStep(200, after);
      animateStep(step.page, measureStep(fakeStep(100, before).page));
      expect(step.moon.animate).toHaveBeenCalledTimes(times);
    }
  });

  it('waits for a slow frame instead of skipping ahead, then lets go', () => {
    const { animation } = move(100, 200).marker;
    expect(animation.pause).toHaveBeenCalled();
    drawAt(5000);
    expect(animation.currentTime).toBe(0);
    drawAt(5016);
    expect(animation.currentTime).toBe(16);
    drawAt(5216);
    expect(animation.currentTime).toBe(16 + 34);
    for (let now = 5232; nextFrame && now < 9000; now += 16) {
      expect(animation.finish).not.toHaveBeenCalled();
      drawAt(now);
    }
    expect(animation.finish).toHaveBeenCalled();
    expect(nextFrame).toBeUndefined();
  });

  it('stops when the next step cuts it short', () => {
    const { marker, part, stop } = move(100, 200);
    drawAt(5000);
    stop?.();
    expect(marker.animation.finish).toHaveBeenCalled();
    expect(part.animation.finish).toHaveBeenCalled();
    expect(nextFrame).toBeUndefined();
  });
});
