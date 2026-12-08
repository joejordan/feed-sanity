// Truth Social media features:
// - Seekable bottom video scrubber, click-to-pause, and Stop Video Autoplay via `MediaCapability`
// - One-click Rumble CDN progressive MP4 download (DOM-only, zero page world)

import { createVideoControlsFeature } from '../../../features/shared/video-controls';
import { createVideoDownloadFeature } from '../../../features/shared/video-download';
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
  stopAutoplay: {
    description:
      'Prevent feed and Watch videos from autoplaying until you explicitly click to play them.',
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
