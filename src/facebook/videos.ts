import type { Locate } from '../core/locator';
import type { PageWatcher } from '../core/page-watcher';
import { callSafely, Listeners } from '../core/listeners';
import { createLogger } from '../core/log';
import { pageWatcher } from '../core/page-watcher';
import { isReelPageType, pageContext } from './page';
import {
  REEL_CARD,
  VIDEO,
  VIDEO_CONTAINER,
  VIDEO_CONTROL,
  VIDEO_POST,
  VIDEO_SLIDER,
} from './selectors';
import { storyBottomStrip, storyCardOf, storyHeaderOf } from './stories';

const log = createLogger('videos');
const MAX_COVER_LINK_DEPTH = 4;
const COVER_LINK_SELECTOR = 'a[href], [role="link"]';

function coversVideo(element: Element, videoRect: DOMRect, videoArea: number): boolean {
  const rect = element.getBoundingClientRect();
  const overlapW = Math.min(rect.right, videoRect.right) - Math.max(rect.left, videoRect.left);
  const overlapH = Math.min(rect.bottom, videoRect.bottom) - Math.max(rect.top, videoRect.top);
  return overlapW > 0 && overlapH > 0 && overlapW * overlapH >= videoArea / 2;
}

function hasOtherVideo(candidate: Element, visitedChild: Element): boolean {
  for (const child of candidate.children) {
    if (child !== visitedChild && (child.tagName === 'VIDEO' || child.querySelector('video'))) {
      return true;
    }
  }
  return false;
}

function hasSiblingCoverLink(
  candidate: Element,
  visitedChild: Element,
  videoRect: DOMRect,
  videoArea: number,
): boolean {
  for (const child of candidate.children) {
    if (child === visitedChild) {
      continue;
    }
    if (child.matches(COVER_LINK_SELECTOR) && coversVideo(child, videoRect, videoArea)) {
      return true;
    }
    for (const link of child.querySelectorAll(COVER_LINK_SELECTOR)) {
      if (coversVideo(link, videoRect, videoArea)) {
        return true;
      }
    }
  }
  return false;
}

/** Where a video is shown: in a post, in the reel viewer, in the stories viewer, or anywhere else. */
export type VideoSurface = 'feed' | 'other' | 'reel' | 'story';

/** A `<video>` element on the page. */
export interface Video {
  readonly element: HTMLVideoElement;
  /**
   * The element Facebook wraps the video in, or the video's parent when no
   * wrapper is found. In the stories viewer it is the story card, which
   * holds Facebook's layers over the picture, so what is put in it goes
   * above them. Null while the video is not in the page. It is looked up
   * each time it is read, because Facebook can move a video.
   */
  readonly container: HTMLElement | null;
  /** Looked up each time it is read, like `container`. */
  readonly surface: VideoSurface;
  /**
   * Facebook's controls that can lie over the video: the buttons, sliders
   * and links in the smallest element that holds the video's container and
   * every slider of Facebook's that belongs to the video, and in the stories
   * viewer the element that holds the story's header too. Facebook keeps
   * them in the page after they fade out, and some have no size, so measure
   * them to know where they are. `onControls` reports when they may have
   * moved.
   */
  readonly controls: () => VideoControl[];
  /**
   * Facebook's element over the video's bottom edge that takes the pointer
   * there and is not a control, such as the invisible strip in a story's
   * card, or null. Reads layout.
   */
  readonly bottomCover: () => Element | null;
}

/** One of Facebook's controls in a video's player. */
export interface VideoControl {
  readonly element: Element;
  /** True for a slider that runs from side to side, such as the position slider. */
  readonly bar: boolean;
}

type VideoListener = (video: Video) => void;

class TrackedVideo implements Video {
  readonly element: HTMLVideoElement;
  /** Facebook's sliders that belong to this video. */
  readonly sliders = new Set<Element>();
  /** True once the video has played since it was loaded. */
  started = false;
  readonly #locate: Locate;

  constructor(element: HTMLVideoElement, locate: Locate) {
    this.element = element;
    this.#locate = locate;
  }

  get container(): HTMLElement | null {
    if (!this.element.isConnected) {
      return null;
    }
    const card = this.#storyCard();
    if (card) {
      return card;
    }
    const parent = this.element.parentElement;
    const wrapper = parent && this.#locate(VIDEO_CONTAINER).closest(parent);
    const base = wrapper instanceof HTMLElement ? wrapper : parent;
    return base ? this.#aboveLinkCover(base) : null;
  }

