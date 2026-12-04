import { test, expect, describe } from 'bun:test';
import {
  boot,
  dispatch,
  populateComments,
  expandPanel,
  spaNavigateStart,
} from './helpers.js';

const $$ = (env, sel) => env.document.querySelector(sel);
const cls = (env) => env.document.documentElement.classList;

describe('comments: hidden-by-default invariant', () => {
  test('start.js sets ytlite-comments-hide before comments.js runs', () => {
    const { env } = boot();
    expect(cls(env).contains('ytlite-comments-hide')).toBe(true);
  });

  test('reveal button is mounted without any continuation fetch', () => {
    const { env, parts } = boot();
    const btn = $$(env, '.ytlite-comments-btn');
    expect(btn).not.toBeNull();
    expect(btn.textContent).toBe('Show comments');

    expect(
      parts.commentsHost.children.filter(
        (c) => c.tagName === 'YTD-COMMENT-THREAD-RENDERER'
      ).length
    ).toBe(0);
  });
});

describe('comments: on-demand reveal', () => {
  test('clicking the button un-hides comments and kicks continuation', () => {
    const { env, parts } = boot();
    let kicked = false;
    parts.commentsHost.addEventListener('yt-load-next-continuation', () => {
      kicked = true;
    });

    $$(env, '.ytlite-comments-btn').click();

    expect(cls(env).contains('ytlite-comments-hide')).toBe(false);
    expect(kicked).toBe(true);
    expect($$(env, '.ytlite-button-container')).toBeNull();
  });

  test('revealed comments render only after the click', () => {
    const { env, parts } = boot();
    expect(
      parts.commentsHost.children.some(
        (c) => c.tagName === 'YTD-COMMENT-THREAD-RENDERER'
      )
    ).toBe(false);
    $$(env, '.ytlite-comments-btn').click();
    populateComments(env.document, parts, 5);
    expect(
      parts.commentsHost.children.filter(
        (c) => c.tagName === 'YTD-COMMENT-THREAD-RENDERER'
      ).length
    ).toBe(5);
  });

  test('clicking Show comments clicks only a button inside ytd-continuation-item-renderer, never an outside [role="button"] such as the sort menu', () => {
    const { env, parts } = boot();
    let sortClicks = 0;
    let contClicks = 0;

    parts.contBtn.parentElement.remove();

    const sortMenuBtn = env.document.createElement('div');
    sortMenuBtn.id = 'sort-menu';
    sortMenuBtn.setAttribute('role', 'button');
    sortMenuBtn.addEventListener('click', () => {
      sortClicks++;
    });

    const continuation = env.document.createElement(
      'ytd-continuation-item-renderer'
    );
    const contBtn = env.document.createElement('div');
    contBtn.id = 'cont-btn';
    contBtn.setAttribute('role', 'button');
    contBtn.addEventListener('click', () => {
      contClicks++;
    });
    continuation.appendChild(contBtn);

    parts.commentsHost.appendChild(sortMenuBtn);
    parts.commentsHost.appendChild(continuation);

    $$(env, '.ytlite-comments-btn').click();
    expect(sortClicks).toBe(0);
    expect(contClicks).toBe(1);

    const { env: env2, parts: parts2 } = boot();
    parts2.contBtn.parentElement.remove();
    let orphanSortClicks = 0;
    const orphanSort = env2.document.createElement('div');
    orphanSort.id = 'sort-menu';
    orphanSort.setAttribute('role', 'button');
    orphanSort.addEventListener('click', () => {
      orphanSortClicks++;
    });
    parts2.commentsHost.appendChild(orphanSort);

    $$(env2, '.ytlite-comments-btn').click();
    expect(orphanSortClicks).toBe(0);
  });
});

