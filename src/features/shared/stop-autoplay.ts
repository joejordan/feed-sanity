// Shared Stop Video Autoplay engine for feed & player videos across sites.
//
// Pauses newly mounted autoplaying `<video>` elements until the user explicitly
// interacts with the video (click/tap on the video or its container, Space/Enter
// keyboard activation, or Feed Sanity's own click-to-pause handler via
// `markVideoUserAllowed`).

import type { OptionSpec } from '../../core/options';
import type { Scope } from '../../core/scope';
import { containsAcrossShadows, isEditableTarget } from '../../core/dom';
import { OWN_ATTR } from '../../core/surface';

export interface StopAutoplayVideoItem {
  readonly element: HTMLVideoElement;
  readonly container: HTMLElement | null;
}

export interface StopAutoplaySource<Item extends StopAutoplayVideoItem = StopAutoplayVideoItem> {
  readonly onAdd: (listener: (item: Item) => void) => () => void;
  readonly onRemove: (listener: (item: Item) => void) => () => void;
  readonly onControls?: (listener: (item: Item) => void) => () => void;
}

const OWN_SELECTOR = `[${OWN_ATTR}]`;

/** Standard `OptionSpec` metadata for Stop Video Autoplay across video-feed sites. */
export function stopAutoplayOptionSpec(
  description = 'Prevent feed videos from autoplaying until you explicitly click to play them.',
): OptionSpec & { readonly default: boolean } {
  return {
    section: 'Media',
    group: 'Videos',
    title: 'Stop video autoplay',
    description,
    keywords: ['autoplay', 'video', 'pause', 'mute', 'quiet'],
    default: false,
  };
}

/**
 * Tracks videos explicitly played by the user across features (including click-to-pause
 * handlers that call `stopImmediatePropagation()` before `globalThis` capture listeners).
 * Keyed weakly so unmounted `<video>` elements are garbage-collected automatically.
 */
const userAllowedVideos = new WeakSet<HTMLVideoElement>();

/** Marks `video` as user-initiated so active Stop Autoplay guards allow playback. */
export function markVideoUserAllowed(video: HTMLVideoElement): void {
  userAllowedVideos.add(video);
}

/**
 * Guards every video emitted by `source` against autoplay until a user gesture
 * targets the video/container or `markVideoUserAllowed(video)` is called.
 */
export function startStopAutoplay<Item extends StopAutoplayVideoItem>(
  source: StopAutoplaySource<Item>,
  scope: Scope,
  { shouldGuard }: { readonly shouldGuard?: (item: Item) => boolean } = {},
): void {
  const containerToVideos = new Map<HTMLElement, Set<HTMLVideoElement>>();
  const guardedVideos = new Map<
    HTMLVideoElement,
    {
      readonly item: Item;
      container: HTMLElement;
      readonly onPlay: () => void;
      readonly onLoadedMetadata: () => void;
    }
  >();

  const addContainerMapping = (container: HTMLElement, video: HTMLVideoElement): void => {
    let videos = containerToVideos.get(container);
    if (!videos) {
      videos = new Set();
      containerToVideos.set(container, videos);
    }
    videos.add(video);
  };

  const removeContainerMapping = (container: HTMLElement, video: HTMLVideoElement): void => {
    const videos = containerToVideos.get(container);
    if (!videos) {
      return;
    }
    videos.delete(video);
    if (videos.size === 0) {
      containerToVideos.delete(container);
    }
  };

  const resolveContainer = (item: Item): HTMLElement =>
    item.container ?? item.element.parentElement ?? item.element;

  const syncContainer = (item: Item): void => {
    const entry = guardedVideos.get(item.element);
    if (!entry) {
      return;
    }
    const nextContainer = resolveContainer(item);
    if (nextContainer !== entry.container) {
      removeContainerMapping(entry.container, item.element);
      entry.container = nextContainer;
      addContainerMapping(nextContainer, item.element);
    }
  };

  const detachVideo = (video: HTMLVideoElement): void => {
    const entry = guardedVideos.get(video);
    if (!entry) {
      return;
    }
    guardedVideos.delete(video);
    video.removeEventListener('play', entry.onPlay);
    video.removeEventListener('loadedmetadata', entry.onLoadedMetadata);
    removeContainerMapping(entry.container, video);
  };

  const allow = (video: HTMLVideoElement): void => {
    userAllowedVideos.add(video);
    detachVideo(video);
  };

  const allowAll = (videos: ReadonlySet<HTMLVideoElement>): void => {
    for (const video of [...videos]) {
      allow(video);
    }
  };

  const allowVideoFromEvent = (event: Event): void => {
    if (guardedVideos.size === 0) {
      return;
    }
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
    for (const node of path) {
      if (node instanceof Element && node.hasAttribute(OWN_ATTR)) {
        return;
      }
      if (node instanceof HTMLVideoElement && guardedVideos.has(node)) {
        allow(node);
        return;
      }
      if (node instanceof HTMLElement) {
        const videos = containerToVideos.get(node);
        if (videos) {
          allowAll(videos);
          return;
        }
      }
    }
    // Only fall back to containment walks when `composedPath()` is empty (e.g. synthetic events).
    if (path.length === 0 && event.target instanceof Node) {
      if (event.target instanceof Element && event.target.closest(OWN_SELECTOR)) {
        return;
      }
      if (event.target instanceof HTMLVideoElement && guardedVideos.has(event.target)) {
        allow(event.target);
        return;
      }
      for (const [container, videos] of containerToVideos) {
        if (containsAcrossShadows(container, event.target)) {
          allowAll(videos);
          return;
        }
      }
    }
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    if (
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      (event.key !== ' ' && event.key !== 'Enter')
    ) {
      return;
    }
    const origin =
      typeof event.composedPath === 'function'
        ? (event.composedPath()[0] ?? event.target)
        : event.target;
    if (isEditableTarget(origin)) {
      return;
    }
    allowVideoFromEvent(event);
  };

  globalThis.addEventListener('pointerdown', allowVideoFromEvent, true);
  globalThis.addEventListener('keydown', onKeyDown, true);

  const guardVideo = (item: Item): void => {
    if (shouldGuard && !shouldGuard(item)) {
      return;
    }
    const video = item.element;
    if (guardedVideos.has(video) || userAllowedVideos.has(video)) {
      return;
    }
    const container = resolveContainer(item);
    const onPlay = (): void => {
      if (userAllowedVideos.has(video)) {
        detachVideo(video);
        return;
      }
      video.pause();
    };
    const onLoadedMetadata = (): void => {
      syncContainer(item);
    };
    addContainerMapping(container, video);
    guardedVideos.set(video, { item, container, onPlay, onLoadedMetadata });
    video.addEventListener('play', onPlay);
    video.addEventListener('loadedmetadata', onLoadedMetadata, { once: true });
    video.autoplay = false;
    if (!video.paused) {
      video.pause();
    }
  };

  scope.add(source.onAdd(guardVideo));
  if (source.onControls) {
    scope.add(source.onControls(syncContainer));
  }
  scope.add(
    source.onRemove((item) => {
      detachVideo(item.element);
    }),
  );
  scope.add(() => {
    globalThis.removeEventListener('pointerdown', allowVideoFromEvent, true);
    globalThis.removeEventListener('keydown', onKeyDown, true);
    for (const [video, entry] of guardedVideos) {
      video.removeEventListener('play', entry.onPlay);
      video.removeEventListener('loadedmetadata', entry.onLoadedMetadata);
    }
    guardedVideos.clear();
    containerToVideos.clear();
  });
}
