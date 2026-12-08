import type { DomEnvironment } from '../../core/dom-env';
import type { Locate } from '../../core/locator';
import type { SiteVideo } from '../shared/videos';
import { SiteVideos } from '../shared/videos';
import { YT_VIDEO, YT_VIDEO_CONTROLS } from './selectors';

export type YouTubeVideo = SiteVideo;

function resolveContainer(video: HTMLVideoElement): HTMLElement {
  const player = video.closest('#movie_player, #shorts-player');
  if (player instanceof HTMLElement) {
    return player;
  }
  return video.parentElement ?? video;
}

function resolveSurface(video: HTMLVideoElement): string {
  if (video.closest('#shorts-player, ytd-shorts')) {
    return 'shorts';
  }
  if (video.closest('ytd-miniplayer')) {
    return 'miniplayer';
  }
  return 'watch';
}

/**
 * Detects live streams even when YouTube DVR exposes a large finite `duration`
 * (empirically observed at ~50,390 s rather than `Infinity`).
 */
function isYouTubeVideoLive(video: HTMLVideoElement): boolean {
  if (video.duration === Number.POSITIVE_INFINITY) {
    return true;
  }
  const player = video.closest('#movie_player');
  if (!player || !player.classList.contains('ytp-live')) {
    return false;
  }
  const liveBadge = player.querySelector('.ytp-live-badge');
  // At the live edge, YouTube sets `disabled="true"` on `.ytp-live-badge` (removing it when rewound).
  return (
    liveBadge instanceof HTMLElement &&
    liveBadge.getAttribute('aria-hidden') !== 'true' &&
    liveBadge.style.display !== 'none'
  );
}

/** YouTube `MediaCapability` tracking Watch & Shorts main `<video>` elements. */
export class YouTubeVideos extends SiteVideos {
  constructor(env: DomEnvironment, locate: Locate) {
    super(env, locate, {
      logName: 'youtube-videos',
      videoSpec: YT_VIDEO,
      controlSpec: YT_VIDEO_CONTROLS,
      resolveContainer,
      resolveSurface,
      isLive: isYouTubeVideoLive,
    });
  }
}
