// YouTube MAIN-world runtime: read-only Polymer & Signals ViewModel metadata
// readers (`yt-item-meta`, `yt-shorts-ad`), safe `#movie_player` actions
// (`yt-player-command`), and `yt-navigate-finish` / runtime telemetry over
// `PageBridge`. Zero prototype patches, zero global leaks, zero ad request tampering.

import type {
  PageActions,
  PageReaders,
  PageToggles,
  PageWorldEmitter,
} from '../../core/page-world';
import type { AdSchemaWalkState, PageWorldElementTrace } from '../../engines/react';
import { INSPECT_ELEMENT_READER } from '../../core/bridge-protocol';
import { servePageWorld } from '../../core/page-world';
import {
  collectAdSchemaKeys,
  isObject,
  MAX_TRACE_COMPONENTS,
  MAX_TRACE_DEPTH,
} from '../../engines/react';
import { isPlayerAdShowing, isYouTubeAdCard } from './dom-signals';

export interface YouTubeItemMeta {
  readonly id: string | null;
  readonly isAd: boolean;
  readonly isSuggested: boolean;
  readonly isMix: boolean;
  readonly isLive: boolean;
  readonly isWatched: boolean;
  readonly watchedPercent: number | null;
  readonly title: string | null;
  readonly channel: string | null;
  readonly durationText: string | null;
  readonly viewCountText: string | null;
  readonly contentType: string | null;
}

export interface YouTubeRuntimeStats {
  readonly navigations: number;
  readonly lockupsRead: number;
  readonly legacyCardsRead: number;
  readonly adsRead: number;
  readonly isPremium: boolean;
}

export interface YouTubePlayerStatus {
  readonly present: boolean;
  readonly isLive: boolean;
  readonly isPremium: boolean;
  readonly adShowing: boolean;
  readonly hasSkipButton: boolean;
  readonly remainingSeconds: number | null;
}

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function readObjectPath(root: unknown, ...keys: readonly string[]): Record<string, unknown> | null {
  let cur: unknown = root;
  for (const key of keys) {
    if (!isObject(cur)) {
      return null;
    }
    cur = cur[key];
  }
  return isObject(cur) ? cur : null;
}

function readTextRun(value: unknown): string | null {
  if (typeof value === 'string') {
    return readString(value);
  }
  if (!isObject(value)) {
    return null;
  }
  const simple = readString(value.simpleText) ?? readString(value.content);
  if (simple) {
    return simple;
  }
  if (Array.isArray(value.runs)) {
    const joined = value.runs
      .map((run) => (isObject(run) && typeof run.text === 'string' ? run.text : ''))
      .join('')
      .trim();
    return joined.length > 0 ? joined : null;
  }
  return null;
}

/**
 * Safely invokes a modern YouTube ViewModel element's reactive signal getter
 * (`el.componentProps.data()`). Guarded against ad inner lockups, which omit
 * `componentProps` altogether.
 */
function readViewModelPayload(el: Element): Record<string, unknown> | null {
  const host = el as unknown as Record<string, unknown>;
  let props: Record<string, unknown> | null = null;
  if (isObject(host.componentProps)) {
    props = host.componentProps;
  } else if (isObject(host.rawProps)) {
    props = host.rawProps;
  }
  if (props) {
    const raw = props.data;
    if (typeof raw === 'function') {
      try {
        const value = (raw as () => unknown)();
        return isObject(value) ? value : null;
      } catch {
        return null;
      }
    }
    if (isObject(raw)) {
      return raw;
    }
  }
  // Plain Polymer/custom-element `.data` object (note: ViewModel wrappers return a symbol here).
  if (isObject(host.data)) {
    return host.data;
  }
  const poly = isObject(host.polymerController) ? host.polymerController : null;
  if (poly && isObject(poly.data)) {
    return poly.data;
  }
  const dunder = isObject(host.__data) ? host.__data : null;
  if (dunder && isObject(dunder.data)) {
    return dunder.data;
  }
  return null;
}

