import { useEffect, useRef } from 'react';
import type { ThemeEffectsConfig } from '../../core/theme-effects/model';
import type { ThemePalette } from '../../core/theming/types';

/** One bar of light on the water, as custom properties for `.ob-water > span`. */
type WakeBar = Readonly<Record<string, number | string>>;

/** Nearest the horizon first: how wide each is, how far and which way it drifts, and how fast. */
const WAKE_BARS: readonly WakeBar[] = [
  { '--bar': 1, '--drift': 1, '--pace': '3.4s' },
  { '--bar': 0.74, '--drift': -1.3, '--pace': '2.7s' },
  { '--bar': 0.88, '--drift': 1, '--pace': '3.9s' },
  { '--bar': 0.6, '--drift': -1.6, '--pace': '3.1s' },
  { '--bar': 0.7, '--drift': 1.4, '--pace': '2.5s' },
  { '--bar': 0.46, '--drift': -1.2, '--pace': '3.6s' },
  { '--bar': 0.36, '--drift': 1, '--pace': '2.9s' },
];

/** The water under the moon. How much it moves follows `data-step` and `data-mode` on the page. */
export function Water() {
  return (
    <div className="ob-water" aria-hidden="true">
      {WAKE_BARS.map((bar) => (
        <span key={bar['--bar']} style={bar} />
      ))}
    </div>
  );
}

/** A Live Theme's moving scene, behind the guide. */
export function LiveScene({
  effects,
  palette,
}: {
  readonly effects: ThemeEffectsConfig;
  readonly palette: ThemePalette | null;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let unmount: (() => void) | undefined;
    let alive = true;
    void import('./scene-preview').then(
      ({ mountScenePreview }) => {
        if (alive && ref.current) {
          unmount = mountScenePreview(ref.current, effects, palette);
        }
      },
      // Without the scene, the window keeps the theme's colors.
      () => undefined,
    );
    return () => {
      alive = false;
      unmount?.();
    };
  }, [effects, palette]);
  return (
    <div ref={ref} className="ob-scene" aria-hidden="true" style={{ opacity: effects.intensity }} />
  );
}
