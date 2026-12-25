import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FakeStory } from './testing';
import {
  findStoriesStage,
  storyBottomStrip,
  storyCardOf,
  storyHeaderOf,
  storyMenuOpen,
  storyPauseButton,
} from './stories';
import { addStory, fakeLocate, placeAt } from './testing';

describe('stories', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  afterEach(() => {
    history.replaceState({}, '', '/');
  });

  it('finds the story card a picture is in, on a stories page only', () => {
    const { card, video, part } = addStory();

    expect(storyCardOf(video as HTMLVideoElement, fakeLocate)).toBe(card);
    expect(storyCardOf(part('avatar'), fakeLocate)).toBe(card);
    // The header's buttons on the right are not in the card.
    expect(storyCardOf(part('menu'), fakeLocate)).toBeNull();

    history.replaceState({}, '', '/watch/');
    expect(storyCardOf(video as HTMLVideoElement, fakeLocate)).toBeNull();
  });

  it("finds the header's menu button outside the card, and the pause button left of it", () => {
    const { card, part } = addStory();

    const header = storyHeaderOf(card, fakeLocate);
    expect(header?.root).toBe(part('stage'));
    expect(header?.menu).toBe(part('menu'));
    expect(storyPauseButton(card, fakeLocate)).toBe(part('pause'));
  });

  it('finds the pause button of a photo story too', () => {
    const { card, part } = addStory({ photo: true });

    expect(storyPauseButton(card, fakeLocate)).toBe(part('pause'));
  });

  it("tells whether the story's menu is open", () => {
    const { card, part } = addStory();
    expect(storyMenuOpen(card, fakeLocate)).toBe(false);

    part('menu').setAttribute('aria-expanded', 'true');

    expect(storyMenuOpen(card, fakeLocate)).toBe(true);
  });

  it('takes no element with an ID for a story card unless the picture layer is its child', () => {
    const { card, part } = addStory();
    part('frame').closest('[data-pagelet]')?.removeAttribute('data-pagelet');

    expect(storyCardOf(part('frame'), fakeLocate)).toBeNull();
    expect(card.hasAttribute('data-id')).toBe(true);
  });

  it("finds Facebook's empty strip that takes the pointer along the video's bottom edge", () => {
    const { card, video, part } = addStory();
    // The caption band, also empty and along the bottom, lets the pointer through.
    placeAt(part('caption'), 100, 610, 356, 23);
    part('caption').style.pointerEvents = 'none';

    expect(storyBottomStrip(card, video as Element, fakeLocate)).toBe(part('strip'));
  });

  it.each<[string, (strip: HTMLElement, story: FakeStory) => void]>([
    ['lets the pointer through', (strip) => strip.style.setProperty('pointer-events', 'none')],
    ['lies off the bottom edge', (strip) => placeAt(strip, 100, 300, 356, 12)],
    ['is too tall', (strip) => placeAt(strip, 100, 593, 356, 40)],
    ['is less than half as wide', (strip) => placeAt(strip, 100, 621, 170, 12)],
    ['holds something', (strip) => strip.append(document.createElement('span'))],
    ["is not the card's own", (strip, { part }) => part('frame').append(strip)],
  ])('takes no strip that %s', (_, change) => {
    const story = addStory();
    change(story.part('strip'), story);

    expect(storyBottomStrip(story.card, story.video as Element, fakeLocate)).toBeNull();
  });

  it('finds no pause button where none is just left of the menu button', () => {
    const { card } = addStory({ pause: false });

    expect(storyPauseButton(card, fakeLocate)).toBeNull();
  });

  it("finds no header when the menu button is not over the card's top, even after finding it there", () => {
    const { card, part } = addStory();
    expect(storyHeaderOf(card, fakeLocate)).not.toBeNull();
    placeAt(part('menu'), 420, 400, 32, 24);

    expect(storyHeaderOf(card, fakeLocate)).toBeNull();
    expect(storyPauseButton(card, fakeLocate)).toBeNull();
  });

  describe('findStoriesStage', () => {
    it('finds the stage sibling inside a Home push-view role="dialog" without role="main"', () => {
      document.body.innerHTML = `
        <div id="home-shell">
          <div role="banner">Top bar</div>
          <div role="navigation" id="home-rail">Home left rail</div>
          <div role="main" id="home-main">
            <div data-pagelet="Stories"><div data-id="tray-1"><div data-pagelet="tray"></div></div></div>
            <div role="feed">Home feed</div>
          </div>
          <div role="dialog" id="stories-dialog">
            <div id="dialog-flex">
              <div id="sidebar-wrap">
                <div role="navigation" aria-label="Stories" id="stories-nav">All stories</div>
              </div>
              <div id="stage-pane">
                <div id="stage-inner">
                  <div data-id="story-1"><div data-pagelet="StoryLayer"><video></video></div></div>
                </div>
              </div>
            </div>
          </div>
        </div>
      `;

      expect(findStoriesStage(document)).toBe(document.querySelector('#stage-pane'));
    });

    it('climbs above an inner role="main" to its enclosing non-chrome stage wrapper on direct /stories/ loads', () => {
      document.body.innerHTML = `
        <div id="stories-root">
          <div role="banner">Top bar</div>
          <div id="layout">
            <div role="navigation" aria-label="Stories">All stories</div>
            <div id="black-backdrop">
              <div role="main" id="inner-main">
                <div data-id="story-1"><div data-pagelet="StoryLayer"><video></video></div></div>
              </div>
            </div>
          </div>
        </div>
      `;

      expect(findStoriesStage(document)).toBe(document.querySelector('#black-backdrop'));
    });

    it('finds the loading stage pane beside the Stories sidebar inside role="dialog" before the story card mounts', () => {
      document.body.innerHTML = `
        <div role="dialog" id="stories-dialog">
          <div id="dialog-flex">
            <div id="sidebar-wrap"><div role="navigation" aria-label="Stories">All stories</div></div>
            <div id="loading-stage"><div role="progressbar"></div></div>
          </div>
        </div>
      `;

      expect(findStoriesStage(document)).toBe(document.querySelector('#loading-stage'));
    });

    it('finds a narrow-viewport push-view dialog with no sidebar and ignores unrelated modal popups or Home trays', () => {
      document.body.innerHTML = `
        <div role="main" id="home-main">
          <div data-pagelet="Stories"><div data-id="tray-1"><div data-pagelet="tray"></div></div></div>
          <div role="feed">Feed</div>
        </div>
        <div role="dialog" id="mute-modal">
          <h2>Mute story?</h2>
          <button type="button">Cancel</button>
        </div>
      `;
      expect(findStoriesStage(document)).toBeNull();

      document.body.innerHTML = `
        <div role="dialog" id="narrow-stories-dialog">
          <div data-id="story-2"><div data-pagelet="StoryLayer"><img alt="" /></div></div>
        </div>
        <div role="dialog" id="share-modal"><span>Share</span></div>
      `;
      expect(findStoriesStage(document)).toBe(document.querySelector('#narrow-stories-dialog'));
    });

    it('picks the outermost loading stage pane over sidebar-internal headers and rejects sidebar-only headers', () => {
      document.body.innerHTML = `
        <div role="dialog" id="stories-dialog">
          <div id="dialog-flex">
            <div id="sidebar-wrap">
              <div id="sidebar-header"><h1>Stories</h1><a href="/stories/settings">Settings</a></div>
              <div role="navigation" aria-label="Stories">All stories</div>
            </div>
            <div id="loading-stage"><div role="progressbar"></div></div>
          </div>
        </div>
      `;
      expect(findStoriesStage(document)).toBe(document.querySelector('#loading-stage'));

      // Before `#loading-stage` mounts, sidebar header & empty scrollbar track must never be marked.
      document.querySelector('#loading-stage')?.remove();
      expect(findStoriesStage(document)).toBeNull();
    });

    it('rejects [data-id] > [data-pagelet] units inside [role="feed"] and falls back to dialog video or direct [role="main"]', () => {
      document.body.innerHTML = `
        <div role="main" id="home-main">
          <div role="feed">
            <div data-id="feed-unit-1"><div data-pagelet="FeedUnit_0">Post</div></div>
          </div>
        </div>
        <div role="dialog" id="stories-dialog">
          <div id="dialog-flex">
            <div role="navigation" aria-label="Stories">All stories</div>
            <div id="video-stage"><video></video></div>
          </div>
        </div>
      `;
      expect(findStoriesStage(document)).toBe(document.querySelector('#video-stage'));

      // Direct `/stories/` landing view with no story card or video yet falls back to non-feed `[role="main"]`.
      document.body.innerHTML = `
        <div role="banner">Top bar</div>
        <div role="navigation" aria-label="Stories">All stories</div>
        <div role="main" id="empty-stories-main"><span>Select a story to open</span></div>
      `;
      expect(findStoriesStage(document)).toBe(document.querySelector('#empty-stories-main'));
    });

    it('keeps finding the visually painted Stories stage when a transient modal marks it aria-hidden="true"', () => {
      document.body.innerHTML = `
        <div role="dialog" id="stories-dialog" aria-hidden="true">
          <div id="dialog-flex">
            <div role="navigation" aria-label="Stories">All stories</div>
            <div id="stage-pane">
              <div data-id="story-1"><div data-pagelet="StoryLayer"><video></video></div></div>
            </div>
          </div>
        </div>
        <div role="dialog" id="mute-modal">
          <h2>Mute story?</h2>
          <button type="button">Cancel</button>
        </div>
      `;
      expect(findStoriesStage(document)).toBe(document.querySelector('#stage-pane'));

      // Hard `[hidden]` stages remain excluded.
      document.querySelector('#stories-dialog')?.setAttribute('hidden', '');
      expect(findStoriesStage(document)).toBeNull();
    });
  });
});