function readLockupOverlaySignals(contentImage: unknown): {
  readonly isLive: boolean;
  readonly isWatched: boolean;
  readonly watchedPercent: number | null;
  readonly durationText: string | null;
} {
  let isLive = false;
  let watchedPercent: number | null = null;
  let durationText: string | null = null;

  if (!isObject(contentImage)) {
    return { isLive, isWatched: false, watchedPercent, durationText };
  }
  const thumb =
    readObjectPath(contentImage, 'thumbnailViewModel') ??
    readObjectPath(
      contentImage,
      'collectionThumbnailViewModel',
      'primaryThumbnail',
      'thumbnailViewModel',
    );

  const scanBadges = (badges: unknown): void => {
    if (!Array.isArray(badges)) {
      return;
    }
    for (const badge of badges) {
      if (!isObject(badge) || !isObject(badge.thumbnailBadgeViewModel)) {
        continue;
      }
      const bvm = badge.thumbnailBadgeViewModel;
      if (bvm.badgeStyle === 'THUMBNAIL_OVERLAY_BADGE_STYLE_LIVE') {
        isLive = true;
      } else if (!durationText && typeof bvm.text === 'string' && /^\d+:\d{2}/.test(bvm.text)) {
        durationText = bvm.text.trim();
      }
    }
  };

  const overlays = thumb && Array.isArray(thumb.overlays) ? thumb.overlays : [];
  for (const overlay of overlays) {
    if (!isObject(overlay)) {
      continue;
    }
    const bottom = isObject(overlay.thumbnailBottomOverlayViewModel)
      ? overlay.thumbnailBottomOverlayViewModel
      : null;
    if (bottom) {
      const progress = readObjectPath(
        bottom,
        'progressBar',
        'thumbnailOverlayProgressBarViewModel',
      );
      if (progress) {
        const pct = progress.startPercent;
        if (typeof pct === 'number' && Number.isFinite(pct) && pct > 0) {
          watchedPercent = pct;
        }
      }
      scanBadges(bottom.badges);
    }
    const badgeOverlay = isObject(overlay.thumbnailOverlayBadgeViewModel)
      ? overlay.thumbnailOverlayBadgeViewModel
      : null;
    if (badgeOverlay) {
      scanBadges(badgeOverlay.thumbnailBadges);
    }
  }

  return {
    isLive,
    isWatched: watchedPercent !== null && watchedPercent > 0,
    watchedPercent,
    durationText,
  };
}

function parseLockupViewModel(vm: Record<string, unknown>): YouTubeItemMeta {
  const id = readString(vm.contentId);
  const contentType = readString(vm.contentType);
  const isPlaylist =
    contentType === 'LOCKUP_CONTENT_TYPE_PLAYLIST' ||
    (isObject(vm.contentImage) && isObject(vm.contentImage.collectionThumbnailViewModel));
  const isMix = Boolean(isPlaylist && id && id.startsWith('RD'));

  const overlays = readLockupOverlaySignals(vm.contentImage);

  let title: string | null = null;
  let channel: string | null = null;
  let viewCountText: string | null = null;

  const lockupMeta = readObjectPath(vm, 'metadata', 'lockupMetadataViewModel');
  if (lockupMeta) {
    title = readTextRun(lockupMeta.title);
    const contentMeta = readObjectPath(lockupMeta, 'metadata', 'contentMetadataViewModel');
    const rows =
      contentMeta && Array.isArray(contentMeta.metadataRows) ? contentMeta.metadataRows : [];
    const extractedRows: string[] = [];
    for (const row of rows) {
      if (!isObject(row) || !Array.isArray(row.metadataParts)) {
        continue;
      }
      const parts: string[] = [];
      for (const part of row.metadataParts) {
        if (!isObject(part)) {
          continue;
        }
        const text = readTextRun(part.text);
        if (text) {
          parts.push(text);
        }
      }
      if (parts.length > 0) {
        extractedRows.push(parts.join(' · '));
      }
    }
    if (extractedRows.length > 0) {
      channel = extractedRows[0] ?? null;
    }
    if (extractedRows.length > 1) {
      viewCountText = extractedRows.slice(1).join(' · ');
    }
  }

  return {
    id,
    isAd: false,
    isSuggested: isMix,
    isMix,
    isLive: overlays.isLive,
    isWatched: overlays.isWatched,
    watchedPercent: overlays.watchedPercent,
    title,
    channel,
    durationText: overlays.durationText,
    viewCountText,
    contentType,
  };
}

