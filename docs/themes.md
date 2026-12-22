# Authoring Live Themes (`ThemeSpec` v2)

Feed Sanity themes use a single self-contained `.fstheme.json` format (`ThemeSpec` v2) validated locally against [`docs/schemas/fstheme.schema.json`](./schemas/fstheme.schema.json).

Every theme runs across Facebook, X, YouTube, Hacker News, Truth Social, Instagram, Reddit, and Gmail with zero runtime `eval`, strict Trusted Types compliance, automatic WCAG contrast checking, and progressive rendering tiers:

| Tier | Runtime Cost | What You Author |
| --- | --- | --- |
| **Tier 1 — Tokens & Layout** | `0` canvases (pure CSS) | `palette`, `typography`, `layout`, `chrome`, `css` (`@fs-*` portable targets) |
| **Tier 2 — Live Scenes & Materials** | `1` coalesced Canvas 2D | `backdrop.layers` (`gradient`, `pattern`, `particles`, `glyph-rain`, `waves`, `grid`, `rays`, `silhouette`), `resources`, `signals`, `material`, `interactions` |
| **Tier 3 — WebGL 2 Multi-Pass Shaders** | `1` WebGL 2 canvas (WebGL 1 + Tier 2 fallback) | `backdrop.buffers` (ping-pong FBOs) + `shader` layer with procedural `resources`, `params`, and `signals` |

You can author, live-preview, validate, and export `.fstheme.json` files directly inside the extension under **Appearance → Advanced → Live Theme Workbench (ThemeSpec v2)**.

---

## Tier 1: Classic Editorial (0 Canvases, Pure CSS)

Uses palette inheritance (`extends`), cross-site `layout` tokens, and portable `@fs-*` CSS selectors that compile to each site's semantic surfaces automatically.

```json
{
  "$schema": "./schemas/fstheme.schema.json",
  "format": "feed-sanity-theme",
  "schemaVersion": 2,
  "id": "classic-editorial",
  "meta": {
    "name": "Classic Editorial",
    "description": "Crisp compact cards, square avatars, and accent banner across every site."
  },
  "palette": {
    "extends": "warm-paper",
    "background": "#e9ebee",
    "surface": "#ffffff",
    "text": "#1d2129",
    "accent": "#3b5998"
  },
  "typography": {
    "preset": "system",
    "scale": 0.96,
    "lineHeight": 1.4
  },
  "layout": {
    "density": "compact",
    "cardRadius": 4,
    "avatarShape": "square",
    "feedWidth": 560,
    "headerStyle": "accent",
    "borderWidth": 1
  },
  "css": {
    "global": "@fs-feed-card { box-shadow: none; }"
  }
}
```

### Supported Portable `@fs-*` Selectors

- `@fs-feed-card` — post / tweet / thread cards
- `@fs-card` — secondary panels and leaf cards
- `@fs-column` — left/right rail columns
- `@fs-popup` — menus, popovers, dialogs
- `@fs-cta` — primary buttons
- `@fs-input` — search and composer inputs
- `@fs-header` — top navigation bar / banner

---

## Tier 2: Starlight Rain (Coalesced Canvas 2D + Auto-Generated Tuners)

Combines multiple 2D layers into a single coalesced Canvas 2D host, declares a theme-wide `params` slider (automatically rendered in **Customize Effects** with instant zero-recompile preview), and pairs a glass material with WAAPI click sparks.

```json
{
  "$schema": "./schemas/fstheme.schema.json",
  "format": "feed-sanity-theme",
  "schemaVersion": 2,
  "id": "starlight-rain",
  "meta": {
    "name": "Starlight Rain",
    "description": "Multi-layer Canvas 2D scene with glyph rain, twinkling stars, and frosted glass."
  },
  "palette": "midnight-slate",
  "params": [
    {
      "key": "density",
      "kind": "number",
      "label": "Rain density",
      "group": "Atmosphere",
      "min": 0.15,
      "max": 0.85,
      "step": 0.05,
      "defaultValue": 0.38
    }
  ],
  "backdrop": {
    "fps": 24,
    "intensity": 0.85,
    "layers": [
      {
        "kind": "gradient",
        "style": "radial",
        "drift": 0.15,
        "colors": ["alpha(accent, 0.22)", "background"],
        "x": 0.5,
        "y": 0.25
      },
      {
        "kind": "particles",
        "shape": "star",
        "count": 42,
        "sizeMin": 1.5,
        "sizeMax": 3,
        "speed": 0.25,
        "angle": 90,
        "spread": 180,
        "twinkle": true,
        "clickBurst": true,
        "color": "text",
        "parallax": 0.25
      },
      {
        "kind": "glyph-rain",
        "charset": "matrix",
        "density": "$param.density",
        "trailColor": "accent",
        "headColor": "text",
        "opacity": 0.65
      }
    ]
  },
  "material": "glass",
  "interactions": "spark"
}
```

