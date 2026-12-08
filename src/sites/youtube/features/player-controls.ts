import type { Scope } from '../../../core/scope';
import type { YouTubePage } from '../feature';
import { addStyle } from '../../../core/dom';
import { watchOptionScope } from '../../../core/options';
import { isPlayerAdShowing } from '../dom-signals';
import { defineYouTubeFeature } from '../feature';
import { youtubePageType } from '../page';

const AD_DIM_ATTR = 'data-fs-yt-ad-active';
const AD_DIM_STYLE_ID = 'feed_sanity_yt_ad_dim';
const AD_DIM_CSS = `#movie_player[${AD_DIM_ATTR}] video.html5-main-video { opacity: 0.14 !important; transition: opacity 160ms ease !important; }`;

const SPEED_CHOICES = [
  { value: 'native', label: 'YouTube default' },
  { value: '0.5', label: '0.5×' },
  { value: '0.75', label: '0.75×' },
  { value: '1', label: '1× (Normal)' },
  { value: '1.25', label: '1.25×' },
  { value: '1.5', label: '1.5×' },
  { value: '1.75', label: '1.75×' },
  { value: '2', label: '2×' },
  { value: '2.5', label: '2.5×' },
  { value: '3', label: '3×' },
  { value: '4', label: '4×' },
] as const;

const QUALITY_CHOICES = [
  { value: 'auto', label: 'Auto (YouTube default)' },
  { value: 'hd2160', label: '4K (2160p)' },
  { value: 'hd1440', label: '1440p' },
  { value: 'hd1080', label: '1080p HD' },
  { value: 'hd720', label: '720p HD' },
] as const;

function onWatchNavigation(page: YouTubePage, subScope: Scope, run: () => void): void {
  const guarded = (): void => {
    if (youtubePageType() === 'watch') {
      run();
    }
  };
  guarded();
  subScope.add(page.onNavigate(guarded));
  subScope.add(page.onUrlChange(guarded));
}

function watchChoiceScope<K extends string>(
  options: { readonly watch: (key: K, listener: (value: unknown) => void) => unknown },
  parentScope: Scope,
  key: K,
  inactiveValue: string,
  activate: (value: string, childScope: Scope) => void,
): void {
  let childScope: Scope | undefined;
  let lastValue: string | undefined;
  options.watch(key, (raw) => {
    const next = String(raw ?? '');
    if (next === lastValue) {
      return;
    }
    lastValue = next;
    childScope?.dispose();
    childScope = undefined;
    if (next === inactiveValue || parentScope.disposed) {
      return;
    }
    childScope = parentScope.child();
    activate(next, childScope);
  });
}

function attachAdAutoMute(page: YouTubePage, optScope: Scope): void {
  optScope.add(addStyle(AD_DIM_STYLE_ID, AD_DIM_CSS, page.doc));
  const playerCleanups = new Map<Element, () => void>();

  const watchPlayer = (player: Element): void => {
    if (playerCleanups.has(player)) {
      return;
    }
    let lastAdActive: boolean | undefined;
    let mutedForAd = false;
    let prevMuted = false;

    const sync = (): void => {
      const adActive = isPlayerAdShowing(player);
      if (adActive === lastAdActive && (!adActive || mutedForAd)) {
        return;
      }
      lastAdActive = adActive;
      const video = player.querySelector('video.html5-main-video');
      if (adActive) {
        player.setAttribute(AD_DIM_ATTR, '');
        if (!mutedForAd && video instanceof HTMLVideoElement) {
          prevMuted = video.muted;
          mutedForAd = true;
          video.muted = true;
        }
      } else {
        player.removeAttribute(AD_DIM_ATTR);
        if (mutedForAd) {
          mutedForAd = false;
          if (video instanceof HTMLVideoElement) {
            video.muted = prevMuted;
          }
        }
      }
    };

    const observer = new MutationObserver(sync);
    observer.observe(player, { attributes: true, attributeFilter: ['class'] });
    sync();

    const cleanup = (): void => {
      observer.disconnect();
      player.removeAttribute(AD_DIM_ATTR);
      if (mutedForAd) {
        mutedForAd = false;
        const video = player.querySelector('video.html5-main-video');
        if (video instanceof HTMLVideoElement) {
          video.muted = prevMuted;
        }
      }
      playerCleanups.delete(player);
    };
    playerCleanups.set(player, cleanup);
  };

  optScope.add(
    page.watch('#movie_player', {
      added: watchPlayer,
      removed: (el) => playerCleanups.get(el)?.(),
    }),
  );
  optScope.add(() => {
    for (const cleanup of [...playerCleanups.values()]) {
      cleanup();
    }
    playerCleanups.clear();
  });
}