describe('comments: observer discipline', () => {
  test('no observers remain active after the button mounts', () => {
    const { env } = boot();
    expect(env.observers().filter((o) => o.active).length).toBe(0);
  });

  test('when the target is missing an observer watches, then disconnects once placed', () => {
    const { env } = boot({
      mutate: ({ doc }) => {
        doc.getElementById('below')?.remove();
      },
    });

    const container = $$(env, '.ytlite-button-container');
    expect(container).not.toBeNull();
    expect(container.closest('#primary-inner')).not.toBeNull();
    expect(container.closest('#secondary')).toBeNull();
    expect(container.closest('#panels')).toBeNull();
    expect(env.observers().filter((o) => o.active).length).toBe(0);
  });

  test('place excludes hidden #secondary #panels when #below and #primary are absent, then mounts on #below arrival', () => {
    const { env, parts } = boot({
      mutate: ({ doc }) => {
        doc.getElementById('below')?.remove();
        doc.getElementById('primary-inner')?.remove();
        doc.getElementById('primary')?.remove();
      },
    });
    expect($$(env, '.ytlite-button-container')).toBeNull();
    expect(parts.commentsPanel.closest('#panels')).not.toBeNull();

    const active = env.observers().filter((o) => o.active);
    expect(active.length).toBe(1);
    expect(active[0].observations[0].target).toBe(parts.root);
    expect(active[0].observations[0].options.subtree).toBe(false);

    const below = env.document.createElement('div');
    below.id = 'below';
    below.appendChild(env.document.createElement('ytd-watch-metadata'));
    const primary = env.document.createElement('div');
    primary.id = 'primary';
    primary.appendChild(below);
    parts.root.appendChild(primary);
    active[0].trigger();

    const container = $$(env, '.ytlite-button-container');
    expect(container).not.toBeNull();
    expect(container.closest('#below')).toBe(below);
    expect(container.closest('#secondary')).toBeNull();
    expect(container.closest('#panels')).toBeNull();
    expect(env.observers().filter((o) => o.active).length).toBe(0);
  });

  test('fallback button in #primary-inner relocates below metadata once #below mounts', () => {
    const { env, parts } = boot({
      mutate: ({ doc }) => {
        doc.getElementById('below')?.remove();
      },
    });
    const initial = $$(env, '.ytlite-button-container');
    expect(initial?.closest('#primary-inner')).not.toBeNull();

    const below = env.document.createElement('div');
    below.id = 'below';
    const meta = env.document.createElement('ytd-watch-metadata');
    below.appendChild(meta);
    parts.primaryInner.appendChild(below);
    env.advance(350);

    const relocated = $$(env, '.ytlite-button-container');
    expect(relocated).not.toBeNull();
    expect(relocated.closest('#below')).toBe(below);
  });

  test('live stream with collapsed chat starts scoped observer without ytlite-comments-hide', () => {
    const { env, parts } = boot({
      href: 'https://www.youtube.com/live/closedDelayed',
      fixture: { isLive: true, liveChatClosed: true },
      mutate: ({ doc }) => {
        doc.getElementById('below')?.remove();
        doc.getElementById('primary-inner')?.remove();
        doc.getElementById('primary')?.remove();
      },
    });
    expect(cls(env).contains('ytlite-comments-hide')).toBe(false);
    expect($$(env, '.ytlite-button-container')).toBeNull();

    const active = env.observers().filter((o) => o.active);
    expect(active.length).toBe(1);
    expect(active[0].observations[0].target).toBe(parts.root);
    expect(active[0].observations[0].options.subtree).toBe(false);

    const below = env.document.createElement('div');
    below.id = 'below';
    below.appendChild(env.document.createElement('ytd-watch-metadata'));
    const primary = env.document.createElement('div');
    primary.id = 'primary';
    primary.appendChild(below);
    parts.root.appendChild(primary);
    active[0].trigger();

    const btn = $$(env, '.ytlite-comments-btn');
    expect(btn).not.toBeNull();
    expect(btn.textContent).toBe('Show chat');
    expect(btn.closest('#below')).toBe(below);
    expect(btn.closest('#secondary')).toBeNull();
    expect(env.observers().filter((o) => o.active).length).toBe(0);
  });

  test('comment observer starts on app shell when watch containers are missing, then disconnects on success', () => {
    const { env, parts } = boot({
      fixture: { appShell: true },
      mutate: ({ doc }) => {
        for (const sel of [
          '#below',
          '#primary-inner',
          '#primary',
          'ytd-watch-flexy',
          'ytd-watch-grid',
        ]) {
          doc.querySelector(sel)?.remove();
        }
      },
    });
    const active = env.observers().filter((o) => o.active);
    expect(active.length).toBe(1);

    expect(active[0].observations.length).toBe(1);
    expect(active[0].observations[0].target).toBe(parts.pageManager);
    expect(active[0].observations[0].options.subtree).toBe(false);

    const below = env.document.createElement('div');
    below.id = 'below';
    below.appendChild(env.document.createElement('ytd-watch-metadata'));
    parts.pageManager.appendChild(below);
    active[0].trigger();

    expect($$(env, '.ytlite-button-container')).not.toBeNull();
    expect(env.observers().filter((o) => o.active).length).toBe(0);
  });

  test('comment observer falls back to ytd-app when ytd-page-manager is absent and never to document.body', () => {
    const { env, parts } = boot({
      fixture: { appShell: true },
      mutate: ({ doc }) => {
        for (const sel of [
          '#below',
          '#primary-inner',
          '#primary',
          'ytd-watch-flexy',
          'ytd-watch-grid',
          'ytd-page-manager',
          '#page-manager',
        ]) {
          doc.querySelector(sel)?.remove();
        }
      },
    });
    const active = env.observers().filter((o) => o.active);
    expect(active.length).toBe(1);
    expect(active[0].observations[0].target).toBe(parts.app);
    expect(active[0].observations[0].options.subtree).toBe(false);

    env.advance(4500);
    expect(env.observers().filter((o) => o.active).length).toBe(0);
  });

  test('comment observer never falls back to document.body when no app shell exists', () => {
    const { env } = boot({
      mutate: ({ doc }) => {
        for (const sel of [
          '#below',
          '#primary-inner',
          '#primary',
          'ytd-watch-flexy',
          'ytd-watch-grid',
        ]) {
          doc.querySelector(sel)?.remove();
        }
      },
    });
    expect(env.observers().filter((o) => o.active).length).toBe(0);
    for (const o of env.observers()) {
      for (const obs of o.observations) {
        expect(obs.target).not.toBe(env.document.body);
      }
    }
  });

  test('video-toggle observer never dangles or falls back to #primary-inner when no player target exists', () => {
    const { env, parts } = boot({
      mutate: ({ doc }) => {
        for (const sel of [
          '.html5-video-player',
          '#movie_player',
          '#ytd-player',
          '#player',
          '#player-container-outer',
        ]) {
          doc.querySelector(sel)?.remove();
        }
      },
    });
    expect(parts.primaryInner.isConnected).toBe(true);
    expect(env.observers().filter((o) => o.active).length).toBe(0);
    env.advance(4500);
    expect(env.observers().filter((o) => o.active).length).toBe(0);
    expect($$(env, '.ytlite-video-toggle-btn')).toBeNull();
  });

  test('video-toggle observer targets the player, not the whole primary column', () => {
    const { env, parts } = boot({
      mutate: ({ doc }) => {
        doc.querySelector('.ytp-right-controls')?.remove();
      },
    });
    const active = env.observers().filter((o) => o.active);
    expect(active.length).toBe(1);
    expect(active[0].observations[0].target).toBe(parts.moviePlayer);
  });

  test('comment observer safety timeout force-disconnects a never-satisfied observer', () => {
    const { env } = boot({
      fixture: { appShell: true },
      mutate: ({ doc }) => {
        for (const sel of [
          '#below',
          '#primary-inner',
          '#primary',
          'ytd-watch-flexy',
          'ytd-watch-grid',
        ]) {
          doc.querySelector(sel)?.remove();
        }
      },
    });
    expect(env.observers().filter((o) => o.active).length).toBe(1);
    env.advance(4500);
    expect(env.observers().filter((o) => o.active).length).toBe(0);
  });
});

