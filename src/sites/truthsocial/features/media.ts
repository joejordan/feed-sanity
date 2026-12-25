// Truth Social media controls:
// Seekable bottom video scrubber, click-to-pause, and Stop Video Autoplay via `MediaCapability`.

import { createVideoControlsFeature } from '../../../features/shared/video-controls';
import { TS_STATUS_SELECTOR, TS_VIDEO_CONTROL } from '../selectors';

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
