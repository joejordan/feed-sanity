import { afterEach, describe, expect, it, vi } from 'vitest';
import { PageBridge } from '../../core/bridge';
import {
  detectYouTubePremium,
  readYouTubeItemMeta,
  readYouTubeShortsAd,
  startYouTubePageWorld,
} from './page-world';

describe('youtube page-world Polymer & ViewModel readers', () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it('reads modern yt-lockup-view-model signal getters (componentProps.data()) including Mix, Live, and Watched flags', () => {
    const lockup = document.createElement('yt-lockup-view-model');
    const host = lockup as unknown as Record<string, unknown>;
    // Live YouTube ViewModels return a symbol sentinel on `.data`
    host.data = Symbol('uninitialized');
    host.componentProps = {
      data: () => ({
        contentId: 'RD1234567890',
        contentType: 'LOCKUP_CONTENT_TYPE_PLAYLIST',
        contentImage: {
          collectionThumbnailViewModel: {
            primaryThumbnail: {
              thumbnailViewModel: {
                overlays: [
                  {
                    thumbnailBottomOverlayViewModel: {
                      progressBar: {
                        thumbnailOverlayProgressBarViewModel: { startPercent: 64 },
                      },
                      badges: [
                        {
                          thumbnailBadgeViewModel: {
                            badgeStyle: 'THUMBNAIL_OVERLAY_BADGE_STYLE_LIVE',
                          },
                        },
                        {
                          thumbnailBadgeViewModel: {
                            badgeStyle: 'THUMBNAIL_OVERLAY_BADGE_STYLE_DEFAULT',
                            text: '14:22',
                          },
                        },
                      ],
                    },
                  },
                ],
              },
            },
          },
        },
        metadata: {
          lockupMetadataViewModel: {
            title: { content: 'My Mix Playlist' },
            metadata: {
              contentMetadataViewModel: {
                metadataRows: [
                  { metadataParts: [{ text: { content: 'Channel One' } }] },
                  {
                    metadataParts: [
                      { text: { content: '12K views' } },
                      { text: { content: '2 days ago' } },
                    ],
                  },
                ],
              },
            },
          },
        },
      }),
    };

    const meta = readYouTubeItemMeta(lockup);
    expect(meta).toEqual({
      id: 'RD1234567890',
      isAd: false,
      isSuggested: true,
      isMix: true,
      isLive: true,
      isWatched: true,
      watchedPercent: 64,
      title: 'My Mix Playlist',
      channel: 'Channel One',
      durationText: '14:22',
      viewCountText: '12K views · 2 days ago',
      contentType: 'LOCKUP_CONTENT_TYPE_PLAYLIST',
    });
  });

  it('guards against the ad-lockup trap where inner yt-lockup-view-model has no componentProps', () => {
    const richItem = document.createElement('ytd-rich-item-renderer');
    const adSlot = document.createElement('ytd-ad-slot-renderer');
    const innerLockup = document.createElement('yt-lockup-view-model');
    // Explicitly no `componentProps` on the ad's inner lockup
    adSlot.append(innerLockup);
    richItem.append(adSlot);

    const counters = { lockupsRead: 0, legacyCardsRead: 0, adsRead: 0 };
    const meta = readYouTubeItemMeta(richItem, counters);
    expect(meta?.isAd).toBe(true);
    expect(counters.adsRead).toBe(1);
    expect(counters.lockupsRead).toBe(0);
  });

  it('reads legacy ytd-video-renderer plain .data objects', () => {
    const renderer = document.createElement('ytd-video-renderer');
    (renderer as unknown as Record<string, unknown>).data = {
      videoId: 'vid12345678',
      title: { runs: [{ text: 'Legacy Search Video' }] },
      ownerText: { runs: [{ text: 'Search Channel' }] },
      lengthText: { simpleText: '8:15' },
      shortViewCountText: { simpleText: '42K views' },
      thumbnailOverlays: [
        { thumbnailOverlayResumePlaybackRenderer: { percentDurationWatched: 80 } },
      ],
    };

    const meta = readYouTubeItemMeta(renderer);
    expect(meta).toMatchObject({
      id: 'vid12345678',
      isAd: false,
      isWatched: true,
      watchedPercent: 80,
      title: 'Legacy Search Video',
      channel: 'Search Channel',
      durationText: '8:15',
      viewCountText: '42K views',
    });
  });

  it('detects Shorts ads from ytd-reel-video-renderer.data.adsOverlay and Premium from ytInitialData', () => {
    const reel = document.createElement('ytd-reel-video-renderer');
    expect(readYouTubeShortsAd(reel)).toBe(false);
    (reel as unknown as Record<string, unknown>).data = {
      adsOverlay: { adSlotMetadata: { slotType: 'SLOT_TYPE_SEQUENCE_ITEM_IN_PLAYER' } },
    };
    expect(readYouTubeShortsAd(reel)).toBe(true);

    expect(
      detectYouTubePremium({
        ytInitialData: {
          topbar: {
            desktopTopbarRenderer: {
              logo: { topbarLogoRenderer: { iconImage: { iconType: 'YOUTUBE_PREMIUM_LOGO' } } },
            },
          },
        },
      }),
    ).toBe(true);
    expect(detectYouTubePremium({})).toBe(false);
  });

  it('serves yt-item-meta, yt-player-command, and yt-navigate-finish over PageBridge', async () => {
    const handle = startYouTubePageWorld(globalThis, document, { startActive: true });
    const bridge = new PageBridge(async () => undefined);
    try {
      const player = document.createElement('div');
      player.id = 'movie_player';
      player.className = 'html5-video-player ad-showing ad-interrupting';
      const setQuality = vi.fn();
      const setAutonav = vi.fn();
      Object.assign(player, {
        setPlaybackQualityRange: setQuality,
        setAutonavState: setAutonav,
        getPlayerResponse: () => ({ videoDetails: { isLive: true } }),
      });
      const video = document.createElement('video');
      video.className = 'video-stream html5-main-video';
      Object.defineProperty(video, 'duration', { value: 30, configurable: true });
      Object.defineProperty(video, 'currentTime', { value: 12, configurable: true });
      player.append(video);
      document.body.append(player);

      const status = (await bridge.run('yt-player-command', { command: 'status' })) as Record<
        string,
        unknown
      >;
      expect(status).toEqual({
        present: true,
        isLive: true,
        isPremium: false,
        adShowing: true,
        hasSkipButton: false,
        remainingSeconds: 18,
      });

      await bridge.run('yt-player-command', { command: 'setQuality', quality: 'hd1080' });
      expect(setQuality).toHaveBeenCalledWith('hd1080', 'hd1080');

      await bridge.run('yt-player-command', { command: 'setAutonav', enabled: false });
      expect(setAutonav).toHaveBeenCalledWith(1);

      const setRate = vi.fn();
      Object.assign(player, { setPlaybackRate: setRate });
      await bridge.run('yt-player-command', { command: 'setRate', rate: 1.5 });
      expect(video.playbackRate).toBe(1.5);
      expect(setRate).toHaveBeenCalledWith(1.5);

      setRate.mockClear();
      await bridge.run('yt-player-command', { command: 'setRate', rate: 3.5 });
      expect(video.playbackRate).toBe(3.5);
      expect(setRate).not.toHaveBeenCalled();

      const navSpy = vi.fn();
      bridge.on('youtube:navigate', navSpy);
      document.dispatchEvent(
        new CustomEvent('yt-navigate-finish', { detail: { pageType: 'watch' } }),
      );
      expect(navSpy).toHaveBeenCalledTimes(1);

      // Turning `youtube-active` off stops `yt-navigate-finish` listeners cleanly.
      await bridge.set('youtube-active', false);
      document.dispatchEvent(
        new CustomEvent('yt-navigate-finish', { detail: { pageType: 'home' } }),
      );
      expect(navSpy).toHaveBeenCalledTimes(1);
    } finally {
      bridge.dispose();
      handle.dispose();
    }
  });
});