describe('comments: SPA navigation lifecycle', () => {
  test('yt-navigate-start re-arms the hidden class for watch targets', () => {
    const { env } = boot();
    cls(env).remove('ytlite-comments-hide');
    dispatch(env, env.document, 'yt-navigate-start', {
      endpoint: {
        commandMetadata: { webCommandMetadata: { url: '/watch?v=xyz789' } },
      },
    });
    expect(cls(env).contains('ytlite-comments-hide')).toBe(true);
  });

  test('yt-navigate-start to /live removes comments hiding instead of enabling it', () => {
    const { env } = boot();
    expect(cls(env).contains('ytlite-comments-hide')).toBe(true);
    dispatch(env, env.document, 'yt-navigate-start', {
      endpoint: {
        commandMetadata: { webCommandMetadata: { url: '/live/stream99' } },
      },
    });
    expect(cls(env).contains('ytlite-comments-hide')).toBe(false);
    expect(cls(env).contains('ytlite-live')).toBe(true);
    expect(cls(env).contains('ytlite-sidebar-active')).toBe(true);
  });

  test('navigation away from watch removes all ytlite classes', () => {
    const { env } = boot();
    dispatch(env, env.document, 'yt-navigate-start', {
      endpoint: {
        commandMetadata: { webCommandMetadata: { url: '/feed/subscriptions' } },
      },
    });
    expect(cls(env).contains('ytlite-comments-hide')).toBe(false);
    expect(cls(env).contains('ytlite-sidebar-active')).toBe(false);
    expect($$(env, '.ytlite-button-container')).toBeNull();
  });

  test('yt-navigate-finish on a non-watch page cleans up', () => {
    const { env } = boot();
    env.navigate('https://www.youtube.com/feed/subscriptions');
    dispatch(env, env.document, 'yt-navigate-finish', {});
    expect(cls(env).contains('ytlite-comments-hide')).toBe(false);
  });

  test('yt-navigate-finish keeps an already-valid reveal button intact instead of rebuilding it', () => {
    const { env } = boot();
    const containerBefore = $$(env, '.ytlite-button-container');
    const btnBefore = $$(env, '.ytlite-comments-btn');
    expect(containerBefore).not.toBeNull();

    dispatch(env, env.document, 'yt-navigate-finish', {
      playerResponse: { videoDetails: { isLive: false, isLiveContent: false } },
    });

    expect($$(env, '.ytlite-button-container')).toBe(containerBefore);
    expect($$(env, '.ytlite-comments-btn')).toBe(btnBefore);
  });

  test('yt-navigate-finish runs only a single sidebar pass synchronously', () => {
    const { env } = boot();
    env.advance(3500);

    let panelScans = 0;
    const origDoc = env.document.querySelectorAll.bind(env.document);
    env.document.querySelectorAll = (sel) => {
      if (sel === 'ytd-engagement-panel-section-list-renderer') panelScans++;
      return origDoc(sel);
    };
    const panelsEl = env.document.getElementById('panels');
    const origPanels = panelsEl.querySelectorAll.bind(panelsEl);
    panelsEl.querySelectorAll = (sel) => {
      if (sel === 'ytd-engagement-panel-section-list-renderer') panelScans++;
      return origPanels(sel);
    };

    dispatch(env, env.document, 'yt-navigate-finish', {
      playerResponse: { videoDetails: { isLive: false, isLiveContent: false } },
    });
    expect(panelScans).toBe(1);
  });
});

