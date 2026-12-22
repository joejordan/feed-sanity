// A decoration layer in front of the page, for the few things a scene wants the
// viewer to see over the content rather than behind it: frost in a corner of the
// glass, a snowflake drifting past.
//
// It never takes a click or a hover (`pointer-events: none`), sits in its own
// shadow root so the host page's styles and observers never see what is inside,
// and is sized by the viewport alone, so mounting it reads no layout. The layer
// is only in the page while it holds something: it mounts for the first
// decoration and leaves with the last.

import { SHADOW_ATTACHED_EVENT } from '../../../engines/shadow';
import { isOwnUiElement, OWN_ATTR } from '../../surface';
import { CLICK_FX_Z_INDEX } from '../../theme-engine/emitters';
import { THEME_TRANSITION_EASING, THEME_TRANSITION_MS } from '../../theming/transition';
import { isFullscreenSuspended, watchFullscreenSuspension } from '../fullscreen';
import { releaseCanvas } from './canvas';

export const FOREGROUND_OWN_VALUE = 'theme-foreground';

/** Above everything the page draws, just under the click effects and Feed Sanity's own popups. */
const FOREGROUND_Z_INDEX = CLICK_FX_Z_INDEX - 5;

/** A canvas pinned inside the foreground layer, sized in CSS px and drawn at `ratio` backing pixels. */
export interface ForegroundCanvas {
  readonly canvas: HTMLCanvasElement;
  readonly g: CanvasRenderingContext2D;
  /** Resizes the backing store. Returns true when the size changed and the canvas was cleared. */
  resize: (cssWidth: number, cssHeight: number, ratio: number) => boolean;
  /** Takes the canvas out of the layer and hands its pixels back at once. */
  release: () => void;
}

export interface ForegroundLayer {
  /** Puts a decoration in the layer, mounting the layer for the first one. */
  add: (el: HTMLElement) => void;
  /** Takes a decoration out. The layer leaves the page with the last one. */
  remove: (el: HTMLElement) => void;
  /** Adds a canvas at the CSS position given (`'top:0;left:0'`), or `null` where canvas is unavailable. */
  addCanvas: (placement: string) => ForegroundCanvas | null;
  /**
   * Puts the layer back if the page dropped it and reconciles suspension.
   * Pass `resweep = true` after mutating playback of animations inside the layer.
   */
  tend: (resweep?: boolean) => void;
  /** Fades the layer out for good, in step with a backdrop that is being crossfaded away. */
  retire: () => void;
  destroy: () => void;
}

const VIDEO_STOP_EVENTS = ['pause', 'ended', 'emptied', 'abort', 'error'] as const;

function isVideoElement(target: EventTarget | null): target is HTMLVideoElement {
  return (
    target !== null &&
    typeof target === 'object' &&
    'localName' in target &&
    (target as Element).localName === 'video'
  );
}

function animTarget(anim: Animation): Element | null {
  return anim.effect && 'target' in anim.effect
    ? ((anim.effect as KeyframeEffect).target as Element | null)
    : null;
}

function resumeAnim(anim: Animation): void {
  if (anim.playState !== 'paused') {
    return;
  }
  const target = animTarget(anim);
  if (target) {
    if (!target.isConnected) {
      return;
    }
    if (target instanceof HTMLElement && target.style.visibility === 'hidden') {
      return;
    }
  }
  anim.play();
}