  /**
   * When a shared Reel or video card lays a sibling full-frame link over the
   * video wrapper, climb to the nearest single-video ancestor holding that
   * cover so overlays (scrubber, download button) mount above the link.
   */
  #aboveLinkCover(base: HTMLElement): HTMLElement {
    const videoRect = this.element.getBoundingClientRect();
    const videoArea = videoRect.width * videoRect.height;
    if (videoArea <= 0) {
      return base;
    }
    const post = this.#locate(VIDEO_POST).closest(base);
    let container = base;
    let prev: HTMLElement = base;
    let candidate = prev.parentElement;
    for (
      let depth = 0;
      depth < MAX_COVER_LINK_DEPTH && candidate && candidate !== document.body;
      depth++
    ) {
      if (candidate === post || hasOtherVideo(candidate, prev)) {
        break;
      }
      if (hasSiblingCoverLink(candidate, prev, videoRect, videoArea)) {
        container = candidate;
      }
      prev = candidate;
      candidate = candidate.parentElement;
    }
    return container;
  }

  get surface(): VideoSurface {
    if (this.#storyCard()) {
      return 'story';
    }
    if (isReelPageType(pageContext().type)) {
      if (this.#locate(REEL_CARD).closest(this.element)) {
        return 'reel';
      }
      return this.#locate(VIDEO_POST).closest(this.element) ? 'feed' : 'reel';
    }
    if (this.#locate(VIDEO_POST).closest(this.element)) {
      return 'feed';
    }
    return this.#locate(REEL_CARD).closest(this.element) ? 'reel' : 'other';
  }

  /** The story card the video is in, on a stories page. */
  #storyCard(): HTMLElement | null {
    return storyCardOf(this.element, this.#locate);
  }

  bottomCover(): Element | null {
    const card = this.element.isConnected ? this.#storyCard() : null;
    return card && storyBottomStrip(card, this.element, this.#locate);
  }

  controls(): VideoControl[] {
    const card = this.element.isConnected ? this.#storyCard() : null;
    // A story's header buttons on the right lie outside its card, and a
    // slider can lie outside the container, as in the reel viewer.
    let player: Element | null =
      (card && storyHeaderOf(card, this.#locate)?.root) || card || this.container;
    for (const slider of this.sliders) {
      // One Facebook has just taken out is forgotten once the watch reports it.
      if (!slider.isConnected) {
        continue;
      }
      while (player && !player.contains(slider)) {
        player = player.parentElement;
      }
    }
    const sliders = this.#locate(VIDEO_SLIDER);
    return (player ? this.#locate(VIDEO_CONTROL).all(player) : []).map((element) => ({
      element,
      bar: sliders.matches(element) && element.getAttribute('aria-orientation') !== 'vertical',
    }));
  }
}

/**
 * Finds the videos on the page and follows them as Facebook adds and removes
 * them. Nothing runs until the first `onAdd` call, and it stops again once
 * nothing listens with `onAdd`.
 *
 * Facebook's own controls are found from their sliders. A slider belongs to
 * the video `around` finds for it, so nothing of the player's markup is
 * needed but the slider role.
 */
export class Videos {
  readonly #locate: Locate;
  readonly #watch: PageWatcher['watch'];
  readonly #added = new Listeners<[Video]>(log);
  readonly #removed = new Listeners<[Video]>(log);
  readonly #controls = new Listeners<[Video]>(log);
  readonly #videos = new Map<Element, TrackedVideo>();
  /** Facebook's sliders, each with its video, or null while that is not known. */
  readonly #sliders = new Map<Element, TrackedVideo | null>();
  #stop: (() => void)[] = [];

  constructor(
    locate: Locate,
    watch: PageWatcher['watch'] = (selector, handlers, options) =>
      pageWatcher.watch(selector, handlers, options),
  ) {
    this.#locate = locate;
    this.#watch = watch;
  }

  /**
   * Calls `listener` with every video already on the page and each one that
   * arrives later. Returns a function that stops it.
   */
  onAdd(listener: VideoListener): () => void {
    for (const video of this.#videos.values()) {
      callSafely(log, listener, video);
    }
    const remove = this.#added.add(listener);
    this.#start();
    return () => {
      remove();
      if (this.#added.size === 0) {
        this.#end();
      }
    };
  }

  /** Calls `listener` when a video it was told about leaves the page. */
  onRemove(listener: VideoListener): () => void {
    return this.#removed.add(listener);
  }

  /**
   * Calls `listener` when Facebook's controls on a video may have moved: one
   * of its sliders came to the video or left it, the element was emptied to
   * be given another video, or the video started playing for the first time
   * since it was loaded.
   */
  onControls(listener: VideoListener): () => void {
    return this.#controls.add(listener);
  }

  /**
   * The video `element` is, or else the one in the nearest element above it
   * that holds any video, when that element holds only one. This tells which
   * video something drawn over a video belongs to, without knowing the
   * player's markup. The search goes no higher than `within`, which defaults
   * to the page body. Only finds videos while something listens with `onAdd`.
   */
  around(element: Element, within?: Element): Video | undefined {
    return this.#around(element, within);
  }