describe('comments: live stream handling', () => {
  test('/live route marks the page live and drops comments hiding', () => {
    const { env, parts } = boot({
      href: 'https://www.youtube.com/live/abc123',
      fixture: { isLive: true },
    });
    env.advance(4000);
    expect(cls(env).contains('ytlite-live')).toBe(true);
    expect(cls(env).contains('ytlite-comments-hide')).toBe(false);
    expect(parts.secondary !== undefined).toBe(true);
  });

  test('live chat closed => Show chat button instead of Show comments', () => {
    const { env } = boot({
      href: 'https://www.youtube.com/watch?v=abc123',
      fixture: { isLive: true, liveChatClosed: true },
    });
    env.advance(4000);
    const btn = $$(env, '.ytlite-comments-btn');

    expect(btn).not.toBeNull();
    expect(btn.textContent).toBe('Show chat');
  });

  test('collapsed live chat does not keep the sidebar active', () => {
    const { env } = boot({
      href: 'https://www.youtube.com/watch?v=abc123',
      fixture: { isLive: true, liveChatClosed: true },
    });
    env.advance(4000);
    expect(cls(env).contains('ytlite-sidebar-active')).toBe(false);
  });

  test('hiding chat (collapsed frame, iframe left unhidden) closes the sidebar and offers Show chat', () => {
    const { env, parts } = boot({
      href: 'https://www.youtube.com/watch?v=live1',
      fixture: { isLive: true },
    });
    env.advance(4000);
    expect(cls(env).contains('ytlite-sidebar-active')).toBe(true);

    parts.chatFrame.setAttribute('collapsed', '');
    parts.chatFrame.setAttribute('hide-chat-frame', '');
    dispatch(env, env.document, 'yt-chat-collapsed-changed', {});
    env.advance(700);

    expect(cls(env).contains('ytlite-sidebar-active')).toBe(false);
    expect($$(env, '.ytlite-comments-btn')?.textContent).toBe('Show chat');
  });

  test('a chat-disabled live stream gets no Show chat button and no sidebar', () => {
    const { env } = boot({
      href: 'https://www.youtube.com/watch?v=live1',
      fixture: { isLive: true, chatDisabled: true },
    });
    env.advance(4000);
    expect(cls(env).contains('ytlite-live')).toBe(true);
    expect(cls(env).contains('ytlite-sidebar-active')).toBe(false);
    expect($$(env, '.ytlite-comments-btn')).toBeNull();
  });

  test('a stale collapsed chat frame after navigation does not keep the sidebar open', () => {
    const { env, parts } = boot({
      href: 'https://www.youtube.com/watch?v=live1',
      fixture: { isLive: true },
    });
    env.advance(4000);
    expect(cls(env).contains('ytlite-sidebar-active')).toBe(true);

    parts.chatFrame.setAttribute('collapsed', '');
    parts.chatFrame.setAttribute('hide-chat-frame', '');
    env.navigate('https://www.youtube.com/watch?v=normal2');
    dispatch(env, env.document, 'yt-navigate-start', {
      endpoint: {
        commandMetadata: { webCommandMetadata: { url: '/watch?v=normal2' } },
      },
    });
    dispatch(env, env.document, 'yt-navigate-finish', {
      playerResponse: { videoDetails: { isLive: false, isLiveContent: false } },
    });
    env.advance(4000);

    expect(cls(env).contains('ytlite-sidebar-active')).toBe(false);
    expect(cls(env).contains('ytlite-comments-hide')).toBe(true);
    expect($$(env, '.ytlite-comments-btn')?.textContent).toBe('Show comments');
  });

  test('a page that turns live after placement swaps the button to Show chat', () => {
    const { env, parts } = boot({
      href: 'https://www.youtube.com/watch?v=abc123',
    });
    expect($$(env, '.ytlite-comments-btn').textContent).toBe('Show comments');

    const chat = env.document.createElement('ytd-live-chat-frame');
    chat.setAttribute('collapsed', '');
    chat.setAttribute('hide-chat-frame', '');
    parts.secondaryInner.appendChild(chat);

    dispatch(env, env.document, 'yt-page-data-updated', {
      playerResponse: { videoDetails: { isLive: true } },
    });
    env.advance(700);

    expect(cls(env).contains('ytlite-live')).toBe(true);
    expect($$(env, '.ytlite-comments-btn')?.textContent).toBe('Show chat');
  });
});

