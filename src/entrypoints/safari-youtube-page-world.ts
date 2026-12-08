import { defineUnlistedScript } from 'wxt/utils/define-unlisted-script';
import { readSiteEnabledHint } from '../core/site-hint';
import { isExcludedUrl } from '../core/urls';
import { startYouTubePageWorld } from '../sites/youtube/page-world';
import { YOUTUBE_EXCLUDE_MATCHES } from '../sites/youtube/urls';

// Safari MAIN-world entrypoint registered at `document_start` via
// `browser.scripting.registerContentScripts` (with on-demand `executeScript` fallback).
export default defineUnlistedScript({
  include: ['safari'],
  main() {
    if (isExcludedUrl(location.href, YOUTUBE_EXCLUDE_MATCHES)) {
      return;
    }
    startYouTubePageWorld(globalThis, document, {
      startActive: readSiteEnabledHint('youtube', true),
    });
  },
});
