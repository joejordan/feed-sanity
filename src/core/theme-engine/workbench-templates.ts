// Curated starter templates for the in-extension Live Theme Workbench.
// Kept in a dedicated module outside `src/core/theming.ts` so content scripts
// never parse or retain multi-pass GLSL template strings during page boot.

import type { ThemeSpec } from './types';
import { defineTheme } from './compiler';
import { THEME_SPEC_FORMAT, THEME_SPEC_VERSION } from './types';

export interface WorkbenchTemplate {
  readonly id: string;
  readonly name: string;
  readonly tagline: string;
  readonly spec: ThemeSpec;
}

/** Curated starter templates for the in-extension Live Theme Workbench. */
export const WORKBENCH_TEMPLATES: readonly WorkbenchTemplate[] = [
  {
    id: 'classic-editorial',
    name: 'Classic Editorial Layout',
    tagline: 'Tier 1 layout tokens + portable @fs-* CSS (0 canvases)',
    spec: defineTheme({
      format: THEME_SPEC_FORMAT,
      schemaVersion: THEME_SPEC_VERSION,
      id: 'classic-editorial',
      meta: {
        name: 'Classic Editorial',
        description: 'Crisp compact cards, square avatars, and accent banner across every site.',
      },
      palette: {
        extends: 'warm-paper',
        background: '#e9ebee',
        surface: '#ffffff',
        text: '#1d2129',
        accent: '#3b5998',
      },
      layout: {
        density: 'compact',
        cardRadius: 4,
        avatarShape: 'square',
        feedWidth: 560,
        headerStyle: 'accent',
        borderWidth: 1,
      },
      css: {
        global: '@fs-feed-card { box-shadow: none; }',
      },
    }),
  },
  {
    id: 'starlight-rain',
    name: 'Starlight Rain (Tier 2)',
    tagline: 'Coalesced Canvas 2D glyph rain + stars + glass + spark FX',
    spec: defineTheme({
      format: THEME_SPEC_FORMAT,
      schemaVersion: THEME_SPEC_VERSION,
      id: 'starlight-rain',
      meta: {
        name: 'Starlight Rain',
        description: 'Multi-layer Canvas 2D scene with glyph rain, twinkling stars, and glass.',
      },
      palette: 'midnight-slate',
      params: [
        {
          key: 'density',
          kind: 'number',
          label: 'Rain density',
          min: 0.15,
          max: 0.85,
          step: 0.05,
          defaultValue: 0.38,
        },
      ],
      backdrop: {
        fps: 24,
        intensity: 0.85,
        layers: [
          {
            kind: 'gradient',
            style: 'radial',
            drift: 0.15,
            colors: ['alpha(accent, 0.22)', 'background'],
            x: 0.5,
            y: 0.25,
          },
          {
            kind: 'particles',
            shape: 'star',
            count: 42,
            sizeMin: 1.5,
            sizeMax: 3,
            speed: 0.25,
            angle: 90,
            spread: 180,
            twinkle: true,
            clickBurst: true,
            color: 'text',
            parallax: 0.25,
          },
          {
            kind: 'glyph-rain',
            charset: 'matrix',
            density: '$param.density',
            trailColor: 'accent',
            headColor: 'text',
            opacity: 0.65,
          },
        ],
      },
      material: 'glass',
      interactions: 'spark',
    }),
  },
  {
    id: 'plasma-vortex',
    name: 'Plasma Vortex (WebGL 2)',
    tagline: 'Multi-pass ping-pong FBO WebGL 2 shader + noise atlas + prism',
    spec: defineTheme({
      format: THEME_SPEC_FORMAT,
      schemaVersion: THEME_SPEC_VERSION,
      id: 'plasma-vortex',
      meta: {
        name: 'Plasma Vortex',
        description:
          'WebGL 2 multi-pass shader with procedural noise, trailing feedback, and Prism.',
      },
      palette: 'prism-aurora',
      params: [
        {
          key: 'swirl',
          kind: 'number',
          label: 'Swirl',
          min: 0.3,
          max: 2.5,
          step: 0.1,
          defaultValue: 1.2,
        },
      ],
      resources: {
        noise: {
          kind: 'noise-atlas',
          size: 128,
          channels: {
            r: { kind: 'fbm', scale: 5, octaves: 3 },
            g: { kind: 'voronoi', scale: 6 },
          },
        },
      },
      backdrop: {
        fps: 24,
        intensity: 0.9,
        buffers: [
          {
            id: 'trail',
            pingPong: true,
            scale: 0.35,
            textures: { noise: 'noise' },
            fragment: `void mainImage(out vec4 fragColor, in vec2 fragCoord) {
  vec2 uv = fragCoord / u_resolution;
  vec4 prev = texture2D(u_prev, uv) * 0.9;
  float n = texture2D(u_noise, uv * 1.4 + vec2(u_time * 0.03, -u_time * 0.02)).r;
  vec2 p = uv - u_pointer.xy;
  float spot = exp(-dot(p, p) * 28.0) * u_pointer.z;
  vec3 col = mix(u_accent, u_accent2, n) * (0.14 + spot * 0.65);
  fragColor = vec4(max(prev.rgb, col), 1.0);
}`,
          },
        ],
        layers: [
          {
            kind: 'shader',
            renderScale: 0.5,
            textures: { noise: 'noise', trail: 'trail' },
            fragment: `void mainImage(out vec4 fragColor, in vec2 fragCoord) {
  vec2 uv = fragCoord / u_resolution;
  vec2 p = (uv - 0.5) * vec2(u_resolution.x / max(u_resolution.y, 1.0), 1.0);
  float r = length(p);
  float a = atan(p.y, p.x) + u_time * 0.18 + r * 3.0 * u_swirl;
  float w = fbm2(vec2(cos(a), sin(a)) * 2.2 + r * 3.5 - u_time * 0.12);
  vec3 base = mix(u_bg, u_accent * 0.45, smoothstep(-0.3, 0.7, w));
  vec3 trail = texture2D(u_trail, uv).rgb;
  fragColor = vec4(base + trail * 0.75, 1.0);
}`,
            fallback: [
              {
                kind: 'gradient',
                style: 'radial',
                drift: 0.2,
                colors: ['alpha(accent, 0.3)', 'background'],
              },
            ],
          },
        ],
      },
      material: 'prism',
      interactions: 'supernova',
    }),
  },
];