describe('comments: sidebar reveal for engagement panels', () => {
  test('expanded Ask/engagement panel activates the sidebar', () => {
    const { env, parts } = boot();
    expandPanel(parts, 'ask');
    dispatch(env, env.document, 'yt-page-data-updated', {});
    env.advance(700);
    expect(cls(env).contains('ytlite-sidebar-active')).toBe(true);
  });

  test('ad panels are ignored when deciding sidebar visibility', () => {
    const { env, parts } = boot({ fixture: { adsPanel: true } });
    env.advance(700);
    expect(cls(env).contains('ytlite-sidebar-active')).toBe(false);
  });

  test('panels-expanded attribute on watch flexy activates the sidebar', () => {
    const { env, parts } = boot();
    parts.root.setAttribute('panels-expanded', '');
    dispatch(env, env.document, 'yt-page-data-updated', {});
    env.advance(700);
    expect(cls(env).contains('ytlite-sidebar-active')).toBe(true);
  });

  test('hidden comment panel does not activate the sidebar', () => {
    const { env, parts } = boot();
    parts.commentsPanel.setAttribute(
      'visibility',
      'ENGAGEMENT_PANEL_VISIBILITY_HIDDEN'
    );
    dispatch(env, env.document, 'yt-page-data-updated', {});
    env.advance(700);
    expect(cls(env).contains('ytlite-sidebar-active')).toBe(false);
  });
});