---

## Tier 3: Plasma Vortex (WebGL 2 Multi-Pass Ping-Pong FBO + Noise Atlas)

Runs on WebGL 2 by default (with automatic WebGL 1 fallback, static GLSL validation, slow-frame watchdog, and declarative Tier 2 `fallback` layers). User `params` become typed `u_<key>` uniforms updated live without recompiling shaders.

```json
{
  "$schema": "./schemas/fstheme.schema.json",
  "format": "feed-sanity-theme",
  "schemaVersion": 2,
  "id": "plasma-vortex",
  "meta": {
    "name": "Plasma Vortex",
    "description": "WebGL 2 multi-pass shader with procedural noise atlas, trailing feedback, and Prism."
  },
  "palette": "prism-aurora",
  "params": [
    {
      "key": "swirl",
      "kind": "number",
      "label": "Swirl",
      "min": 0.3,
      "max": 2.5,
      "step": 0.1,
      "defaultValue": 1.2
    }
  ],
  "resources": {
    "noise": {
      "kind": "noise-atlas",
      "size": 128,
      "channels": {
        "r": { "kind": "fbm", "scale": 5, "octaves": 3 },
        "g": { "kind": "voronoi", "scale": 6 }
      }
    }
  },
  "backdrop": {
    "fps": 24,
    "intensity": 0.9,
    "buffers": [
      {
        "id": "trail",
        "pingPong": true,
        "scale": 0.35,
        "textures": { "noise": "noise" },
        "fragment": "void mainImage(out vec4 fragColor, in vec2 fragCoord) {\n  vec2 uv = fragCoord / u_resolution;\n  vec4 prev = texture2D(u_prev, uv) * 0.9;\n  float n = texture2D(u_noise, uv * 1.4 + vec2(u_time * 0.03, -u_time * 0.02)).r;\n  vec2 p = uv - u_pointer.xy;\n  float spot = exp(-dot(p, p) * 28.0) * u_pointer.z;\n  vec3 col = mix(u_accent, u_accent2, n) * (0.14 + spot * 0.65);\n  fragColor = vec4(max(prev.rgb, col), 1.0);\n}"
      }
    ],
    "layers": [
      {
        "kind": "shader",
        "renderScale": 0.5,
        "textures": { "noise": "noise", "trail": "trail" },
        "fragment": "void mainImage(out vec4 fragColor, in vec2 fragCoord) {\n  vec2 uv = fragCoord / u_resolution;\n  vec2 p = (uv - 0.5) * vec2(u_resolution.x / max(u_resolution.y, 1.0), 1.0);\n  float r = length(p);\n  float a = atan(p.y, p.x) + u_time * 0.18 + r * 3.0 * u_swirl;\n  float w = fbm2(vec2(cos(a), sin(a)) * 2.2 + r * 3.5 - u_time * 0.12);\n  vec3 base = mix(u_bg, u_accent * 0.45, smoothstep(-0.3, 0.7, w));\n  vec3 trail = texture2D(u_trail, uv).rgb;\n  fragColor = vec4(base + trail * 0.75, 1.0);\n}",
        "fallback": [
          {
            "kind": "gradient",
            "style": "radial",
            "drift": 0.2,
            "colors": ["alpha(accent, 0.3)", "background"]
          }
        ]
      }
    ]
  },
  "material": "prism",
  "interactions": "supernova"
}
```

### Built-In Shader Uniforms & Helpers

Every `fragment` pass automatically receives:

- `u_time` (`float`), `u_delta` (`float`), `u_frame` (`float`), `u_resolution` (`vec2`)
- `u_pointer` (`vec4`: `xy` normalized `0..1`, `z` presence `0..1`, `w` interactive `0` or `1`), `u_pointerVel` (`vec2`)
- `u_scroll` (`vec2`: scroll `y` and velocity), `u_click` (`vec4`: latest click `xy`, age, strength), `u_clicks` (`vec4[4]`), `u_typing` (`float`)
- `u_bg`, `u_surface`, `u_text`, `u_border`, `u_accent`, `u_accent2`, `u_danger` (`vec3` sRGB `0..1`), `u_isDark` (`float`)
- `u_dayPhase`, `u_moonPhase`, `u_lunarTide` (`float`)
- `u_prev` (`sampler2D`, automatically bound on `pingPong: true` buffer passes)
- `u_<paramKey>` for every declared `number` / `boolean` / `color` theme param
- Built-in GLSL helpers: `hash12`, `hash22`, `snoise`, `fbm`, `fbm2`, `voronoi`, `rot2`, `gauss`, `hsv2rgb`, `iqPalette`, `sdCircle`, `sdBox`, `sdSegment`, `premultiply`
- Standard `texture2D(...)` calls are shimmed cleanly when running on WebGL 2 (`#version 300 es`), or you can author GLSL ES 3.00 directly with `"glslVersion": 300`.
