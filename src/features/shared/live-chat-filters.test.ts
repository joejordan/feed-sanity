import { afterEach, describe, expect, it, vi } from 'vitest';
import { getContentShieldTracker } from '../../core/content-signals';
import { createDomEnvironment } from '../../core/dom-env';
import { createLogger } from '../../core/log';
import { Options } from '../../core/options';
import { SavedData } from '../../core/saved';
import { Scope } from '../../core/scope';
import { HIDDEN_ATTR, OWN_ATTR } from '../../core/surface';
import { inMemoryStore } from '../../core/testing';
import { contentShieldKeys } from './content-shields';
import { createLiveChatFiltersFeature } from './live-chat-filters';

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const MOCK_CHAT_KEYS = contentShieldKeys('mock_chat', 'mock_chat_keywords');

function makeChatRow(
  author: string,
  buildBody?: (body: HTMLSpanElement) => void,
  id?: string,
): HTMLDivElement {
  const row = document.createElement('div');
  row.className = 'chat-entry';
  if (id) {
    row.id = id;
  }
  const user = document.createElement('span');
  user.className = 'chat-user';
  user.textContent = author;
  row.append(user);
  if (buildBody) {
    const body = document.createElement('span');
    body.className = 'chat-body';
    buildBody(body);
    row.append(body);
  }
  return row;
}