describe('comments: event-driven sidebar (zero work on routine clicks/keys)', () => {
  test('routine clicks and keyups trigger zero sidebar DOM-query passes', () => {
    const { env, parts } = boot();
    env.advance(3500);

    let calls = 0;
    const orig = env.document.querySelectorAll.bind(env.document);
    env.document.querySelectorAll = (sel) => {
      calls++;
      return orig(sel);
    };

    for (let i = 0; i < 5; i++) {
      dispatch(env, env.document, 'click', undefined);
      parts.moviePlayer.click();
      parts.video.click();
      parts.metadata.click();
      for (const [target, key] of [
        [env.document, 'Enter'],
        [parts.moviePlayer, ' '],
        [env.document, 'Escape'],
      ]) {
        const keyEv = new env.ctx.Event('keyup', {
          bubbles: true,
          cancelable: true,
        });
        keyEv.key = key;
        target.dispatchEvent(keyEv);
      }
    }
    expect(calls).toBe(0);
    env.advance(4000);
    expect(calls).toBe(0);
  });

  test('burst of targeted panel events schedules coalesced sidebar updates', () => {
    const { env, parts } = boot();
    env.advance(3500);

    let calls = 0;
    const orig = env.document.querySelectorAll.bind(env.document);
    env.document.querySelectorAll = (sel) => {
      calls++;
      return orig(sel);
    };

    expandPanel(parts, 'ask');
    for (let i = 0; i < 5; i++) {
      dispatch(env, env.document, 'yt-engagement-panel-visibility-changed', {});
    }
    expect(calls).toBe(0);
    env.advance(700);
    expect(cls(env).contains('ytlite-sidebar-active')).toBe(true);
    expect(calls).toBeGreaterThan(0);

    parts.askPanel.setAttribute(
      'visibility',
      'ENGAGEMENT_PANEL_VISIBILITY_HIDDEN'
    );
    dispatch(env, env.document, 'yt-visibility-refresh', {});
    env.advance(700);
    expect(cls(env).contains('ytlite-sidebar-active')).toBe(false);
  });

  test('yt-action on an engagement panel toggles sidebar via single-shot bounded observer', () => {
    const { env, parts } = boot();
    env.advance(3500);

    let calls = 0;
    const orig = env.document.querySelectorAll.bind(env.document);
    env.document.querySelectorAll = (sel) => {
      calls++;
      return orig(sel);
    };
    dispatch(env, parts.moviePlayer, 'yt-action', {});
    dispatch(env, env.document.documentElement, 'yt-action', {});
    expect(env.observers().filter((o) => o.active).length).toBe(0);
    env.advance(1000);
    expect(calls).toBe(0);

    dispatch(env, parts.askPanel, 'yt-action', {});
    let active = env.observers().filter((o) => o.active);
    expect(active.length).toBe(1);
    expect(active[0].observations[0].target).toBe(parts.askPanel);
    expect(active[0].observations[0].options.subtree).toBe(false);

    parts.askPanel.setAttribute(
      'visibility',
      'ENGAGEMENT_PANEL_VISIBILITY_EXPANDED'
    );
    active[0].trigger();
    expect(cls(env).contains('ytlite-sidebar-active')).toBe(true);
    expect(env.observers().filter((o) => o.active).length).toBe(0);

    dispatch(env, parts.askPanel, 'yt-action', {});
    active = env.observers().filter((o) => o.active);
    expect(active.length).toBe(1);
    parts.askPanel.setAttribute(
      'visibility',
      'ENGAGEMENT_PANEL_VISIBILITY_HIDDEN'
    );
    active[0].trigger();
    expect(cls(env).contains('ytlite-sidebar-active')).toBe(false);
    expect(env.observers().filter((o) => o.active).length).toBe(0);
  });

  test('yt-action panel observer safety timeout disconnects without leaking', () => {
    const { env, parts } = boot();
    env.advance(3500);

    dispatch(env, parts.askPanel, 'yt-action', {});
    expect(env.observers().filter((o) => o.active).length).toBe(1);
    env.advance(700);
    expect(env.observers().filter((o) => o.active).length).toBe(0);
  });
});

