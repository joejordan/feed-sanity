// Truth Social `MediaCapability` + DOM-only `VideoDownloadBridge`.
// Truth Social serves progressive MP4 videos from Rumble's CDN (`*.cdn.rumble.cloud`)
// directly on `video[data-testid="video"]` / `<source>`, so saving works cleanly
// without any MAIN-world script injection (which Truth Social's CSP blocks).

import type { MediaSources } from '../../capabilities';
import type { DomEnvironment } from '../../core/dom-env';
import type { Locate } from '../../core/locator';
import type { VideoDownloadBridge } from '../../features/shared/video-download';
import { SiteVideos } from '../shared/videos';
import {
  TS_STATUS_SELECTOR,
  TS_VIDEO,
  TS_VIDEO_CONTAINER_SELECTOR,
  TS_VIDEO_CONTROL,
} from './selectors';
import { isTruthSocialMediaAddress } from './urls';

function resolveTruthSocialVideoSurface(video: HTMLVideoElement): string {
  const { search } = location;
  if (search.includes('watch=true') && new URLSearchParams(search).get('watch') === 'true') {
    return 'watch';
  }
  if (video.closest('[role="region"][aria-roledescription="carousel"]') !== null) {
    return 'watch';
  }
  return 'feed';
}

function resolveTruthSocialVideoContainer(video: HTMLVideoElement): HTMLElement {
  return video.closest<HTMLElement>(TS_VIDEO_CONTAINER_SELECTOR) ?? video.parentElement ?? video;
}

/** Tracks Truth Social `<video>` elements for scrubber, click-to-pause, and download overlays. */
export class TruthSocialVideos extends SiteVideos {
  constructor(env: DomEnvironment, locate: Locate) {
    super(env, locate, {
      logName: 'truthsocial-videos',
      videoSpec: TS_VIDEO,
      controlSpec: TS_VIDEO_CONTROL,
      resolveContainer: resolveTruthSocialVideoContainer,
      resolveSurface: resolveTruthSocialVideoSurface,
    });
  }
}

/** Reads the direct MP4 source URL from a Truth Social `<video>` element without a page bridge. */
export function readTruthSocialVideoSources(video: HTMLVideoElement): MediaSources | null {
  const candidates: string[] = [];
  if (video.currentSrc) {
    candidates.push(video.currentSrc);
  }
  const attrSrc = video.getAttribute('src');
  if (attrSrc) {
    candidates.push(attrSrc);
  }
  for (const source of video.querySelectorAll<HTMLSourceElement>('source[src]')) {
    const src = source.getAttribute('src');
    if (src) {
      candidates.push(src);
    }
  }
  for (const raw of candidates) {
    try {
      const resolved = new URL(raw, location.href).href;
      if (isTruthSocialMediaAddress(resolved)) {
        const statusId =
          video.closest<HTMLElement>('[data-id]')?.getAttribute('data-id') ??
          video
            .closest<HTMLElement>(TS_STATUS_SELECTOR)
            ?.querySelector('[data-id]')
            ?.getAttribute('data-id') ??
          null;
        return { file: resolved, manifest: null, videoId: statusId };
      }
    } catch {
      // Skip malformed URLs.
    }
  }
  return null;
}

const CONNECTED_STATUS = Object.freeze({
  state: 'connected' as const,
  problem: null,
  readers: ['videoSources'] as readonly string[],
  toggles: [] as readonly string[],
  actions: [] as readonly string[],
  mounts: [] as readonly string[],
});

/** DOM-only `VideoDownloadBridge` compatible with Truth Social's strict script CSP. */
export function createTruthSocialVideoBridge(): VideoDownloadBridge {
  return {
    status: () => CONNECTED_STATUS,
    onStatus: () => () => undefined,
    videoSources: async (video) => readTruthSocialVideoSources(video),
  };
}
