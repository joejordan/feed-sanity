/**
 * True in the build that ships through the App Store (Safari). Apple's App Review
 * Guidelines forbid saving media from third-party sites (5.2.3) and restrict links
 * to payment pages (3.1.1), so that build leaves out video and story download and
 * the support button.
 *
 * Same test as `SAFARI_BUILD` in `build-target.ts`, written out again on purpose:
 * the bundler folds this `import.meta.env.BROWSER` comparison to a literal and
 * drops the left-out modules, which it does not do through a re-exported constant.
 */
export const APP_STORE_BUILD =
  typeof import.meta.env !== 'undefined' && import.meta.env.BROWSER === 'safari';