describe('comments: Audio-Only SPA class sync & settled hydration skipping', () => {
  test('SPA navigation Home -> Watch syncs ytlite-video-blocked and Watch -> Shorts/Home removes it', () => {
    const { env } = boot({
      href: 'https://www.youtube.com/',
      storage: { 'ytlite-block-video': 'true' },
    });
    expect(cls(env).contains('ytlite-video-blocked')).toBe(false);

    dispatch(
      env,
      env.document,
      'yt-navigate-start',
      spaNavigateStart('/watch?v=vid1')
    );
    env.navigate('https://www.youtube.com/watch?v=vid1');
    dispatch(env, env.document, 'yt-navigate-finish', {
      playerResponse: {
        videoDetails: { videoId: 'vid1', isLive: false, isLiveContent: false },
      },
    });

    expect(cls(env).contains('ytlite-video-blocked')).toBe(true);
    const btn = $$(env, '.ytlite-video-toggle-btn');
    expect(btn).not.toBeNull();
    expect(btn.classList.contains('ytlite-ao')).toBe(true);
    expect(btn.getAttribute('aria-pressed')).toBe('true');

    dispatch(
      env,
      env.document,
      'yt-navigate-start',
      spaNavigateStart('/shorts/abc')
    );
    env.navigate('https://www.youtube.com/shorts/abc');
    dispatch(env, env.document, 'yt-navigate-finish', {});
    expect(cls(env).contains('ytlite-video-blocked')).toBe(false);
    expect(env.localStorage.getItem('ytlite-block-video')).toBe('true');

    dispatch(env, env.document, 'yt-navigate-start', spaNavigateStart('/'));
    env.navigate('https://www.youtube.com/');
    dispatch(env, env.document, 'yt-navigate-finish', {});
    expect(cls(env).contains('ytlite-video-blocked')).toBe(false);
    expect(env.localStorage.getItem('ytlite-block-video')).toBe('true');
  });

  test('settled Regular Video with definitive playerResponse skips redundant hydration timers', () => {
    const { env } = boot({ href: 'https://www.youtube.com/' });
    dispatch(
      env,
      env.document,
      'yt-navigate-start',
      spaNavigateStart('/watch?v=reg1')
    );
    env.navigate('https://www.youtube.com/watch?v=reg1');
    dispatch(env, env.document, 'yt-navigate-finish', {
      playerResponse: {
        videoDetails: { videoId: 'reg1', isLive: false, isLiveContent: false },
      },
    });

    const panelsEl = env.document.getElementById('panels');
    let panelScans = 0;
    const orig = panelsEl.querySelectorAll.bind(panelsEl);
    panelsEl.querySelectorAll = (sel) => {
      if (sel === 'ytd-engagement-panel-section-list-renderer') panelScans++;
      return orig(sel);
    };

    env.advance(3500);
    expect(panelScans).toBe(0);
  });
});

