import { defineContentScript } from 'wxt/utils/define-content-script';
import { readSiteEnabledHint } from '../core/site-hint';
import { startYouTubePageWorld } from '../sites/youtube/page-world';
import { YOUTUBE_EXCLUDE_MATCHES, YOUTUBE_MATCHES } from '../sites/youtube/urls';

export default defineContentScript({
  exclude: ['safari'],
  matches: [...YOUTUBE_MATCHES],
  excludeMatches: [...YOUTUBE_EXCLUDE_MATCHES],
  runAt: 'document_start',
  world: 'MAIN',
  main() {
    startYouTubePageWorld(globalThis, document, {
      startActive: readSiteEnabledHint('youtube', true),
    });
  },
});
