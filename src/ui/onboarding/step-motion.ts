/** Motion between the guide's steps. The caller skips it under reduced motion. */

/** How long the moon takes to reach its place on the next step. */
const MOON_TRAVEL: KeyframeAnimationOptions = {
  duration: 700,
  easing: 'cubic-bezier(0.3, 0, 0.1, 1)',
};

interface Spring {
  /** How hard it pulls: higher gets there sooner. */
  readonly speed: number;
  /** Below 1 it runs past its end and swings back, further the lower it is. */
  readonly damping: number;
}

/** The marker's front edge sets off first and its back edge catches up, which stretches it. */
const MARKER_FRONT: Spring = { speed: 18, damping: 0.6 };
const MARKER_BACK: Spring = { speed: 8.5, damping: 0.72 };
const PAGE: Spring = { speed: 14, damping: 0.7 };

const PAGE_TRAVEL_PX = 64;
/** How much later each part of the page sets off than the one above it. */
const PAGE_STAGGER_MS = 45;

/** Long enough for every spring above to come to rest. */
const SPRING_MS = 1000;
const SPRING_FRAMES = 60;

/** The most one drawn frame moves things on by: real time down to 30 frames a second. */
const MAX_FRAME_MS = 34;

/** How far a spring has come, from 0 to 1 and briefly past it, `seconds` after its release. */
function springAt({ speed, damping }: Spring, seconds: number): number {
  const decay = speed * damping;
  const swing = speed * Math.sqrt(1 - damping ** 2);
  const angle = swing * seconds;
  return 1 - Math.exp(-decay * seconds) * (Math.cos(angle) + (decay / swing) * Math.sin(angle));
}

/** Spelled out frame by frame because Safari 17.0 has no `linear()` easing to hold a spring. */
function springFrames(frameAt: (seconds: number) => Keyframe): Keyframe[] {
  return Array.from({ length: SPRING_FRAMES + 1 }, (_, index) =>
    frameAt((index / SPRING_FRAMES) * (SPRING_MS / 1000)),
  );
}

/** Glides the moon over from where it hung on the step before. */
function glideMoon(moon: Element | null, from: DOMRect | undefined, to: DOMRect | undefined) {
  // It has no size where it is hidden: in short windows and behind a Live Theme's scene.
  if (!from?.width || !to?.width) {
    return;
  }
  const x = from.left + from.width / 2 - (to.left + to.width / 2);
  const y = from.top + from.height / 2 - (to.top + to.height / 2);
  return moon?.animate?.(
    { transform: [`translate(${x}px, ${y}px) scale(${from.width / to.width})`, 'none'] },
    MOON_TRAVEL,
  );
}

/** Stretches the step marker over from the step before, and lets it swing into place. */
function slideMarker(marker: Element, from: DOMRect, to: DOMRect) {
  const [leftSpring, rightSpring] =
    to.left > from.left ? [MARKER_BACK, MARKER_FRONT] : [MARKER_FRONT, MARKER_BACK];
  const frameAt = (seconds: number): Keyframe => {
    // Both edges as distances from where they come to rest.
    const left = (from.left - to.left) * (1 - springAt(leftSpring, seconds));
    const right = (from.right - to.right) * (1 - springAt(rightSpring, seconds));
    return {
      transform: `translateX(${left}px) scaleX(${(to.width + right - left) / to.width})`,
    };
  };
  return marker.animate?.(springFrames(frameAt), SPRING_MS);
}

/** Brings in the parts of a step from the right (1) or the left (-1), the top one first. */
function slidePage(parts: Iterable<Element>, side: 1 | -1) {
  const frames = springFrames((seconds) => {
    const progress = springAt(PAGE, seconds);
    return {
      transform: `translateX(${side * PAGE_TRAVEL_PX * (1 - progress)}px)`,
      // Solid well before it stops, so the page is never blank for long.
      opacity: Math.min(2 * progress, 1),
    };
  });
  return Array.from(parts, (part, index) =>
    part.animate?.(frames, {
      duration: SPRING_MS,
      delay: index * PAGE_STAGGER_MS,
      fill: 'backwards',
    }),
  );
}

/**
 * Moves `animations` on with each frame that gets drawn instead of with the clock. Drawing a step
 * for the first time can hold the window up for a fifth of a second. On the clock, most of a
 * spring would be over before anyone saw it. Returns a function that ends them early, with
 * everything in its resting place.
 */
function playByFrame(animations: readonly Animation[]): () => void {
  for (const animation of animations) {
    animation.pause();
  }
  const ends = animations.map(({ effect }) => Number(effect?.getComputedTiming().endTime));
  const end = Math.max(0, ...ends);
  let time = 0;
  let last: number | undefined;
  let nextFrame = 0;
  const stop = (): void => {
    cancelAnimationFrame(nextFrame);
    for (const animation of animations) {
      animation.finish();
    }
  };
  const drawNext = (now: number): void => {
    time += Math.min(now - (last ?? now), MAX_FRAME_MS);
    last = now;
    if (time >= end) {
      stop();
      return;
    }
    // One that is past its own end no longer shows.
    for (const animation of animations) {
      animation.currentTime = time;
    }
    nextFrame = requestAnimationFrame(drawNext);
  };
  nextFrame = requestAnimationFrame(drawNext);
  return stop;
}

/** Where the parts that travel between steps are. */
export interface StepPlaces {
  readonly moon: DOMRect | undefined;
  readonly marker: DOMRect | undefined;
}

const findMoon = (page: Element) => page.querySelector('.ob-moon');
const findMarker = (page: Element) => page.querySelector('.ob-step-marker');

export function measureStep(page: Element): StepPlaces {
  return {
    moon: findMoon(page)?.getBoundingClientRect(),
    marker: findMarker(page)?.getBoundingClientRect(),
  };
}

/**
 * Moves the guide on to the step just rendered in `page`, given where things were on the one
 * before. Returns a function that ends the motion early.
 */
export function animateStep(page: Element, from: StepPlaces): (() => void) | undefined {
  const to = measureStep(page);
  const marker = findMarker(page);
  if (!marker || !from.marker || !to.marker) {
    return;
  }
  const animations = [
    glideMoon(findMoon(page), from.moon, to.moon),
    slideMarker(marker, from.marker, to.marker),
    ...slidePage(
      page.querySelectorAll('.ob-content > :not(.ob-moon)'),
      to.marker.left > from.marker.left ? 1 : -1,
    ),
  ];
  return playByFrame(animations.filter((animation) => !!animation));
}
