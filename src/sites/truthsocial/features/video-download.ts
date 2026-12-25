// One-click Rumble CDN progressive MP4 download for Truth Social videos (DOM-only, zero page world).
// Kept in its own module so Safari App Store builds (`APP_STORE_BUILD`) tree-shake it completely.

import { createVideoDownloadFeature } from '../../../features/shared/video-download';
import { isTruthSocialMediaAddress } from '../urls';

export default /* @__PURE__ */ createVideoDownloadFeature({
  id: 'ts_video_download',
  optionKey: 'ts_video_download',
  siteName: 'Truth Social',
  filePrefix: 'truthsocial',
  description:
    'Show a Save button in the top-left corner of Truth Social videos while hovering to download the MP4 file.',
  isAllowedUrl: isTruthSocialMediaAddress,
});