function parseLegacyVideoRenderer(data: Record<string, unknown>): YouTubeItemMeta {
  const id = readString(data.videoId);
  const title = readTextRun(data.title);
  const channel =
    readTextRun(data.ownerText) ??
    readTextRun(data.longBylineText) ??
    readTextRun(data.shortBylineText) ??
    readTextRun(data.bylineText);
  const durationText = readTextRun(data.lengthText);
  const viewCountText =
    readTextRun(data.shortViewCountText) ??
    readTextRun(data.viewCountText) ??
    readTextRun(data.metadataText);

  let isLive = false;
  let watchedPercent: number | null = null;
  if (Array.isArray(data.thumbnailOverlays)) {
    for (const overlay of data.thumbnailOverlays) {
      if (!isObject(overlay)) {
        continue;
      }
      const status = isObject(overlay.thumbnailOverlayTimeStatusRenderer)
        ? overlay.thumbnailOverlayTimeStatusRenderer
        : null;
      if (status?.style === 'LIVE') {
        isLive = true;
      }
      const resume = isObject(overlay.thumbnailOverlayResumePlaybackRenderer)
        ? overlay.thumbnailOverlayResumePlaybackRenderer
        : null;
      if (
        resume &&
        typeof resume.percentDurationWatched === 'number' &&
        resume.percentDurationWatched > 0
      ) {
        watchedPercent = resume.percentDurationWatched;
      }
    }
  }
  if (!isLive && Array.isArray(data.badges)) {
    for (const badge of data.badges) {
      if (
        isObject(badge) &&
        isObject(badge.metadataBadgeRenderer) &&
        typeof badge.metadataBadgeRenderer.style === 'string' &&
        badge.metadataBadgeRenderer.style.includes('LIVE')
      ) {
        isLive = true;
      }
    }
  }

  return {
    id,
    isAd: false,
    isSuggested: false,
    isMix: false,
    isLive,
    isWatched: watchedPercent !== null && watchedPercent > 0,
    watchedPercent,
    title,
    channel,
    durationText,
    viewCountText,
    contentType: 'LEGACY_VIDEO_RENDERER',
  };
}

const AD_META: YouTubeItemMeta = {
  id: null,
  isAd: true,
  isSuggested: false,
  isMix: false,
  isLive: false,
  isWatched: false,
  watchedPercent: null,
  title: null,
  channel: null,
  durationText: null,
  viewCountText: null,
  contentType: 'AD_SLOT',
};

/**
 * Reads structured metadata from any YouTube feed/search/sidebar card in the MAIN
 * world. Always checks for ad slots first, because in-feed ads wrap an inner
 * `yt-lockup-view-model` that has no `componentProps`.
 */
export function readYouTubeItemMeta(
  element: Element,
  counters?: { lockupsRead: number; legacyCardsRead: number; adsRead: number },
): YouTubeItemMeta | null {
  if (isYouTubeAdCard(element)) {
    if (counters) {
      counters.adsRead++;
    }
    return AD_META;
  }

  const tag = element.localName;

  // `ytd-rich-item-renderer` wraps either `{ lockupViewModel }` or `{ adSlotRenderer }`.
  if (tag === 'ytd-rich-item-renderer') {
    const richData = readViewModelPayload(element);
    const content = richData && isObject(richData.content) ? richData.content : null;
    if (content) {
      if (isObject(content.adSlotRenderer)) {
        if (counters) {
          counters.adsRead++;
        }
        return AD_META;
      }
      if (isObject(content.lockupViewModel)) {
        if (counters) {
          counters.lockupsRead++;
        }
        return parseLockupViewModel(content.lockupViewModel);
      }
      if (isObject(content.videoRenderer)) {
        if (counters) {
          counters.legacyCardsRead++;
        }
        return parseLegacyVideoRenderer(content.videoRenderer);
      }
    }
    const innerLockup = element.querySelector('yt-lockup-view-model');
    if (innerLockup) {
      const vm = readViewModelPayload(innerLockup);
      if (vm) {
        if (counters) {
          counters.lockupsRead++;
        }
        return parseLockupViewModel(vm);
      }
    }
    return null;
  }

  if (tag === 'yt-lockup-view-model') {
    const vm = readViewModelPayload(element);
    if (!vm) {
      return null;
    }
    if (counters) {
      counters.lockupsRead++;
    }
    return parseLockupViewModel(vm);
  }

  const legacy = readViewModelPayload(element);
  if (legacy) {
    if (counters) {
      counters.legacyCardsRead++;
    }
    return parseLegacyVideoRenderer(legacy);
  }
  return null;
}