describe('createLiveChatFiltersFeature (site-agnostic live chat engine)', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    for (const stop of cleanups.splice(0)) {
      stop();
    }
    document.body.replaceChildren();
    document.head.replaceChildren();
  });

  it('filters emoji-only, emoji-limit, min-words, and muted keywords in direct-DOM live chats (Kick/Twitch pattern) with capability-scoped dock controls', async () => {
    const env = createDomEnvironment({ pierceShadow: false });
    const scope = new Scope();
    const store = inMemoryStore({
      'v2/mock/test/options': {
        [MOCK_CHAT_KEYS.emojiMode]: 'limit',
        [MOCK_CHAT_KEYS.maxEmojis]: 2,
        [MOCK_CHAT_KEYS.minWords]: 2,
      },
    });
    const options = new Options(store, 'v2/mock/test/options');
    const data = new SavedData(store, 'v2/mock/test');
    const tracker = getContentShieldTracker(data);

    const feature = createLiveChatFiltersFeature({
      id: 'mock_live_chat',
      logName: 'mock-chat',
      shieldKeys: MOCK_CHAT_KEYS,
      showDockKey: 'mock_chat_show_dock',
      messageSelector: '.chat-entry',
      resolveMessageContainer: (row) => row.querySelector('.chat-body'),
      isMentionElement: (el) => el.classList.contains('chat-mention'),
      cssToggles: [
        {
          id: 'gifts',
          optionKey: 'mock_hide_gifts',
          section: 'Live Chat',
          group: 'Live Streams',
          title: 'Hide gift banners',
          description: 'Hide gifted sub banners.',
          styleId: 'mock_hide_gifts_style',
          css: '.chat-gift { display: none !important; }',
        },
      ],
      tagPrefix: 'mock-chat',
    });

    options.register(feature.options ?? {});
    await options.load();

    cleanups.push(() => {
      scope.dispose();
      options.dispose();
      data.dispose();
      env.dispose();
    });

    const list = document.createElement('div');
    list.id = 'chat-list';

    // 1. Short 1-word message -> hidden by minWords = 2.
    const shortRow = makeChatRow(
      'User1',
      (body) => {
        body.textContent = 'W';
      },
      'm-1',
    );
    // 2. Mention + 1 word -> only 1 written word (mention excluded) -> hidden by minWords = 2.
    const mentionShortRow = makeChatRow(
      'User2',
      (body) => {
        const mention = document.createElement('span');
        mention.className = 'chat-mention';
        mention.textContent = '@streamer';
        body.append(mention, document.createTextNode(' gg'));
      },
      'm-2',
    );
    // 3. Emoji spam (3 emotes/emojis > maxEmojis = 2) despite 3 written words -> hidden by emoji-spam.
    const emojiSpamRow = makeChatRow(
      'User3',
      (body) => {
        const emote = document.createElement('img');
        emote.setAttribute('data-emote-id', '999');
        body.append(document.createTextNode('Great play today 🔥🔥 '), emote);
      },
      'm-3',
    );
    // 4. Clean substantive message with 2 emojis and 3 written words -> stays visible.
    const cleanRow = makeChatRow(
      'User4',
      (body) => {
        const emote = document.createElement('img');
        emote.className = 'emote';
        emote.setAttribute('alt', ':Pog:');
        body.append(document.createTextNode('Great clutch play 🔥 '), emote);
      },
      'm-4',
    );
    // 5. Unhydrated empty row -> never hidden until hydrated.
    const unhydratedRow = makeChatRow('User5', () => undefined, 'm-5');

    list.append(shortRow, mentionShortRow, emojiSpamRow, cleanRow, unhydratedRow);
    document.body.append(list);

    feature.setup({
      page: { env },
      options,
      data,
      log: createLogger('mock-chat'),
      scope,
      badge: () => undefined,
      child: () => {
        throw new Error('unused');
      },
    });
    await flush();

    expect(shortRow.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(mentionShortRow.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(emojiSpamRow.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(cleanRow.getAttribute(HIDDEN_ATTR)).toBeNull();
    expect(unhydratedRow.getAttribute(HIDDEN_ATTR)).toBeNull();
    expect(tracker.countFor('live-chat')).toBe(3);

    // Late hydration of unhydratedRow with a single emote hides it via minWords.
    const lateEmote = document.createElement('img');
    lateEmote.setAttribute('alt', ':KEKW:');
    unhydratedRow.querySelector('.chat-body')!.append(lateEmote);
    await flush();
    expect(unhydratedRow.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(tracker.countFor('live-chat')).toBe(4);

    // Verify floating dock popover exposes ONLY Live Chat capabilities (Emojis + Max emojis + Min written words + presets + CSS toggles).
    const dock = document.querySelector(`[${OWN_ATTR}="mock-chat-dock"]`);
    expect(dock).not.toBeNull();
    dock!.querySelector<HTMLButtonElement>(`[${OWN_ATTR}="mock-chat-dock-trigger"]`)!.click();
    const popover = document.querySelector<HTMLDivElement>('#fs-mock-chat-popover')!;
    expect(popover.hidden).toBe(false);
    expect(popover.textContent).toContain('Hide gift banners');
    expect(popover.textContent).toContain('Emojis');
    expect(popover.textContent).toContain('Max emojis');
    expect(popover.textContent).toContain('Min written words');
    expect(popover.textContent).not.toContain('Photos & videos');
    expect(popover.textContent).not.toContain('Hide tag-only');
    expect(popover.textContent).not.toContain('Limit @mention spam');

    // Increasing Max emojis in the dock popover from 2 -> 3 reveals `emojiSpamRow` live!
    const incMaxEmoji = popover.querySelector<HTMLButtonElement>(
      'button[aria-label="Increase maximum emojis"]',
    )!;
    incMaxEmoji.click();
    await flush();
    expect(options.get(MOCK_CHAT_KEYS.maxEmojis)).toBe(3);
    expect(emojiSpamRow.getAttribute(HIDDEN_ATTR)).toBeNull();
    expect(tracker.countFor('live-chat')).toBe(3);

    // Decreasing Min written words from 2 -> 1 reveals `shortRow` and `mentionShortRow` while keeping emote-only `unhydratedRow` hidden.
    const decMinWords = popover.querySelector<HTMLButtonElement>(
      'button[aria-label="Decrease minimum written words"]',
    )!;
    decMinWords.click();
    await flush();
    expect(options.get(MOCK_CHAT_KEYS.minWords)).toBe(1);
    expect(shortRow.getAttribute(HIDDEN_ATTR)).toBeNull();
    expect(mentionShortRow.getAttribute(HIDDEN_ATTR)).toBeNull();
    expect(unhydratedRow.getAttribute(HIDDEN_ATTR)).toBe('none');

    // Pausing via Show all reveals everything, and toggling CSS-only `Hide gift banners` does NOT unpause!
    popover.querySelector<HTMLButtonElement>(`[${OWN_ATTR}="mock-chat-pop-reveal"]`)!.click();
    await flush();
    expect(unhydratedRow.getAttribute(HIDDEN_ATTR)).toBeNull();

    popover.querySelector<HTMLButtonElement>(`[${OWN_ATTR}="mock-chat-extra-gifts"]`)!.click();
    await flush();
    expect(document.querySelector('#mock_hide_gifts_style')).not.toBeNull();
    expect(unhydratedRow.getAttribute(HIDDEN_ATTR)).toBeNull();

    // Selecting Off (Clean preset) disables all message shields while keeping the dock & open popover mounted!
    const offRadio = [...popover.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(
      (btn) => btn.textContent === 'Off',
    )!;
    offRadio.click();
    await flush();
    expect(document.querySelector(`[${OWN_ATTR}="mock-chat-dock"]`)).not.toBeNull();
    expect(popover.hidden).toBe(false);
    expect(popover.textContent).toContain('Live Chat filters');
    expect(tracker.countFor('live-chat')).toBe(0);
    // Turning the dock option off unmounts the dock cleanly while CSS clutter toggle stays active.
    await options.set('mock_chat_show_dock', false);
    await vi.waitFor(() => {
      expect(document.querySelector(`[${OWN_ATTR}="mock-chat-dock"]`)).toBeNull();
    });
    expect(tracker.hasReported('live-chat')).toBe(false);
    expect(document.querySelector('#mock_hide_gifts_style')).not.toBeNull();
  });

  it('wraps comma-separated messageSelector in :is(...) for prehide CSS and tracks shadow-DOM child hydration when pierceShadow is enabled', async () => {
    const env = createDomEnvironment({ pierceShadow: true });
    const scope = new Scope();
    const shadowKeys = contentShieldKeys('shadow_chat', 'shadow_chat_keywords');
    const store = inMemoryStore({
      'v2/shadow/test/options': {
        [shadowKeys.emojiMode]: 'emoji-only',
      },
    });
    const options = new Options(store, 'v2/shadow/test/options');
    const data = new SavedData(store, 'v2/shadow/test');

    const feature = createLiveChatFiltersFeature({
      id: 'shadow_live_chat',
      logName: 'shadow-chat',
      shieldKeys: shadowKeys,
      showDockKey: 'shadow_chat_show_dock',
      messageSelector: '.msg-a, .msg-b',
      resolveMessageContainer: (row) => row.shadowRoot?.querySelector('.body') ?? row,
      pierceShadow: true,
      prehide: {
        styleId: 'shadow_chat_prehide',
        checkedAttr: 'data-shadow-checked',
      },
      tagPrefix: 'shadow-chat',
    });

    options.register(feature.options ?? {});
    await options.load();
    cleanups.push(() => {
      scope.dispose();
      options.dispose();
      data.dispose();
      env.dispose();
    });

    const row = document.createElement('div');
    row.className = 'msg-a';
    const sr = row.attachShadow({ mode: 'open' });
    const body = document.createElement('span');
    body.className = 'body';
    sr.append(body);
    document.body.append(row);

    feature.setup({
      page: { env },
      options,
      data,
      log: createLogger('shadow-chat'),
      scope,
      badge: () => undefined,
      child: () => {
        throw new Error('unused');
      },
    });
    await flush();

    // Comma-separated selector is wrapped in `:is(...)` so `.msg-a` is not permanently hidden after check.
    expect(document.querySelector('#shadow_chat_prehide')?.textContent).toContain(
      ':is(.msg-a, .msg-b):not([data-shadow-checked])',
    );
    expect(row.hasAttribute('data-shadow-checked')).toBe(true);
    expect(row.getAttribute(HIDDEN_ATTR)).toBeNull();

    // Late hydration inside the open ShadowRoot re-evaluates and hides the emoji-only row!
    body.append(document.createTextNode('🔥🔥🔥'));
    await flush();
    expect(row.getAttribute(HIDDEN_ATTR)).toBe('none');
  });

  it('mounts the floating dock once <body> parses at document_start and resets tallies & pause state on SPA navigation', async () => {
    const startPath = `${location.pathname}${location.search}${location.hash}`;
    // Create an HTML document without a `<body>` yet to mirror `runAt: 'document_start'`.
    const earlyDoc = document.implementation.createHTMLDocument('Kick Stream');
    earlyDoc.body.remove();
    const earlyEnv = createDomEnvironment({ doc: earlyDoc });
    const earlyScope = new Scope();
    const earlyKeys = contentShieldKeys('kick_early', 'kick_early_keywords');
    const earlyStore = inMemoryStore();
    const earlyOptions = new Options(earlyStore, 'v2/kick/early/options');
    const earlyData = new SavedData(earlyStore, 'v2/kick/early');

    const earlyFeature = createLiveChatFiltersFeature({
      id: 'kick_early_chat',
      logName: 'kick-early',
      shieldKeys: earlyKeys,
      showDockKey: 'kick_early_show_dock',
      messageSelector: '.chat-entry',
      resolveMessageContainer: (row) => row.querySelector('.chat-body'),
      tagPrefix: 'kick-early',
    });
    earlyOptions.register(earlyFeature.options ?? {});
    await earlyOptions.load();
    cleanups.push(() => {
      earlyScope.dispose();
      earlyOptions.dispose();
      earlyData.dispose();
      earlyEnv.dispose();
    });

    earlyFeature.setup({
      page: { env: earlyEnv },
      options: earlyOptions,
      data: earlyData,
      log: createLogger('kick-early'),
      scope: earlyScope,
      badge: () => undefined,
      child: () => {
        throw new Error('unused');
      },
    });
    expect(earlyDoc.body).toBeNull();

    // Appending `<body>` mounts the floating dock even when all message shields are inactive.
    const lateBody = earlyDoc.createElement('body');
    earlyDoc.documentElement.append(lateBody);
    await vi.waitFor(() => {
      expect(earlyDoc.querySelector(`[${OWN_ATTR}="kick-early-dock"]`)).not.toBeNull();
    });

    // Now test SPA navigation resetting persisted hidden tallies AND pause state on main `document`.
    const spaEnv = createDomEnvironment();
    const spaScope = new Scope();
    const spaKeys = contentShieldKeys('spa_chat', 'spa_chat_keywords');
    const spaStore = inMemoryStore({
      'v2/spa/test/options': {
        [spaKeys.emojiMode]: 'emoji-only',
      },
    });
    const spaOptions = new Options(spaStore, 'v2/spa/test/options');
    const spaData = new SavedData(spaStore, 'v2/spa/test');
    const spaFeature = createLiveChatFiltersFeature({
      id: 'spa_live_chat',
      logName: 'spa-chat',
      shieldKeys: spaKeys,
      showDockKey: 'spa_chat_show_dock',
      messageSelector: '.chat-entry',
      resolveMessageContainer: (row) => row.querySelector('.chat-body'),
      tagPrefix: 'spa-chat',
    });
    spaOptions.register(spaFeature.options ?? {});
    await spaOptions.load();
    cleanups.push(() => {
      spaScope.dispose();
      spaOptions.dispose();
      spaData.dispose();
      spaEnv.dispose();
      history.pushState({}, '', startPath);
    });

    const list = document.createElement('div');
    const streamARow = makeChatRow('alice', (body) => body.append('🔥🔥🔥'), 'stream-a-1');
    list.append(streamARow);
    document.body.append(list);

    spaFeature.setup({
      page: { env: spaEnv },
      options: spaOptions,
      data: spaData,
      log: createLogger('spa-chat'),
      scope: spaScope,
      badge: () => undefined,
      child: () => {
        throw new Error('unused');
      },
    });
    await flush();

    const tracker = getContentShieldTracker(spaData);
    expect(streamARow.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(tracker.countFor('live-chat')).toBe(1);

    // Pause filtering ("Show all") on Stream A, then navigate to Stream B and unmount Stream A's rows.
    const trigger = document.querySelector<HTMLButtonElement>(
      `[${OWN_ATTR}="spa-chat-dock-trigger"]`,
    )!;
    trigger.click();
    const revealBtn = document.querySelector<HTMLButtonElement>(
      `[${OWN_ATTR}="spa-chat-pop-reveal"]`,
    )!;
    revealBtn.click();
    await flush();
    expect(streamARow.getAttribute(HIDDEN_ATTR)).toBeNull();

    streamARow.remove();
    history.pushState({}, '', '/stream-b');
    globalThis.dispatchEvent(new PopStateEvent('popstate'));
    await flush();

    // Persisted Stream A count cleared AND pause state automatically resumed for Stream B.
    expect(tracker.countFor('live-chat')).toBe(0);
    const streamBRow = makeChatRow('bob', (body) => body.append('😂😂'), 'stream-b-1');
    list.append(streamBRow);
    await flush();
    expect(streamBRow.getAttribute(HIDDEN_ATTR)).toBe('none');
    expect(tracker.countFor('live-chat')).toBe(1);
  });
});
