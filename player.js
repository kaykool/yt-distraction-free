(() => {
  const BLOCK_KEY = 'ytlite-block-video';
  const PREV_KEY = 'ytlite-prev-quality';
  const WATCH_RE = /^\/(?:watch|live)(?:\/|$)/;
  const QUALITY_FNS = [
    'getUserPlaybackQualityPreference',
    'getPreferredQuality',
    'getPlaybackQuality',
  ];
  const CLOSED_ATTRS = ['collapsed', 'hidden', 'hide-chat-frame'];

  const byId = (id) => document.getElementById(id);
  const qs = (sel, el = document) => el.querySelector(sel);
  const read = (k) => {
    try {
      return localStorage.getItem(k);
    } catch (_) {
      return null;
    }
  };
  const write = (k, v) => {
    try {
      v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v);
    } catch (_) {}
  };
  const isBlocked = () => read(BLOCK_KEY) === 'true';
  const isWatchPage = () => WATCH_RE.test(location.pathname);
  const player = () => byId('movie_player');
  const isReplayObj = (o) =>
    Boolean(
      o && (o.isReplay === true || o.liveChatRenderer?.isReplay === true)
    );
  const isStreamReplay = (vd) =>
    Boolean(vd && vd.isLiveContent === true && vd.isLive !== true);
  const emit = (ev) => {
    try {
      window.dispatchEvent(ev);
    } catch (_) {}
  };
  const videoIdFromUrl = () =>
    (location.search?.match(/[?&]v=([^&#]+)/) ||
      location.pathname?.match(/^\/live\/([^/?#]+)/))?.[1] || null;
  const getChatEl = (allowDocFallback = false) =>
    byId('chat') ||
    byId('secondary-inner')?.querySelector('ytd-live-chat-frame') ||
    (allowDocFallback ? qs('ytd-live-chat-frame') : null);

  let watchEl = null;
  let navTimers = [];
  let hasSpaNavigated = false;
  let watchSyncStarted = false;
  let prevIsFallback = false;
  let eventReplay = null;

  const getWatchEl = () =>
    watchEl?.isConnected
      ? watchEl
      : (watchEl = qs('ytd-watch-flexy, ytd-watch-grid'));
  const clearNavTimers = () => {
    navTimers.forEach(clearTimeout);
    navTimers = [];
  };

  function clearPublishedLiveState() {
    const r = document.documentElement;
    r.removeAttribute('data-ytlite-live');
    r.removeAttribute('data-ytlite-video');
    r.removeAttribute('data-ytlite-replay');
  }

  function applyQuality(target) {
    const p = player();
    if (!p) return false;
    const q = target === '144' ? 'tiny' : target;
    try {
      if (typeof p.setPlaybackQualityRange === 'function') {
        p.setPlaybackQualityRange(q, q);
        return true;
      }
      if (typeof p.setPlaybackQuality === 'function') {
        p.setPlaybackQuality(q);
        return true;
      }
    } catch (_) {}
    return false;
  }

  function syncQuality() {
    if (isBlocked()) {
      const p = player();
      let before = null;
      for (const fn of QUALITY_FNS) {
        if (typeof p?.[fn] !== 'function') continue;
        try {
          const q = p[fn]();
          if (q && q !== 'unknown') {
            before = q;
            break;
          }
        } catch (_) {}
      }
      if (!applyQuality('144')) return;
      if (before && before !== 'tiny') {
        if (!read(PREV_KEY) || prevIsFallback) {
          write(PREV_KEY, before);
          prevIsFallback = false;
        }
      } else if (!before && !read(PREV_KEY)) {
        write(PREV_KEY, 'auto');
        prevIsFallback = true;
      }
      return;
    }
    const previous = read(PREV_KEY);
    if (previous === 'unknown' || (previous && applyQuality(previous))) {
      write(PREV_KEY, null);
      prevIsFallback = false;
    }
  }

  function detectReplay(videoId) {
    if (
      eventReplay &&
      (eventReplay.videoId
        ? !videoId || eventReplay.videoId === videoId
        : !videoId || eventReplay.path === location.pathname)
    )
      return true;
    const wEl = getWatchEl();
    const domMatches =
      Boolean(wEl) &&
      (!videoId || (wEl.getAttribute?.('video-id') ?? null) === videoId);
    if (domMatches && isReplayObj(getChatEl()?.data)) return true;
    const flexyVd = wEl?.data?.playerResponse?.videoDetails;
    if (
      isStreamReplay(flexyVd) &&
      (!videoId || (flexyVd.videoId ? flexyVd.videoId === videoId : domMatches))
    )
      return true;
    if (!hasSpaNavigated) {
      const initVd = window.ytInitialPlayerResponse?.videoDetails;
      const initChat =
        window.ytInitialData?.contents?.twoColumnWatchNextResults
          ?.conversationBar?.liveChatRenderer;
      if (
        (!videoId || !initVd?.videoId || initVd.videoId === videoId) &&
        (isStreamReplay(initVd) || initChat?.isReplay === true)
      )
        return true;
    }
    return false;
  }

  function publishLiveState() {
    if (!isWatchPage()) {
      clearPublishedLiveState();
      return false;
    }
    const root = document.documentElement;
    const urlVideoId = videoIdFromUrl();
    let data = null;
    try {
      data = player()?.getVideoData?.() || null;
    } catch (_) {}
    const dataVideoId = data && (data.video_id || data.videoId);
    if (data && dataVideoId && urlVideoId && dataVideoId !== urlVideoId)
      data = null;

    const prevLive = root.getAttribute('data-ytlite-live');
    const prevVideo = root.getAttribute('data-ytlite-video');
    const prevReplay = root.getAttribute('data-ytlite-replay');
    if (data?.isLive === true) {
      const videoId = dataVideoId || urlVideoId;
      root.removeAttribute('data-ytlite-replay');
      root.setAttribute('data-ytlite-live', 'true');
      if (videoId) root.setAttribute('data-ytlite-video', videoId);
      if (
        prevLive !== 'true' ||
        prevVideo !== (videoId || null) ||
        prevReplay !== null
      )
        emit(new CustomEvent('ytlite-live-state'));
      return true;
    }

    root.removeAttribute('data-ytlite-live');
    root.removeAttribute('data-ytlite-video');
    const replayId = urlVideoId || (data && dataVideoId);
    if (detectReplay(replayId)) {
      const nextReplay = replayId || 'true';
      root.setAttribute('data-ytlite-replay', nextReplay);
      if (prevLive !== null || prevReplay !== nextReplay)
        emit(new CustomEvent('ytlite-live-state'));
      return true;
    }
    root.removeAttribute('data-ytlite-replay');
    if (prevLive !== null || prevReplay !== null)
      emit(new CustomEvent('ytlite-live-state'));
    return false;
  }

  function scheduleWatchSync({ liveSettled = false } = {}) {
    clearNavTimers();
    if (!isWatchPage()) return;
    if (isBlocked() || Boolean(read(PREV_KEY)))
      navTimers.push(setTimeout(syncQuality, 600));
    if (!liveSettled)
      navTimers.push(
        setTimeout(publishLiveState, 600),
        setTimeout(publishLiveState, 2000)
      );
  }

  function updateEventReplay(e) {
    const resp = e?.detail?.response;
    const pr =
      e?.detail?.playerResponse ||
      resp?.playerResponse ||
      resp?.response?.playerResponse;
    const convBar = (resp?.response?.contents || resp?.contents)
      ?.twoColumnWatchNextResults?.conversationBar;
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
    if (payloadVideoId && urlVideoId && payloadVideoId !== urlVideoId) return;
    if (isStreamReplay(vd) || isReplayObj(chatRenderer))
      eventReplay = {
        videoId: payloadVideoId || urlVideoId || null,
        path: location.pathname,
      };
    else if (vd) eventReplay = null;
  }

  function syncWatchRoute(e) {
    watchSyncStarted = true;
    if (e) updateEventReplay(e);
    if (!isWatchPage()) {
      clearNavTimers();
      clearPublishedLiveState();
      return;
    }
    scheduleWatchSync({ liveSettled: publishLiveState() });
  }

  window.addEventListener('ytlite-set-quality', syncQuality);
  window.addEventListener('ytlite-open-chat', () => {
    const chat = getChatEl(true);
    if (!chat) return;
    try {
      let opened = false;
      if (typeof chat.setCollapsedState === 'function') {
        chat.setCollapsedState(false);
        opened = true;
      } else if (
        typeof chat.onShowHideChat === 'function' &&
        (chat.collapsed === true ||
          CLOSED_ATTRS.some((a) => chat.hasAttribute(a)))
      ) {
        chat.onShowHideChat();
        opened = true;
      }
      if (opened) emit(new CustomEvent('ytlite-chat-opened'));
    } catch (_) {}
  });
  window.addEventListener('yt-navigate-start', () => {
    hasSpaNavigated = watchSyncStarted = true;
    eventReplay = null;
    clearNavTimers();
    clearPublishedLiveState();
  });
  window.addEventListener('yt-navigate-finish', syncWatchRoute);
  window.addEventListener('popstate', () => {
    hasSpaNavigated = true;
    eventReplay = null;
    syncWatchRoute();
  });
  document.addEventListener('yt-page-data-updated', (e) => {
    if (!isWatchPage()) return;
    updateEventReplay(e);
    if (publishLiveState() && !isBlocked() && !read(PREV_KEY)) clearNavTimers();
  });

  function initWatchSync() {
    if (!isWatchPage()) return;
    const liveSettled = publishLiveState();
    if (!watchSyncStarted) {
      watchSyncStarted = true;
      scheduleWatchSync({ liveSettled });
    }
  }
  if (document.readyState === 'loading')
    document.addEventListener('DOMContentLoaded', initWatchSync, {
      once: true,
    });
  else initWatchSync();
})();