/** Reads `ytd-reel-video-renderer.data.adsOverlay` to detect Shorts ads. */
export function readYouTubeShortsAd(element: Element): boolean {
  const data = readViewModelPayload(element);
  return Boolean(data && isObject(data.adsOverlay));
}

/** Detects YouTube Premium from `ytInitialData`'s topbar logo iconType (`YOUTUBE_PREMIUM_LOGO`). */
export function detectYouTubePremium(
  win: Record<string, unknown> = globalThis as unknown as Record<string, unknown>,
): boolean {
  const iconImage = readObjectPath(
    win,
    'ytInitialData',
    'topbar',
    'desktopTopbarRenderer',
    'logo',
    'topbarLogoRenderer',
    'iconImage',
  );
  return iconImage?.iconType === 'YOUTUBE_PREMIUM_LOGO';
}

interface MoviePlayerApi extends HTMLElement {
  getPlayerResponse?: () => unknown;
  getPlaybackRate?: () => number;
  setPlaybackRate?: (rate: number) => void;
  setPlaybackQualityRange?: (min: string, max?: string) => void;
  setAutonavState?: (state: number) => void;
}

function getMoviePlayer(doc: Document): MoviePlayerApi | null {
  const el = doc.querySelector('#movie_player');
  return el instanceof HTMLElement ? (el as MoviePlayerApi) : null;
}

function runPlayerCommand(
  doc: Document,
  win: Record<string, unknown>,
  payload: Record<string, unknown>,
): unknown {
  const cmd = payload.command;
  const player = getMoviePlayer(doc);

  if (cmd === 'status') {
    const isPremium = detectYouTubePremium(win);
    if (!player) {
      return {
        present: false,
        isLive: false,
        isPremium,
        adShowing: false,
        hasSkipButton: false,
        remainingSeconds: null,
      } satisfies YouTubePlayerStatus;
    }
    const pr = typeof player.getPlayerResponse === 'function' ? player.getPlayerResponse() : null;
    const videoDetails = isObject(pr) && isObject(pr.videoDetails) ? pr.videoDetails : null;
    const isLive = Boolean(videoDetails?.isLive === true || videoDetails?.isLiveContent === true);
    const adShowing = isPlayerAdShowing(player);
    let hasSkipButton = false;
    let remainingSeconds: number | null = null;
    if (adShowing) {
      hasSkipButton = player.querySelector('button.ytp-skip-ad-button') !== null;
      const video = player.querySelector('video.html5-main-video');
      if (
        video instanceof HTMLVideoElement &&
        Number.isFinite(video.duration) &&
        Number.isFinite(video.currentTime) &&
        video.duration > 0
      ) {
        remainingSeconds = Math.max(0, Math.round(video.duration - video.currentTime));
      }
    }
    return {
      present: true,
      isLive,
      isPremium,
      adShowing,
      hasSkipButton,
      remainingSeconds,
    } satisfies YouTubePlayerStatus;
  }

  if (!player) {
    return { ok: false };
  }

  if (cmd === 'setAutonav' && typeof payload.enabled === 'boolean') {
    if (typeof player.setAutonavState === 'function') {
      // YouTube's player API uses `2` for ON and `1` for OFF (or boolean in some builds);
      // toggle the native button cleanly if `setAutonavState` does not stick.
      try {
        player.setAutonavState(payload.enabled ? 2 : 1);
        return { ok: true };
      } catch {
        return { ok: false };
      }
    }
    return { ok: false };
  }

  if (cmd === 'setQuality' && typeof payload.quality === 'string') {
    if (typeof player.setPlaybackQualityRange === 'function') {
      try {
        player.setPlaybackQualityRange(payload.quality, payload.quality);
        return { ok: true };
      } catch {
        return { ok: false };
      }
    }
    return { ok: false };
  }

  if (cmd === 'setRate' && typeof payload.rate === 'number' && Number.isFinite(payload.rate)) {
    const rate = Math.min(4, Math.max(0.25, payload.rate));
    const video = player.querySelector('video.html5-main-video');
    if (video instanceof HTMLVideoElement) {
      video.playbackRate = rate;
    }
    if (rate <= 2 && typeof player.setPlaybackRate === 'function') {
      try {
        player.setPlaybackRate(rate);
      } catch {
        // Ignore player API clamp errors; direct `video.playbackRate` still holds.
      }
    }
    return { ok: true, rate };
  }

  return { ok: false };
}