describe('comments: edge-case hardening & regression coverage', () => {
  test('UNSPECIFIED and COLLAPSED panel visibilities do not activate sidebar', () => {
    const { env, parts } = boot();
    const panelsEl = env.document.getElementById('panels');
    const p1 = env.document.createElement(
      'ytd-engagement-panel-section-list-renderer'
    );
    p1.setAttribute('target-id', 'engagement-panel-transcript');
    p1.setAttribute('visibility', 'ENGAGEMENT_PANEL_VISIBILITY_UNSPECIFIED');
    const p2 = env.document.createElement(
      'ytd-engagement-panel-section-list-renderer'
    );
    p2.setAttribute('target-id', 'engagement-panel-chapters');
    p2.setAttribute('visibility', 'ENGAGEMENT_PANEL_VISIBILITY_COLLAPSED');
    panelsEl.appendChild(p1);
    panelsEl.appendChild(p2);

    dispatch(env, env.document, 'yt-page-data-updated', {});
    expect(cls(env).contains('ytlite-sidebar-active')).toBe(false);
    expect(parts.askPanel !== undefined).toBe(true);
  });

  test('non-ad panels containing "ad" substring activate sidebar while ad/sponsor panels stay ignored', () => {
    const { env } = boot();
    const panelsEl = env.document.getElementById('panels');

    const adSlot = env.document.createElement(
      'ytd-engagement-panel-section-list-renderer'
    );
    adSlot.setAttribute('target-id', 'engagement-panel-ad-slot');
    adSlot.setAttribute('visibility', 'ENGAGEMENT_PANEL_VISIBILITY_EXPANDED');
    panelsEl.appendChild(adSlot);
    dispatch(env, env.document, 'yt-page-data-updated', {});
    expect(cls(env).contains('ytlite-sidebar-active')).toBe(false);

    const sponsor = env.document.createElement(
      'ytd-engagement-panel-section-list-renderer'
    );
    sponsor.setAttribute('target-id', 'engagement-panel-sponsor');
    sponsor.setAttribute('visibility', 'ENGAGEMENT_PANEL_VISIBILITY_EXPANDED');
    panelsEl.appendChild(sponsor);
    dispatch(env, env.document, 'yt-page-data-updated', {});
    expect(cls(env).contains('ytlite-sidebar-active')).toBe(false);

    const dl = env.document.createElement(
      'ytd-engagement-panel-section-list-renderer'
    );
    dl.setAttribute('target-id', 'engagement-panel-download');
    dl.setAttribute('visibility', 'ENGAGEMENT_PANEL_VISIBILITY_EXPANDED');
    panelsEl.appendChild(dl);
    dispatch(env, env.document, 'yt-page-data-updated', {});
    expect(cls(env).contains('ytlite-sidebar-active')).toBe(true);

    dl.remove();
    const lb = env.document.createElement(
      'ytd-engagement-panel-section-list-renderer'
    );
    lb.setAttribute('target-id', 'engagement-panel-leaderboard');
    lb.setAttribute('visibility', 'ENGAGEMENT_PANEL_VISIBILITY_EXPANDED');
    panelsEl.appendChild(lb);
    dispatch(env, env.document, 'yt-page-data-updated', {});
    expect(cls(env).contains('ytlite-sidebar-active')).toBe(true);
  });

  test('same-video popstate after Show comments keeps comments visible', () => {
    const { env } = boot({ href: 'https://www.youtube.com/watch?v=same1' });
    $$(env, '.ytlite-comments-btn').click();
    expect(cls(env).contains('ytlite-comments-hide')).toBe(false);

    env.navigate('https://www.youtube.com/watch?v=same1&t=42');
    dispatch(env, env.window, 'popstate', {});
    expect(cls(env).contains('ytlite-comments-hide')).toBe(false);
    expect($$(env, '.ytlite-comments-btn')).toBeNull();
  });

  test('stale foreign .ytlite-video-toggle-btn is replaced with a live working toggle button', () => {
    const { env } = boot({
      mutate: ({ doc, parts }) => {
        const stale = doc.createElement('button');
        stale.className = 'ytp-button ytlite-video-toggle-btn';
        parts.rightControls.prepend(stale);
      },
    });
    const btns = env.document.querySelectorAll('.ytlite-video-toggle-btn');
    expect(btns.length).toBe(1);
    btns[0].click();
    expect(cls(env).contains('ytlite-video-blocked')).toBe(true);
    expect(btns[0].getAttribute('aria-pressed')).toBe('true');
  });

  test('non-watch /live_chat route does not activate watch-page handling', () => {
    const { env } = boot({
      href: 'https://www.youtube.com/live_chat?v=abc123',
      storage: { 'ytlite-block-video': 'true' },
    });
    expect(cls(env).contains('ytlite-live')).toBe(false);
    expect(cls(env).contains('ytlite-comments-hide')).toBe(false);
    expect(cls(env).contains('ytlite-sidebar-active')).toBe(false);
    expect(cls(env).contains('ytlite-video-blocked')).toBe(false);
    expect($$(env, '.ytlite-comments-btn')).toBeNull();
    expect($$(env, '.ytlite-video-toggle-btn')).toBeNull();
  });
});
