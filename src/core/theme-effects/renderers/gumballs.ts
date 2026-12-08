// The gumball pile at the bottom of the Penny Candy scene: a small rigid-body
// world of circles that fall, bounce, knock into each other, settle into a heap
// and give way when the pointer is pushed through them.
//
// It is plain arithmetic with no canvas or DOM in it, so it can be stepped in a
// test. Once every ball has come to rest the world goes quiet and costs nothing
// until something disturbs it.

import type { RandomSource } from '../digital-rain/math';
import { clamp, createRandom } from '../digital-rain/math';

export interface Gumball {
  x: number;
  y: number;
  vx: number;
  vy: number;
  readonly r: number;
  /** Index into the scene's sweet colours. */
  readonly tone: number;
}

/** A ball as the solver sees it: `propped` is set for one step when something below holds it up. */
interface Body extends Gumball {
  propped: boolean;
}

export interface GumballPointer {
  readonly x: number;
  readonly y: number;
  /** Pointer speed in CSS px per second. */
  readonly vx: number;
  readonly vy: number;
}

export interface GumballWorld {
  readonly balls: readonly Gumball[];
  /** True while nothing is moving. */
  readonly quiet: boolean;
  /** True from the moment the pile bursts until the last ball has left the screen. */
  readonly bursting: boolean;
  /** Sets the floor and walls. Balls left outside are brought back in. */
  resize: (width: number, height: number) => void;
  /** Throws `count` balls up and out from a point, as a click does. */
  toss: (x: number, y: number, count: number) => void;
  /**
   * Lets `count` balls fall in from above the top edge, down the side gutters. `depth`
   * is how far above the edge they start, as a share of the height: a deep pour arrives
   * spread out over a second, a shallow one lands at once.
   */
  pour: (count: number, depth?: number) => void;
  /** Advances the world by `dt` seconds. */
  step: (dt: number, pointer: GumballPointer | null) => void;
  /** Runs the world forward until it rests, for a frame that will never be followed by another. */
  settle: () => void;
  clear: () => void;
}

const GRAVITY = 1900;
const FLOOR_BOUNCE = 0.42;
const WALL_BOUNCE = 0.4;
const BALL_BOUNCE = 0.22;
/** Below this closing speed a contact is treated as resting, so a heap does not buzz. */
const REST_SPEED = 60;
/** Overlap left uncorrected, which keeps touching balls from jittering apart and back. */
const SLOP = 0.4;
/** Rolling and contact drag per step. */
const FLOOR_GRIP = 0.985;
const CONTACT_GRIP = 0.9;
const SOLVER_PASSES = 3;
const STEP_SECONDS = 1 / 60;
const MAX_STEPS_PER_FRAME = 3;
/** The world goes quiet after this many steps in a row with nothing moving faster than `QUIET_SPEED`. */
const QUIET_STEPS = 24;
const QUIET_SPEED = 14;
/** Radius of the space the pointer clears as it passes through the pile. */
export const POINTER_RADIUS = 36;
const MIN_RADIUS = 9;
const RADIUS_RANGE = 7;
/** The most simulated time a still frame will spend settling a pile: eight seconds of falling. */
const SETTLE_STEP_LIMIT = 480;
/** Each side gutter, where a feed leaves the floor open, as a share of the width. */
export const GUTTER_WIDTH = 0.27;

/** How many balls fit along a floor `width` px wide before the pile bursts. */
export function gumballCapacity(width: number): number {
  return Math.round(clamp(width / 15, 36, 96));
}

/** A random place in one of the two side gutters of a strip `width` wide. */
export function gutterX(rand: RandomSource, width: number): number {
  const inset = rand() * GUTTER_WIDTH * width;
  return rand() < 0.5 ? inset : width - inset;
}