function inspectYouTubeElementStructure(element: Element): PageWorldElementTrace | null {
  const componentChain: { readonly depth: number; readonly name: string }[] = [];
  const adKeys = new Set<string>();
  const walkState: AdSchemaWalkState = { seen: new Set<object>(), remaining: 128 };
  let cur: Element | null = element;
  for (let depth = 0; depth <= MAX_TRACE_DEPTH && cur; depth++) {
    const tag = cur.localName;
    if (tag.includes('-') && componentChain.length < MAX_TRACE_COMPONENTS) {
      componentChain.push({ depth, name: tag });
    }
    const nodeData = (cur as unknown as Record<string, unknown>).data;
    collectAdSchemaKeys(nodeData, adKeys, 2, walkState);
    const vm = readViewModelPayload(cur);
    if (vm && vm !== nodeData) {
      collectAdSchemaKeys(vm, adKeys, 2, walkState);
    }
    const root = cur.getRootNode();
    cur =
      cur.parentElement ??
      (root && root.nodeType === 11 && 'host' in root ? (root as ShadowRoot).host : null);
  }
  if (componentChain.length === 0 && adKeys.size === 0) {
    return null;
  }
  return { componentChain, adSchemaKeysPresent: [...adKeys].sort() };
}

export interface YouTubePageWorldHandle {
  readonly emitter: PageWorldEmitter;
  readonly dispose: () => void;
}

export interface YouTubePageWorldOptions {
  /** When false, stays passive at `document_start` until activated via `youtube-active`. */
  readonly startActive?: boolean;
}

/**
 * Starts YouTube's MAIN-world bridge: read-only Polymer / ViewModel card reader,
 * Shorts ad detector, `#movie_player` actions, and `yt-navigate-finish` events.
 */
export function startYouTubePageWorld(
  host: EventTarget = globalThis,
  doc: Document = document,
  { startActive = true }: YouTubePageWorldOptions = {},
): YouTubePageWorldHandle {
  const counters = { navigations: 0, lockupsRead: 0, legacyCardsRead: 0, adsRead: 0 };
  const winRecord = host as unknown as Record<string, unknown>;
  let active = false;
  let emitter!: PageWorldEmitter;

  const snapshot = (): YouTubeRuntimeStats => ({
    navigations: counters.navigations,
    lockupsRead: counters.lockupsRead,
    legacyCardsRead: counters.legacyCardsRead,
    adsRead: counters.adsRead,
    isPremium: detectYouTubePremium(winRecord),
  });

  const onNavigateFinish = (event: Event): void => {
    counters.navigations++;
    const detail = (event as CustomEvent<Record<string, unknown>>).detail;
    const pageType =
      isObject(detail) && typeof detail.pageType === 'string' ? detail.pageType : null;
    emitter.emit('youtube:navigate', { pageType });
    emitter.emit('youtube:runtime-stats', snapshot());
  };

  const setActive = (enabled: boolean): void => {
    if (enabled === active) {
      return;
    }
    active = enabled;
    if (active) {
      doc.addEventListener('yt-navigate-finish', onNavigateFinish);
      emitter.emit('youtube:runtime-stats', snapshot());
    } else {
      doc.removeEventListener('yt-navigate-finish', onNavigateFinish);
    }
  };

  const readers: PageReaders = {
    'yt-item-meta': (element) => readYouTubeItemMeta(element, counters),
    'yt-shorts-ad': (element) => readYouTubeShortsAd(element),
    [INSPECT_ELEMENT_READER]: inspectYouTubeElementStructure,
  };

  const actions: PageActions = {
    'yt-player-command': (payload) => runPlayerCommand(doc, winRecord, payload),
  };

  const toggles: PageToggles = {
    'youtube-active': (enabled) => {
      setActive(enabled);
      return snapshot();
    },
  };

  emitter = servePageWorld(readers, toggles, actions);
  emitter.onDispose(() => setActive(false));
  if (startActive) {
    setActive(true);
  }

  return {
    emitter,
    dispose: () => emitter.dispose(),
  };
}
