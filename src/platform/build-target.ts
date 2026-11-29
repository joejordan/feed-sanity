// Which browser this bundle was built for. WXT sets `import.meta.env.BROWSER` and
// Vite folds the comparisons below to literals, so code behind them drops out of
// the bundles that do not need it. `import.meta.env` is guarded because plain Node
// (Playwright importing shared modules) and the userscript build have no BROWSER.

/** WXT's target browser (`chrome`, `firefox`, `safari`), or `''` outside a WXT build. */
export const BUILD_BROWSER: string =
  typeof import.meta.env === 'undefined' ? '' : (import.meta.env.BROWSER ?? '');

/** True in the Safari build. */
export const SAFARI_BUILD =
  typeof import.meta.env !== 'undefined' && import.meta.env.BROWSER === 'safari';