function attachCustomSpeed(page: YouTubePage, optScope: Scope, rate: number): void {
  const tracked = new Map<HTMLVideoElement, () => void>();

  const bindVideo = (item: {
    readonly element: HTMLVideoElement;
    readonly container: HTMLElement;
    readonly surface: string;
    readonly isLive?: () => boolean;
  }): void => {
    const video = item.element;
    if (tracked.has(video)) {
      return;
    }
    const apply = (): void => {
      if (item.surface !== 'watch' || item.isLive?.()) {
        return;
      }
      const container = item.container;
      if (container.id === 'movie_player' && isPlayerAdShowing(container)) {
        return;
      }
      if (Math.abs(video.playbackRate - rate) <= 0.005) {
        return;
      }
      video.playbackRate = rate;
      if (rate <= 2 && container.id === 'movie_player') {
        void page.runPlayerCommand({ command: 'setRate', rate });
      }
    };

    const events = ['loadedmetadata', 'play', 'playing', 'ratechange'] as const;
    for (const evt of events) {
      video.addEventListener(evt, apply);
    }
    apply();
    tracked.set(video, () => {
      for (const evt of events) {
        video.removeEventListener(evt, apply);
      }
      tracked.delete(video);
    });
  };

  optScope.add(
    page.videos.onAdd((item) => {
      bindVideo(item);
    }),
  );
  optScope.add(page.videos.onRemove((item) => tracked.get(item.element)?.()));
  optScope.add(() => {
    for (const cleanup of [...tracked.values()]) {
      cleanup();
    }
    tracked.clear();
  });
}

/**
 * YouTube Watch player QoL controls:
 * - Ad-break auto-mute & dim (zero-polling class observer on `#movie_player.ad-showing` / `.ad-interrupting`; presentation-only)
 * - Autoplay off (`setAutonavState(false)` + native toggle fallback)
 * - Default to Theater mode
 * - Remember custom playback speed (`0.5x–4x`, skipping ads and live streams)
 * - Preferred video quality (`setPlaybackQualityRange`)
 */
export default defineYouTubeFeature({
  id: 'yt_player_controls',
  options: {
    yt_ad_auto_mute: {
      section: 'Media',
      group: 'Watch Player',
      title: 'Auto-mute & dim video ads',
      description:
        'Mute audio and dim the player while pre-roll or mid-roll ads play, then restore your volume automatically when the video resumes.',
      keywords: ['ads', 'mute', 'dim', 'pre-roll', 'mid-roll', 'audio'],
      default: false,
    },
    yt_disable_autoplay: {
      section: 'Media',
      group: 'Watch Player',
      title: 'Turn off Watch autoplay',
      description: 'Automatically turn off YouTube’s Up Next autoplay toggle on Watch pages.',
      keywords: ['autoplay', 'autonav', 'up next', 'stop'],
      default: false,
    },
    yt_default_theater: {
      section: 'Media',
      group: 'Watch Player',
      title: 'Default to Theater mode',
      description: 'Switch Watch pages into Theater mode automatically when opening a video.',
      keywords: ['theater', 'cinema', 'wide', 'layout', 'player'],
      default: false,
    },
    yt_preferred_speed: {
      section: 'Media',
      group: 'Watch Player',
      title: 'Default playback speed',
      description:
        'Apply a persistent playback speed (up to 4×) to Watch videos without changing ad speed.',
      keywords: ['speed', 'playback rate', 'fast', '2x', '3x', '4x'],
      default: 'native',
      choices: SPEED_CHOICES,
    },
    yt_preferred_quality: {
      section: 'Media',
      group: 'Watch Player',
      title: 'Preferred video quality',
      description: 'Request your preferred resolution on Watch pages when the video offers it.',
      keywords: ['quality', 'resolution', '1080p', '1440p', '4k', 'hd'],
      default: 'auto',
      choices: QUALITY_CHOICES,
    },
  },
  setup({ page, options, scope }) {
    watchOptionScope(options, scope, 'yt_ad_auto_mute', (optScope) => {
      attachAdAutoMute(page, optScope);
    });

    watchOptionScope(options, scope, 'yt_disable_autoplay', (optScope) => {
      onWatchNavigation(page, optScope, () => {
        const toggle = page.doc.querySelector('#movie_player .ytp-autonav-toggle-button');
        if (toggle instanceof HTMLElement && toggle.getAttribute('aria-checked') === 'false') {
          return;
        }
        void page.runPlayerCommand({ command: 'setAutonav', enabled: false }).then((res) => {
          if (optScope.disposed || youtubePageType() !== 'watch') {
            return;
          }
          const ok =
            typeof res === 'object' && res !== null && (res as { ok?: unknown }).ok === true;
          if (
            !ok &&
            toggle instanceof HTMLElement &&
            toggle.isConnected &&
            toggle.getAttribute('aria-checked') === 'true'
          ) {
            toggle.click();
          }
        });
      });
    });

    watchOptionScope(options, scope, 'yt_default_theater', (optScope) => {
      onWatchNavigation(page, optScope, () => {
        const flexy = page.doc.querySelector('ytd-watch-flexy');
        if (!flexy || flexy.hasAttribute('theater') || flexy.hasAttribute('fullscreen')) {
          return;
        }
        const sizeBtn = page.doc.querySelector('#movie_player button.ytp-size-button');
        if (sizeBtn instanceof HTMLElement) {
          sizeBtn.click();
        }
      });
    });

    watchChoiceScope(options, scope, 'yt_preferred_speed', 'native', (str, childScope) => {
      const rate = Number(str);
      if (Number.isFinite(rate) && rate >= 0.25 && rate <= 4) {
        attachCustomSpeed(page, childScope, rate);
      }
    });

    watchChoiceScope(options, scope, 'yt_preferred_quality', 'auto', (quality, childScope) => {
      onWatchNavigation(page, childScope, () => {
        void page.runPlayerCommand({ command: 'setQuality', quality });
      });
    });
  },
});
