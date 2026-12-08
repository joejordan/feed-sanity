import type { YouTubePage } from '../feature';
import { createVideoControlsFeature } from '../../../features/shared/video-controls';

/**
 * Optional Feed Sanity bottom video scrubber for YouTube Watch and Shorts players.
 * Defaults off so YouTube's native player controls stay primary unless opted in.
 */
export default createVideoControlsFeature<YouTubePage>({
  id: 'yt_video_scrubber',
  prefix: 'yt',
  scrubberDescription:
    'Show Feed Sanity’s minimal seek bar along the bottom edge of YouTube Watch and Shorts videos.',
  scrubberDefault: false,
});
