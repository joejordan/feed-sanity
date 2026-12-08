// Zero-dependency DOM predicates shared between YouTube's MAIN-world bridge and
// isolated-world feed/player modules (keeps MAIN-world bundle minimal).

const AD_CONTAINER_SELECTOR = 'ytd-ad-slot-renderer, ytd-in-feed-ad-layout-renderer';
const AD_DESCENDANT_SELECTOR = `${AD_CONTAINER_SELECTOR}, ad-badge-view-model`;

/** True when `element` is, lives inside, or contains a YouTube feed/search/sidebar ad slot. */
export function isYouTubeAdCard(element: Element): boolean {
  const tag = element.localName;
  return (
    tag === 'ytd-ad-slot-renderer' ||
    tag === 'ytd-search-pyv-renderer' ||
    tag === 'ytd-in-feed-ad-layout-renderer' ||
    element.closest(AD_CONTAINER_SELECTOR) !== null ||
    element.querySelector(AD_DESCENDANT_SELECTOR) !== null
  );
}

/** True while `#movie_player` is actively displaying an interrupting video ad. */
export function isPlayerAdShowing(player: Element): boolean {
  return player.classList.contains('ad-showing') || player.classList.contains('ad-interrupting');
}