/** A world of gumballs in `tones` colours. The same seed always plays out the same way. */
export function createGumballWorld(seed: number, tones: number): GumballWorld {
  const rand = createRandom(seed);
  const balls: Body[] = [];
  let width = 0;
  let height = 0;
  let quiet = true;
  let calm = 0;
  let carry = 0;
  let bursting = false;

  const wake = (): void => {
    quiet = false;
    calm = 0;
  };

  /** Too many to hold: every ball is flung upward and falls away through the floor. */
  const burst = (): void => {
    bursting = true;
    for (const ball of balls) {
      ball.vx = (rand() - 0.5) * 900;
      ball.vy = -(650 + rand() * 750);
    }
    wake();
  };

  /** Adds `count` balls, each placed and thrown by `launch`, and bursts the pile if that overfills it. */
  const add = (
    count: number,
    launch: () => readonly [x: number, y: number, vx: number, vy: number],
  ): void => {
    if (bursting || width <= 0) {
      return;
    }
    for (let i = 0; i < count; i++) {
      const [x, y, vx, vy] = launch();
      balls.push({
        x,
        y,
        vx,
        vy,
        r: MIN_RADIUS + rand() * RADIUS_RANGE,
        tone: Math.floor(rand() * tones),
        propped: false,
      });
    }
    wake();
    if (balls.length > gumballCapacity(width)) {
      burst();
    }
  };

  const collide = (): void => {
    for (let i = 0; i < balls.length; i++) {
      const a = balls[i];
      if (!a) {
        continue;
      }
      for (let j = i + 1; j < balls.length; j++) {
        const b = balls[j];
        if (!b) {
          continue;
        }
        const reach = a.r + b.r;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        if (dx >= reach || dx <= -reach || dy >= reach || dy <= -reach) {
          continue;
        }
        const distSq = dx * dx + dy * dy;
        if (distSq >= reach * reach) {
          continue;
        }
        // Two balls made on the same spot have no direction to part in, so pick one.
        const dist = Math.sqrt(distSq) || 0.01;
        const nx = distSq > 0 ? dx / dist : 1;
        const ny = distSq > 0 ? dy / dist : 0;
        const push = Math.max(0, reach - dist - SLOP) / 2;
        a.x -= nx * push;
        a.y -= ny * push;
        b.x += nx * push;
        b.y += ny * push;
        const closing = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny;
        if (closing < 0) {
          const bounce = closing < -REST_SPEED ? BALL_BOUNCE : 0;
          const impulse = (-(1 + bounce) * closing) / 2;
          a.vx -= impulse * nx;
          a.vy -= impulse * ny;
          b.vx += impulse * nx;
          b.vy += impulse * ny;
        }
        a.vx *= CONTACT_GRIP;
        b.vx *= CONTACT_GRIP;
        // Whichever ball is on top is being held up by the other.
        if (ny > 0.3) {
          a.propped = true;
        } else if (ny < -0.3) {
          b.propped = true;
        }
      }
    }
  };

  const contain = (): void => {
    for (const ball of balls) {
      if (ball.x < ball.r) {
        ball.x = ball.r;
        ball.vx = Math.abs(ball.vx) * WALL_BOUNCE;
      } else if (ball.x > width - ball.r) {
        ball.x = width - ball.r;
        ball.vx = -Math.abs(ball.vx) * WALL_BOUNCE;
      }
      if (ball.y > height - ball.r) {
        ball.y = height - ball.r;
        ball.vy = ball.vy > REST_SPEED ? -ball.vy * FLOOR_BOUNCE : 0;
        ball.vx *= FLOOR_GRIP;
      }
    }
  };

  const shove = (pointer: GumballPointer): void => {
    for (const ball of balls) {
      const reach = ball.r + POINTER_RADIUS;
      const dx = ball.x - pointer.x;
      const dy = ball.y - pointer.y;
      const distSq = dx * dx + dy * dy;
      if (distSq >= reach * reach) {
        continue;
      }
      const dist = Math.sqrt(distSq) || 0.01;
      const nx = dx / dist;
      const ny = dy / dist;
      const depth = reach - dist;
      ball.x += nx * depth * 0.5;
      ball.y += ny * depth * 0.5;
      // The ball takes on some of the hand's own speed and is nudged out of its way.
      ball.vx += (pointer.vx * 0.5 - ball.vx) * 0.35 + nx * depth * 9;
      ball.vy += (pointer.vy * 0.5 - ball.vy) * 0.35 + ny * depth * 9;
      wake();
    }
  };

  const advance = (dt: number, pointer: GumballPointer | null): void => {
    for (const ball of balls) {
      ball.vy += GRAVITY * dt;
      ball.x += ball.vx * dt;
      ball.y += ball.vy * dt;
      ball.propped = false;
    }
    if (bursting) {
      // Flung balls touch nothing: each is gone once it has dropped past the floor.
      for (let i = balls.length - 1; i >= 0; i--) {
        const ball = balls[i];
        if (ball && ball.y - ball.r > height + 40) {
          balls.splice(i, 1);
        }
      }
      if (balls.length === 0) {
        bursting = false;
        quiet = true;
      }
      return;
    }
    if (pointer) {
      shove(pointer);
    }
    for (let pass = 0; pass < SOLVER_PASSES; pass++) {
      collide();
      contain();
    }
    let fastest = 0;
    for (const ball of balls) {
      // A ball resting on another would otherwise keep the little speed gravity adds each step.
      if (ball.propped && Math.abs(ball.vy) < REST_SPEED) {
        ball.vy = 0;
      }
      fastest = Math.max(fastest, Math.abs(ball.vx), Math.abs(ball.vy));
    }
    if (fastest < QUIET_SPEED) {
      calm += 1;
      if (calm >= QUIET_STEPS) {
        quiet = true;
        for (const ball of balls) {
          ball.vx = 0;
          ball.vy = 0;
        }
      }
    } else {
      calm = 0;
    }
  };

  return {
    balls,
    get quiet() {
      return quiet;
    },
    get bursting() {
      return bursting;
    },
    resize(nextWidth, nextHeight) {
      if (nextWidth === width && nextHeight === height) {
        return;
      }
      width = nextWidth;
      height = nextHeight;
      if (balls.length > 0) {
        wake();
      }
    },
    toss(x, y, count) {
      add(count, () => {
        const angle = -Math.PI / 2 + (rand() - 0.5) * 1.9;
        const speed = 260 + rand() * 420;
        return [
          clamp(x + (rand() - 0.5) * 18, 20, width - 20),
          Math.min(y, height - 20) + (rand() - 0.5) * 12,
          Math.cos(angle) * speed,
          Math.sin(angle) * speed,
        ];
      });
    },
    pour(count, depth = 0.7) {
      add(count, () => [
        gutterX(rand, width),
        -20 - rand() * height * depth,
        (rand() - 0.5) * 120,
        rand() * 200,
      ]);
    },
    step(dt, pointer) {
      if (width <= 0 || height <= 0 || balls.length === 0) {
        return;
      }
      if (quiet) {
        // A resting pile only needs looking at when the pointer reaches into it.
        if (!pointer) {
          return;
        }
        shove(pointer);
        if (quiet) {
          return;
        }
      }
      carry = Math.min(carry + dt, STEP_SECONDS * MAX_STEPS_PER_FRAME);
      while (carry >= STEP_SECONDS && !quiet) {
        advance(STEP_SECONDS, pointer);
        carry -= STEP_SECONDS;
      }
    },
    settle() {
      for (let i = 0; i < SETTLE_STEP_LIMIT && !quiet && balls.length > 0; i++) {
        advance(STEP_SECONDS, null);
      }
      quiet = true;
    },
    clear() {
      balls.length = 0;
      bursting = false;
      quiet = true;
      calm = 0;
      carry = 0;
    },
  };
}
