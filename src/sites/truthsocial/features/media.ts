// Truth Social media features:
// - Seekable bottom video scrubber & click-to-pause via shared `MediaCapability`
// - One-click Rumble CDN progressive MP4 download (DOM-only, zero page world)
// - Optional Stop Video Autoplay (pauses autoplaying feed & Watch videos until
//   the user clicks play — listens at `globalThis` capture phase so it runs
//   before `ts_video_click_pauses`'s `intercept()` calls `stopImmediatePropagation`)

import { watchOptionScope } from '../../../core/options';
import { createVideoControlsFeature } from '../../../features/shared/video-controls';
import { createVideoDownloadFeature } from '../../../features/shared/video-download';
import { defineTruthSocialFeature } from '../feature';
import { TS_STATUS_SELECTOR, TS_VIDEO_CONTROL } from '../selectors';
import { isTruthSocialMediaAddress } from '../urls';

export const tsVideoControls = createVideoControlsFeature({
  id: 'ts_video_controls',
  prefix: 'ts',
  scrubberDescription: 'Show a seekable timeline bar along the bottom of every Truth Social video.',
  clickToPause: {
    description: 'Click a Truth Social feed video to pause or resume it without opening Watch.',
    postSelector: TS_STATUS_SELECTOR,
    controlSpec: TS_VIDEO_CONTROL,
    surface: 'feed',
  },
});

export const tsVideoDownload = createVideoDownloadFeature({
  id: 'ts_video_download',
  optionKey: 'ts_video_download',
  siteName: 'Truth Social',
  filePrefix: 'truthsocial',
  description:
    'Show a Save button in the top-left corner of Truth Social videos while hovering to download the MP4 file.',
  isAllowedUrl: isTruthSocialMediaAddress,
});

export const tsStopAutoplay = defineTruthSocialFeature({
  id: 'ts_stop_autoplay',
  options: {
    ts_stop_autoplay: {
      section: 'Media',
      group: 'Videos',
      title: 'Stop video autoplay',
      description:
        'Prevent feed and Watch videos from autoplaying until you explicitly click to play them.',
      keywords: ['autoplay', 'video', 'pause', 'mute', 'quiet'],
      default: false,
    },
  },
  setup({ page, options, scope }) {
    const media = page.capabilities.media;
    if (!media) {
      return;
    }
    watchOptionScope(options, scope, 'ts_stop_autoplay', (optScope) => {
      const userAllowed = new WeakSet<HTMLVideoElement>();
      const containerToVideo = new Map<HTMLElement, HTMLVideoElement>();
      const playCleanups = new Map<HTMLVideoElement, () => void>();

      const detachVideo = (video: HTMLVideoElement, container?: HTMLElement): void => {
        const cleanup = playCleanups.get(video);
        if (cleanup) {
          cleanup();
          playCleanups.delete(video);
        }
        if (container && containerToVideo.get(container) === video) {
          containerToVideo.delete(container);
        } else {
          for (const [el, tracked] of containerToVideo) {
            if (tracked === video) {
              containerToVideo.delete(el);
              break;
            }
          }
        }
      };

      const allowVideoFromEvent = (event: Event): void => {
        if (containerToVideo.size === 0) {
          return;
        }
        const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
        for (const node of path) {
          if (node instanceof HTMLElement) {
            const video = containerToVideo.get(node);
            if (video) {
              userAllowed.add(video);
              detachVideo(video, node);
              return;
            }
          }
        }
        if (event.target instanceof Node) {
          for (const [container, video] of containerToVideo) {
            if (container.contains(event.target)) {
              userAllowed.add(video);
              detachVideo(video, container);
              return;
            }
          }
        }
      };

      const onKeyDown = (event: KeyboardEvent): void => {
        if (event.key === ' ' || event.key === 'Enter') {
          allowVideoFromEvent(event);
        }
      };

      // Capture on `globalThis` so user gestures mark the video allowed BEFORE
      // `ts_video_click_pauses`'s `intercept()` calls `stopImmediatePropagation()`.
      globalThis.addEventListener('pointerdown', allowVideoFromEvent, true);
      globalThis.addEventListener('keydown', onKeyDown, true);

      const guardVideo = (video: HTMLVideoElement, container: HTMLElement): void => {
        if (playCleanups.has(video) || userAllowed.has(video)) {
          return;
        }
        const onPlay = (): void => {
          if (!userAllowed.has(video)) {
            video.pause();
          }
        };
        containerToVideo.set(container, video);
        video.addEventListener('play', onPlay);
        video.autoplay = false;
        if (!video.paused) {
          video.pause();
        }
        playCleanups.set(video, () => {
          video.removeEventListener('play', onPlay);
        });
      };

      optScope.add(
        media.onAdd((item) => {
          guardVideo(item.element, item.container);
        }),
      );
      optScope.add(
        media.onRemove((item) => {
          detachVideo(item.element, item.container);
        }),
      );
      optScope.add(() => {
        globalThis.removeEventListener('pointerdown', allowVideoFromEvent, true);
        globalThis.removeEventListener('keydown', onKeyDown, true);
        for (const cleanup of playCleanups.values()) {
          cleanup();
        }
        playCleanups.clear();
        containerToVideo.clear();
      });
    });
  },
});
