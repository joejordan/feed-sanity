import { defineFeature } from '../../facebook/feature';
import { isFacebookAddress } from '../../facebook/urls';
import { mountVideoDownloadOverlays } from '../shared/video-download';

/**
 * Puts a button on every video that saves the video's file. New in this
 * project.
 *
 * The video's address is in React's data, which only the page's own world
 * can read, so the button asks the page-world bridge for it. Only a
 * progressive file, one MP4 with sound and picture, can be saved. It is
 * fetched from Facebook's file server when the person presses the button,
 * and nothing else is sent anywhere. See `DownloadButton` for what it shows.
 */
export default /* @__PURE__ */ defineFeature({
  id: 'video_download',
  options: {
    video_download: {
      section: 'Media',
      group: 'Videos',
      title: 'Save button',
      description:
        'Show a button in the top left corner of each video, while the pointer is over it, that saves the video as a file.',
      keywords: ['download', 'mp4'],
      default: true,
    },
  },
  enabledBy: 'video_download',
  setup({ page, scope, log }) {
    mountVideoDownloadOverlays({
      videos: page.videos,
      ...(page.env ? { env: page.env } : {}),
      bridge: page.bridge,
      scope,
      log,
      siteName: 'Facebook',
      isAllowedUrl: isFacebookAddress,
    });
  },
});
