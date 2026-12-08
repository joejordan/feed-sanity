import { defineFeature } from '../../facebook/feature';
import { startStopAutoplay, stopAutoplayOptionSpec } from '../shared/stop-autoplay';

/**
 * Stops Facebook feed & Watch videos from autoplaying until clicked (leaves
 * Stories untouched because users explicitly open Stories to watch them).
 */
export default defineFeature({
  id: 'stop_video_autoplay',
  enabledBy: 'stop_video_autoplay',
  options: {
    stop_video_autoplay: stopAutoplayOptionSpec(
      'Prevent feed and Watch videos from autoplaying until you explicitly click to play them.',
    ),
  },
  setup({ page, scope }) {
    startStopAutoplay(page.videos, scope, {
      shouldGuard: (video) => video.surface !== 'story',
    });
  },
});