/** The layer covers the whole page, or `within` when a scene is shown in one part of it. */
export function createForegroundLayer(doc: Document, within?: HTMLElement): ForegroundLayer {
  // Read each time: a page can replace its root element.
  const parentOf = (): HTMLElement | null => within ?? doc.documentElement ?? doc.body;
  let host: HTMLDivElement | null = null;
  let root: ParentNode | null = null;
  let retired = false;
  let hostHiddenState = false;
  let videoPlayingState = false;
  let needsAnimationSweep = false;
  const pausedAnims = new Set<Animation>();
  const hiddenForVideo = new Set<HTMLElement>();
  const playingVideos = new Set<HTMLVideoElement>();
  let watchedRoots = new WeakSet<Document | ShadowRoot>();
  let stopFullscreenWatch: (() => void) | null = null;
  let watchAbort: AbortController | null = null;

  const isHostHidden = (): boolean => isFullscreenSuspended(doc) || Boolean(doc.hidden);

  const isMovingChild = (target: Element | null): boolean =>
    target !== null && target !== host && target.localName !== 'canvas';

  const pauseIfRunning = (anim: Animation): void => {
    if (anim.playState === 'running') {
      anim.pause();
      pausedAnims.add(anim);
    }
  };

  const collectAnimations = (includeHost: boolean): Animation[] => {
    const found: Animation[] = [];
    if (includeHost && host && typeof host.getAnimations === 'function') {
      found.push(...host.getAnimations());
    }
    if (
      root &&
      root !== host &&
      'getAnimations' in root &&
      typeof root.getAnimations === 'function'
    ) {
      found.push(...(root as ShadowRoot).getAnimations());
    } else if (root) {
      for (const child of root.children) {
        if (typeof child.getAnimations === 'function') {
          found.push(...child.getAnimations());
        }
      }
    }
    return found;
  };

  const hasPlayingVideo = (): boolean => {
    if (playingVideos.size === 0) {
      return false;
    }
    for (const video of playingVideos) {
      if (!video.isConnected || video.paused || video.ended) {
        playingVideos.delete(video);
      }
    }
    return playingVideos.size > 0;
  };

  const hideTargetForVideo = (target: Element | null): void => {
    if (target && 'style' in target) {
      const el = target as HTMLElement;
      if (!hiddenForVideo.has(el)) {
        el.style.display = 'none';
        hiddenForVideo.add(el);
      }
    }
  };

  const reconcileSuspension = (): void => {
    if (!host) {
      return;
    }
    const nextHostHidden = isHostHidden();
    const nextVideoPlaying = !nextHostHidden && hasPlayingVideo();
    if (
      nextHostHidden === hostHiddenState &&
      nextVideoPlaying === videoPlayingState &&
      !needsAnimationSweep
    ) {
      return;
    }
    hostHiddenState = nextHostHidden;
    videoPlayingState = nextVideoPlaying;
    needsAnimationSweep = false;

    if (nextHostHidden) {
      for (const anim of collectAnimations(true)) {
        pauseIfRunning(anim);
      }
      host.style.display = 'none';
      return;
    }

    host.style.display = '';

    if (nextVideoPlaying) {
      // Keep static corner canvases visible while hiding moving foreground overlays (e.g. close
      // snow) so animated layers do not oscillate Windows DirectComposition video MPO planes.
      for (const anim of pausedAnims) {
        const target = animTarget(anim);
        if (isMovingChild(target)) {
          hideTargetForVideo(target);
          continue;
        }
        pausedAnims.delete(anim);
        resumeAnim(anim);
      }
      for (const anim of collectAnimations(false)) {
        const target = animTarget(anim);
        if (!isMovingChild(target)) {
          continue;
        }
        pauseIfRunning(anim);
        hideTargetForVideo(target);
      }
      return;
    }

    for (const el of hiddenForVideo) {
      el.style.display = '';
    }
    hiddenForVideo.clear();
    for (const anim of pausedAnims) {
      resumeAnim(anim);
    }
    pausedAnims.clear();
  };

  const onVideoPlay = (event: Event): void => {
    if (isVideoElement(event.target)) {
      playingVideos.add(event.target);
      reconcileSuspension();
    }
  };

  const onVideoStop = (event: Event): void => {
    if (isVideoElement(event.target) && playingVideos.delete(event.target)) {
      reconcileSuspension();
    }
  };

  const detachWatchers = (): void => {
    watchAbort?.abort();
    watchAbort = null;
    stopFullscreenWatch?.();
    stopFullscreenWatch = null;
    watchedRoots = new WeakSet();
    playingVideos.clear();
  };

  const observeVideoRoot = (target: Document | ShadowRoot, signal: AbortSignal): void => {
    const stack: Array<Document | ShadowRoot> = [target];
    while (stack.length > 0) {
      const current = stack.pop()!;
      if (watchedRoots.has(current)) {
        continue;
      }
      watchedRoots.add(current);
      current.addEventListener('playing', onVideoPlay, { capture: true, passive: true, signal });
      for (const evt of VIDEO_STOP_EVENTS) {
        current.addEventListener(evt, onVideoStop, { capture: true, passive: true, signal });
      }
      for (const video of current.querySelectorAll('video')) {
        if (!video.paused && !video.ended && video.readyState >= 2) {
          playingVideos.add(video);
        }
      }
      for (const el of current.querySelectorAll('*')) {
        if (el.shadowRoot && !isOwnUiElement(el)) {
          stack.push(el.shadowRoot);
        }
      }
    }
  };

  const onShadowAttached = (event: Event): void => {
    if (!watchAbort) {
      return;
    }
    const raw = typeof event.composedPath === 'function' ? event.composedPath()[0] : event.target;
    const hostEl = raw as Element | null;
    if (hostEl?.shadowRoot && !isOwnUiElement(hostEl)) {
      const before = playingVideos.size;
      observeVideoRoot(hostEl.shadowRoot, watchAbort.signal);
      if (playingVideos.size !== before) {
        reconcileSuspension();
      }
    }
  };

  const attachWatchers = (): void => {
    if (watchAbort) {
      return;
    }
    const abort = new AbortController();
    watchAbort = abort;
    watchedRoots = new WeakSet();
    stopFullscreenWatch = watchFullscreenSuspension(doc, reconcileSuspension);
    doc.addEventListener('visibilitychange', reconcileSuspension, {
      signal: abort.signal,
      passive: true,
    });
    doc.addEventListener(SHADOW_ATTACHED_EVENT, onShadowAttached, {
      capture: true,
      passive: true,
      signal: abort.signal,
    });
    observeVideoRoot(doc, abort.signal);
  };

  const mount = (): ParentNode | null => {
    const parent = parentOf();
    if (!parent) {
      return null;
    }
    if (!host || !root) {
      attachWatchers();
      const hidden = isHostHidden();
      hostHiddenState = hidden;
      videoPlayingState = !hidden && hasPlayingVideo();
      host = doc.createElement('div');
      host.setAttribute(OWN_ATTR, FOREGROUND_OWN_VALUE);
      host.setAttribute('aria-hidden', 'true');
      host.style.cssText = `position:${within ? 'absolute;container-type:size' : 'fixed'};inset:0;z-index:${FOREGROUND_Z_INDEX};pointer-events:none;overflow:hidden;contain:strict;opacity:${retired ? 0 : 1};transition:opacity ${THEME_TRANSITION_MS}ms ${THEME_TRANSITION_EASING};${hidden ? 'display:none;' : ''}`;
      root = typeof host.attachShadow === 'function' ? host.attachShadow({ mode: 'open' }) : host;
      parent.append(host);
      // Arrives the way its backdrop does, on the compositor and with no frame of ours.
      if (!retired && !hidden && typeof host.animate === 'function') {
        host.animate([{ opacity: 0 }, { opacity: 1 }], {
          duration: THEME_TRANSITION_MS,
          easing: THEME_TRANSITION_EASING,
        });
      }
    }
    return root;
  };

  const unmountIfEmpty = (): void => {
    if (host && root && root.childElementCount === 0) {
      detachWatchers();
      pausedAnims.clear();
      hiddenForVideo.clear();
      needsAnimationSweep = false;
      host.remove();
      host = null;
      root = null;
    }
  };

  return {
    add(el) {
      mount()?.append(el);
      if (hostHiddenState || videoPlayingState) {
        needsAnimationSweep = true;
      }
    },
    remove(el) {
      for (const anim of pausedAnims) {
        const target = animTarget(anim);
        if (target && (target === el || el.contains(target))) {
          pausedAnims.delete(anim);
        }
      }
      if (hiddenForVideo.delete(el)) {
        el.style.display = '';
      }
      el.remove();
      unmountIfEmpty();
    },
    addCanvas(placement) {
      const canvas = doc.createElement('canvas');
      const g = canvas.getContext('2d');
      if (!g) {
        return null;
      }
      canvas.style.cssText = `position:absolute;${placement};display:block;pointer-events:none;`;
      mount()?.append(canvas);
      let width = 0;
      let height = 0;
      let scale = 0;
      return {
        canvas,
        g,
        resize(cssWidth, cssHeight, ratio) {
          if (cssWidth === width && cssHeight === height && ratio === scale) {
            return false;
          }
          width = cssWidth;
          height = cssHeight;
          scale = ratio;
          canvas.width = Math.max(1, Math.ceil(cssWidth * ratio));
          canvas.height = Math.max(1, Math.ceil(cssHeight * ratio));
          canvas.style.width = `${cssWidth}px`;
          canvas.style.height = `${cssHeight}px`;
          g.setTransform(ratio, 0, 0, ratio, 0, 0);
          return true;
        },
        release() {
          canvas.remove();
          releaseCanvas(canvas);
          unmountIfEmpty();
        },
      };
    },
    tend(resweep = false) {
      if (!host) {
        return;
      }
      if (!host.isConnected) {
        parentOf()?.append(host);
      }
      if (resweep && (hostHiddenState || videoPlayingState)) {
        needsAnimationSweep = true;
      }
      reconcileSuspension();
    },
    retire() {
      retired = true;
      if (host) {
        host.style.opacity = '0';
      }
    },
    destroy() {
      detachWatchers();
      pausedAnims.clear();
      hiddenForVideo.clear();
      host?.remove();
      host = null;
      root = null;
    },
  };
}