  #start(): void {
    if (this.#stop.length > 0) {
      return;
    }
    // Videos first, so the sliders already on the page find theirs.
    this.#stop = [
      this.#watch(this.#locate(VIDEO), {
        added: (element) => this.#enter(element),
        removed: (element) => this.#leave(element),
      }),
      this.#watch(this.#locate(VIDEO_SLIDER), {
        added: (slider) => this.#sliderAdded(slider),
        removed: (slider) => this.#sliderRemoved(slider),
      }),
    ];
    // A listener told about a video above may have stopped the last `onAdd`
    // before the watches were kept, so `#end` could not stop them.
    if (this.#added.size === 0) {
      this.#end();
    }
  }

  #end(): void {
    for (const stop of this.#stop.splice(0)) {
      stop();
    }
    for (const element of this.#videos.keys()) {
      this.#unlisten(element);
    }
    this.#videos.clear();
    this.#sliders.clear();
  }

  #enter(element: Element): void {
    if (!(element instanceof HTMLVideoElement) || this.#videos.has(element)) {
      return;
    }
    const video = new TrackedVideo(element, this.#locate);
    this.#videos.set(element, video);
    element.addEventListener('playing', this.#playing);
    element.addEventListener('emptied', this.#emptied);
    this.#added.emit(video);
    // A slider that arrived before its video, in the same player.
    let container: HTMLElement | null | undefined;
    for (const [slider, owner] of this.#sliders) {
      if (owner !== null) {
        continue;
      }
      container ??= video.container;
      if (container?.contains(slider)) {
        this.#sliderAdded(slider);
      }
    }
  }

  #leave(element: Element): void {
    const video = this.#videos.get(element);
    if (!video) {
      return;
    }
    this.#videos.delete(element);
    this.#unlisten(element);
    for (const [slider, owner] of this.#sliders) {
      if (owner === video) {
        this.#sliders.set(slider, null);
      }
    }
    video.sliders.clear();
    this.#removed.emit(video);
  }

  // Facebook can draw its controls when a video starts.
  readonly #playing = (event: Event): void => {
    const video = event.target instanceof Element ? this.#videos.get(event.target) : undefined;
    if (video && !video.started) {
      video.started = true;
      this.#controls.emit(video);
    }
  };

  readonly #emptied = (event: Event): void => {
    const video = event.target instanceof Element ? this.#videos.get(event.target) : undefined;
    if (video) {
      video.started = false;
      this.#controls.emit(video);
    }
  };

  #unlisten(element: Element): void {
    element.removeEventListener('playing', this.#playing);
    element.removeEventListener('emptied', this.#emptied);
  }

  #sliderAdded(slider: Element): void {
    const owner = this.#around(slider) ?? null;
    this.#sliders.set(slider, owner);
    if (owner) {
      owner.sliders.add(slider);
      this.#controls.emit(owner);
    }
  }

  #sliderRemoved(slider: Element): void {
    const owner = this.#sliders.get(slider);
    this.#sliders.delete(slider);
    if (owner?.sliders.delete(slider)) {
      this.#controls.emit(owner);
    }
  }

  #around(element: Element, within: Element = document.body): TrackedVideo | undefined {
    if (this.#videos.size === 0) {
      return undefined;
    }
    const own = this.#videos.get(element);
    if (own) {
      return own;
    }
    if (element === within || !within.contains(element)) {
      return undefined;
    }
    // Fast-path: collect connected tracked videos inside `within` without allocating
    // unless 2+ exist. When `within` holds a single video, return it in O(trackedVideos).
    let first: readonly [Element, TrackedVideo] | undefined;
    let candidates: Array<readonly [Element, TrackedVideo]> | undefined;
    for (const entry of this.#videos) {
      if (!entry[0].isConnected || !within.contains(entry[0])) {
        continue;
      }
      if (first) {
        candidates ??= [first];
        candidates.push(entry);
      } else {
        first = entry;
      }
    }
    if (!first) {
      return undefined;
    }
    if (!candidates) {
      return first[1];
    }
    // Multiple videos share `within`: find the lowest ancestor of `element` up to
    // `within` containing exactly one tracked video via native `contains()`.
    let node = element.parentElement;
    while (node) {
      let match: TrackedVideo | undefined;
      let count = 0;
      for (const [videoEl, tracked] of candidates) {
        if (node.contains(videoEl)) {
          count++;
          match = tracked;
          if (count > 1) {
            return undefined;
          }
        }
      }
      if (count === 1) {
        return match;
      }
      if (node === within) {
        break;
      }
      node = node.parentElement;
    }
    return undefined;
  }
}
