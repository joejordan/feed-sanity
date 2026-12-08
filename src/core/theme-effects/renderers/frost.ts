// Frost creeping in from a corner of the glass: a haze thickest at the corner
// and fine feathered crystals growing out of it. Painted once into a small canvas.

import type { RandomSource } from '../digital-rain/math';
import type { Rgb } from './palette';
import { createRandom } from '../digital-rain/math';
import { rgbCss } from './palette';

/** Edge of one corner of frost, in CSS px. */
export const FROST_SIZE = 190;
const MAX_DEPTH = 3;
/** Barbs along each side of a feather, per 10 px of stem. */
const BARBS_PER_10PX = 2.6;

/**
 * Grows one feather of ice: a stem with short barbs swept back along both
 * sides, longest in the middle. Longer feathers sprout smaller ones.
 */
function growFeather(
  g: CanvasRenderingContext2D,
  rand: RandomSource,
  x: number,
  y: number,
  angle: number,
  length: number,
  depth: number,
): void {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  g.moveTo(x, y);
  g.lineTo(x + cos * length, y + sin * length);
  const barbs = Math.max(3, Math.round((length / 10) * BARBS_PER_10PX));
  for (let i = 1; i <= barbs; i++) {
    const t = i / (barbs + 1);
    const reach = length * 0.3 * Math.sin(t * Math.PI) * (0.7 + rand() * 0.5);
    const bx = x + cos * length * t;
    const by = y + sin * length * t;
    for (const side of [-1, 1]) {
      const sweep = angle + side * 0.95;
      g.moveTo(bx, by);
      g.lineTo(bx + Math.cos(sweep) * reach, by + Math.sin(sweep) * reach);
    }
  }
  if (depth >= MAX_DEPTH || length < 26) {
    return;
  }
  const side = rand() < 0.5 ? 1 : -1;
  for (const [t, turn] of [
    [0.45, side * 0.7],
    [0.72, -side * 0.6],
    [1, (rand() - 0.5) * 0.7],
  ] as const) {
    growFeather(
      g,
      rand,
      x + cos * length * t,
      y + sin * length * t,
      angle + turn,
      length * (0.44 + rand() * 0.16),
      depth + 1,
    );
  }
}

/**
 * Paints frost into a blank `FROST_SIZE` square, growing out of the corner named
 * by `right` and `bottom`. Each corner takes its own seed, so no two match.
 */
export function paintFrost(
  g: CanvasRenderingContext2D,
  color: Rgb,
  seed: number,
  light: boolean,
  right: boolean,
  bottom: boolean,
): void {
  const rand = createRandom(seed);
  g.save();
  g.translate(right ? FROST_SIZE : 0, bottom ? FROST_SIZE : 0);
  g.scale(right ? -1 : 1, bottom ? -1 : 1);
  const haze = g.createRadialGradient(0, 0, 0, 0, 0, FROST_SIZE * 0.8);
  haze.addColorStop(0, rgbCss(color, light ? 0.62 : 0.5));
  haze.addColorStop(0.3, rgbCss(color, light ? 0.3 : 0.22));
  haze.addColorStop(1, rgbCss(color, 0));
  g.fillStyle = haze;
  g.fillRect(0, 0, FROST_SIZE, FROST_SIZE);

  g.lineCap = 'round';
  g.strokeStyle = rgbCss(color, light ? 0.5 : 0.34);
  g.lineWidth = 0.7;
  g.beginPath();
  const stems = 9;
  for (let i = 0; i < stems; i++) {
    const angle = ((i + 0.2 + rand() * 0.6) / stems) * (Math.PI / 2);
    growFeather(g, rand, 0, 0, angle, FROST_SIZE * (0.2 + rand() * 0.16), 0);
  }
  g.stroke();

  // Specks of ice between the feathers, thinning with distance from the corner.
  g.fillStyle = rgbCss(color, light ? 0.6 : 0.5);
  for (let i = 0; i < 140; i++) {
    const reach = rand() ** 1.8 * FROST_SIZE * 0.7;
    const angle = rand() * (Math.PI / 2);
    g.fillRect(Math.cos(angle) * reach, Math.sin(angle) * reach, 1.1, 1.1);
  }
  g.restore();
}
