// Runs in the MAIN world. This is the only place YouTube's page-JS surface is
// reachable: `#movie_player`'s playback API and the `ytd-*` custom-element
// prototypes are expandos on page objects and do NOT exist in the isolated world
// where content scripts run. Anything needing them is done here and published to
// the DOM, which both worlds share.
(() => {
  const BLOCK_KEY = 'ytlite-block-video';
  const PREV_KEY = 'ytlite-prev-quality';

  const read = (key) => {
    try {
      return localStorage.getItem(key);
    } catch (_) {
      return null;
    }
  };
  const write = (key, value) => {
    try {
      localStorage.setItem(key, value);
    } catch (_) {}
  };
  const clear = (key) => {
    try {
      localStorage.removeItem(key);
    } catch (_) {}
  };

  const isBlocked = () => read(BLOCK_KEY) === 'true';

  const player = () => document.getElementById('movie_player');
  const isWatchPage = () =>
    location.pathname.startsWith('/watch') ||
    location.pathname.startsWith('/live');

  function videoIdFromUrl() {
    const match = location.search && location.search.match(/[?&]v=([^&#]+)/);
    if (match) return match[1];
    const liveMatch =
      location.pathname && location.pathname.match(/^\/live\/([^/?#]+)/);
    return liveMatch ? liveMatch[1] : null;
  }

  let navTimers = [];
  let hasSpaNavigated = false;
  let watchSyncStarted = false;
  let eventReplay = null;

  const isStreamReplayData = (vd) =>
    Boolean(vd && vd.isLiveContent === true && vd.isLive !== true);

  function clearNavTimers() {
    navTimers.forEach(clearTimeout);
    navTimers = [];
  }

  function clearPublishedLiveState() {
    const root = document.documentElement;
    root.removeAttribute('data-ytlite-live');
    root.removeAttribute('data-ytlite-video');
    root.removeAttribute('data-ytlite-replay');
  }

  function notifyLiveState() {
    try {
      window.dispatchEvent(new CustomEvent('ytlite-live-state'));
    } catch (_) {}
  }

  function currentQuality() {
    const p = player();
    if (!p) return null;
    // Prefer YouTube's user/preferred setting ('auto', 'hd1080', etc.) before
    // active stream resolution, which reports e.g. 'large' even while on Auto.
    for (const method of [
      'getUserPlaybackQualityPreference',
      'getPreferredQuality',
      'getPlaybackQuality',
    ]) {
      if (typeof p[method] !== 'function') continue;
      try {
        const q = p[method]();
        if (q && q !== 'unknown') return q;
      } catch (_) {}
    }
    return null;
  }

  function applyQuality(target) {
    const p = player();
    if (!p) return false;
    const q = target === '144' ? 'tiny' : target;
    // setPlaybackQuality delegates to the range call in current builds — call one, not both.
    if (typeof p.setPlaybackQualityRange === 'function') {
      p.setPlaybackQualityRange(q, q);
      return true;
    }
    if (typeof p.setPlaybackQuality === 'function') {
      p.setPlaybackQuality(q);
      return true;
    }
    return false;
  }

  // Audio-only is the only state that lets this script touch playback quality.
  // While it is off the extension must be a complete no-op, otherwise it silently
  // overrides the level the user picked in YouTube's own quality menu.
  function syncQuality() {
    if (isBlocked()) {
      const before = currentQuality();
      if (applyQuality('144')) {
        if (before && before !== 'tiny') {
          write(PREV_KEY, before);
        } else if (!before && !read(PREV_KEY)) {
          // Player was unready when Audio-only pinned 144p; fall back to 'auto'
          // so turning Audio-only off never strands the player at 'tiny'.
          write(PREV_KEY, 'auto');
        }
      }
      return;
    }
    // Restore the level the user had before Audio-only pinned it, exactly once.
    const previous = read(PREV_KEY);
    if (previous && applyQuality(previous)) clear(PREV_KEY);
  }

  function detectReplay(videoId) {
    if (
      eventReplay &&
      (eventReplay.videoId
        ? !videoId || eventReplay.videoId === videoId
        : !videoId || eventReplay.path === location.pathname)
    ) {
      return true;
    }

    const watchEl = document.querySelector('ytd-watch-flexy, ytd-watch-grid');
    const domVideoId =
      watchEl && typeof watchEl.getAttribute === 'function'
        ? watchEl.getAttribute('video-id')
        : null;
    const domMatches = Boolean(watchEl) && (!videoId || domVideoId === videoId);

    if (domMatches) {
      const chat = document.querySelector('ytd-live-chat-frame, #chat');
      const chatData = chat && chat.data;
      if (
        chatData &&
        (chatData.isReplay === true ||
          chatData.liveChatRenderer?.isReplay === true)
      ) {
        return true;
      }
    }

    const flexyVd = watchEl && watchEl.data?.playerResponse?.videoDetails;
    if (
      isStreamReplayData(flexyVd) &&
      (!videoId || (flexyVd.videoId ? flexyVd.videoId === videoId : domMatches))
    ) {
      return true;
    }

    if (!hasSpaNavigated) {
      const initVd = window.ytInitialPlayerResponse?.videoDetails;
      if (
        isStreamReplayData(initVd) &&
        (!videoId || !initVd.videoId || initVd.videoId === videoId)
      ) {
        return true;
      }
      const initChat =
        window.ytInitialData?.contents?.twoColumnWatchNextResults
          ?.conversationBar?.liveChatRenderer;
      if (
        initChat?.isReplay === true &&
        (!videoId || !initVd?.videoId || initVd.videoId === videoId)
      ) {
        return true;
      }
    }
    return false;
  }

  // Publish the authoritative live flag so the isolated-world script can read it
  // without a cross-world call or an inline-bootstrap-JSON scan.
  //
  // Only a *positive* live answer (or an explicit Stream Replay marker) is published.
  // A negative from getVideoData() is not reliable enough to publish as not-live: on
  // a cold load where the player has not started (for example autoplay blocked) it
  // reports isLive:false for a real live stream. Absence of the flag means "ask something else".
  function publishLiveState() {
    if (!isWatchPage()) {
      clearPublishedLiveState();
      return false;
    }

    const root = document.documentElement;
    const urlVideoId = videoIdFromUrl();
    const p = player();
    let data = null;
    if (p && typeof p.getVideoData === 'function') {
      try {
        data = p.getVideoData();
      } catch (_) {
        data = null;
      }
    }
    const dataVideoId = data && (data.video_id || data.videoId);

    // During a fast transition, #movie_player can briefly report the previous video.
    if (data && dataVideoId && urlVideoId && dataVideoId !== urlVideoId) {
      return false;
    }

    const prevLive = root.getAttribute('data-ytlite-live');
    const prevVideo = root.getAttribute('data-ytlite-video');
    const prevReplay = root.getAttribute('data-ytlite-replay');

    if (data && typeof data.isLive === 'boolean' && data.isLive) {
      const videoId = dataVideoId || urlVideoId;
      root.removeAttribute('data-ytlite-replay');
      root.setAttribute('data-ytlite-live', 'true');
      if (videoId) root.setAttribute('data-ytlite-video', videoId);
      if (
        prevLive !== 'true' ||
        prevVideo !== (videoId || null) ||
        prevReplay !== null
      ) {
        notifyLiveState();
      }
      return true;
    }

    root.removeAttribute('data-ytlite-live');
    root.removeAttribute('data-ytlite-video');

    const replayId = urlVideoId || dataVideoId;
    if (detectReplay(replayId)) {
      const nextReplay = replayId || 'true';
      root.setAttribute('data-ytlite-replay', nextReplay);
      if (prevLive !== null || prevReplay !== nextReplay) notifyLiveState();
      return true;
    }

    root.removeAttribute('data-ytlite-replay');
    if (prevLive !== null || prevReplay !== null) notifyLiveState();
    return false;
  }

  function scheduleWatchSync({ liveSettled = false } = {}) {
    clearNavTimers();
    if (!isWatchPage()) return;
    // The player may not be ready at either tick; timers are one-shot and skipped when settled.
    if (isBlocked() || Boolean(read(PREV_KEY))) {
      navTimers.push(setTimeout(syncQuality, 600));
    }
    if (!liveSettled) {
      navTimers.push(setTimeout(publishLiveState, 600));
      navTimers.push(setTimeout(publishLiveState, 2000));
    }
  }

  // Single click-time synchronization path: comments.js writes localStorage and
  // dispatches ytlite-set-quality across worlds (CustomEvent.detail does not cross).
  window.addEventListener('ytlite-set-quality', syncQuality);

  // Live-chat control needs the custom element's prototype methods, which are only
  // present in this world. The isolated-world button asks for it through an event.
  window.addEventListener('ytlite-open-chat', () => {
    const chat = document.querySelector('ytd-live-chat-frame, #chat');
    if (!chat) return;
    try {
      let opened = false;
      if (typeof chat.setCollapsedState === 'function') {
        chat.setCollapsedState(false);
        opened = true;
      } else if (typeof chat.onShowHideChat === 'function') {
        const isClosed =
          chat.collapsed === true ||
          chat.hasAttribute('collapsed') ||
          chat.hasAttribute('hidden') ||
          chat.hasAttribute('hide-chat-frame');
        if (isClosed) {
          chat.onShowHideChat();
          opened = true;
        }
      }
      if (opened) {
        window.dispatchEvent(new CustomEvent('ytlite-chat-opened'));
      }
    } catch (_) {}
  });

  // A stale published flag or pending timer must never outlive the video it describes.
  window.addEventListener('yt-navigate-start', () => {
    hasSpaNavigated = true;
    watchSyncStarted = true;
    eventReplay = null;
    clearNavTimers();
    clearPublishedLiveState();
  });

  function updateEventReplayFromEvent(e) {
    const resp = e?.detail?.response;
    const pr =
      e?.detail?.playerResponse ||
      resp?.playerResponse ||
      resp?.response?.playerResponse;
    const contents = resp?.response?.contents || resp?.contents;
    const convBar = contents?.twoColumnWatchNextResults?.conversationBar;
    const chatRenderer =
      convBar?.liveChatRenderer ||
      convBar?.liveChatRendererModel ||
      pr?.liveChatRenderer;
    const vd = pr?.videoDetails;
    const payloadVideoId =
      vd?.videoId ||
      resp?.currentVideoEndpoint?.watchEndpoint?.videoId ||
      resp?.response?.currentVideoEndpoint?.watchEndpoint?.videoId ||
      e?.detail?.endpoint?.watchEndpoint?.videoId ||
      null;
    const urlVideoId = videoIdFromUrl();
    if (payloadVideoId && urlVideoId && payloadVideoId !== urlVideoId) {
      return false;
    }

    if (
      isStreamReplayData(vd) ||
      chatRenderer?.isReplay === true ||
      chatRenderer?.liveChatRenderer?.isReplay === true
    ) {
      eventReplay = {
        videoId: payloadVideoId || urlVideoId || null,
        path: location.pathname,
      };
      return true;
    }
    if (vd) {
      eventReplay = null;
      return true;
    }
    return false;
  }

  window.addEventListener('yt-navigate-finish', (e) => {
    watchSyncStarted = true;
    updateEventReplayFromEvent(e);

    if (!isWatchPage()) {
      clearNavTimers();
      clearPublishedLiveState();
      return;
    }
    const liveSettled = publishLiveState();
    scheduleWatchSync({ liveSettled });
  });

  document.addEventListener('yt-page-data-updated', (e) => {
    if (!isWatchPage()) return;
    updateEventReplayFromEvent(e);
    publishLiveState();
  });

  function initWatchSync() {
    if (!isWatchPage()) return;
    const liveSettled = publishLiveState();
    if (!watchSyncStarted) {
      watchSyncStarted = true;
      scheduleWatchSync({ liveSettled });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initWatchSync, {
      once: true,
    });
  } else {
    initWatchSync();
  }
})();
