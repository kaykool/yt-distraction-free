(() => {
  const WATCH_RE = /^\/(?:watch|live)(?:\/|$)/;
  const LIVE_RE = /^\/live(?:\/|$)/;
  const PANEL_OR_CHAT_SEL =
    'ytd-engagement-panel-section-list-renderer, #panels, ytd-live-chat-frame, #chat';
  const PANEL_ATTRS = [
    'visibility',
    'hidden',
    'opened',
    'expanded',
    'is-expanded',
    'collapsed',
    'hide-chat-frame',
  ];
  const COMMENTS_SEL =
    'ytd-comments, ytd-item-section-renderer[section-identifier="comment-item-section"]';

  const root = document.documentElement;
  const rootCls = root.classList;
  let buttonContainer = null;
  let videoToggleBtn = null;
  let isPlacing = false;
  let chatHandledByMain = false;

  const nav = {
    videoId: null,
    isLive: false,
    definitive: false,
    signal: null,
    revealedId: null,
  };
  const hydrationTimers = [];
  const sidebarTimers = [];
  const commentObs = { obs: null, target: null, timer: null };
  const panelObs = { obs: null, target: null, timer: null };
  const chatObs = { obs: null, target: null, timer: null };
  const videoObs = { obs: null, target: null, timer: null };

  const byId = (id) => document.getElementById(id);
  const qs = (sel, el = document) => el.querySelector(sel);
  const qsa = (sel, el = document) => el.querySelectorAll(sel);
  const isWatchPage = () => WATCH_RE.test(location.pathname);
  const isLivePath = (path = location.pathname) => LIVE_RE.test(path);
  const hasAttr = (el, a) => Boolean(el?.hasAttribute?.(a));
  const getAttr = (el, a) => el?.getAttribute?.(a) ?? null;
  const hasAnyAttr = (el, attrs) =>
    Boolean(el && attrs.some((a) => hasAttr(el, a)));
  const firstById = (...ids) => {
    for (const id of ids) {
      const el = byId(id);
      if (el) return el;
    }
    return null;
  };
  const getWatchEl = () => qs('ytd-watch-flexy, ytd-watch-grid');
  function getChatFrame() {
    const byIdChat = byId('chat');
    if (byIdChat) return byIdChat;
    const sec = byId('secondary-inner');
    return sec ? qs('ytd-live-chat-frame', sec) : qs('ytd-live-chat-frame');
  }
  const videoIdFromUrl = () =>
    (location.search?.match(/[?&]v=([^&#]+)/) ||
      location.pathname?.match(/^\/live\/([^/?#]+)/))?.[1] || null;
  const clearTimers = (arr) => {
    arr.forEach(clearTimeout);
    arr.length = 0;
  };

  function stopObs(slot) {
    slot.obs?.disconnect();
    slot.obs = slot.target = null;
    if (slot.timer) {
      clearTimeout(slot.timer);
      slot.timer = null;
    }
  }

  function startObs(slot, target, opts, ms, cb) {
    if (!target?.isConnected) return stopObs(slot);
    if (slot.obs && slot.target === target) return;
    stopObs(slot);
    slot.target = target;
    slot.obs = new MutationObserver(cb);
    slot.obs.observe(target, opts);
    slot.timer = setTimeout(() => stopObs(slot), ms);
  }

  function observeChildren(slot, target, ms, cb) {
    if (!target?.isConnected) return stopObs(slot);
    if (slot.obs && slot.target === target) return;
    stopObs(slot);
    slot.target = target;
    slot.obs = new MutationObserver(cb);
    slot.obs.observe(target, { childList: true, subtree: false });
    slot.timer = setTimeout(() => stopObs(slot), ms);
  }

  function syncVideoBlockedClass(watch = isWatchPage()) {
    let blocked = false;
    if (watch) {
      try {
        blocked = localStorage.getItem('ytlite-block-video') === 'true';
      } catch (_) {}
    }
    rootCls.toggle('ytlite-video-blocked', blocked);
  }

  function cacheLive(videoId, isLive, definitive = true) {
    if (videoId) {
      nav.videoId = videoId;
      nav.isLive = isLive;
      nav.definitive = definitive;
    }
    return isLive;
  }

  function isLiveVideo(watchEl) {
    const currentVideoId = videoIdFromUrl();
    const replayFor = getAttr(root, 'data-ytlite-replay');
    const isPublishedReplay = Boolean(
      replayFor &&
      (!currentVideoId || replayFor === 'true' || replayFor === currentVideoId)
    );
    const matchingEvent =
      nav.signal && currentVideoId && nav.signal.videoId === currentVideoId
        ? nav.signal
        : null;

    if (matchingEvent?.definitive)
      return cacheLive(currentVideoId, matchingEvent.isLive);
    if (isPublishedReplay) {
      return cacheLive(currentVideoId, false, false);
    }
    if (hasAttr(root, 'data-ytlite-live')) {
      const publishedFor = getAttr(root, 'data-ytlite-video');
      if (!publishedFor || !currentVideoId || publishedFor === currentVideoId)
        return cacheLive(currentVideoId, true);
    }
    if (matchingEvent)
      return cacheLive(currentVideoId, matchingEvent.isLive, false);
    if (isLivePath()) return true;
    if (currentVideoId && nav.videoId === currentVideoId && nav.definitive)
      return nav.isLive;

    const wEl = watchEl !== undefined ? watchEl : getWatchEl();
    if (!wEl || (currentVideoId && getAttr(wEl, 'video-id') !== currentVideoId))
      return cacheLive(currentVideoId, false, false);
    if (hasAnyAttr(wEl, ['live', 'is-live']))
      return cacheLive(currentVideoId, true);
    if (
      hasAnyAttr(wEl, ['live-chat-present-and-expanded', 'should-stamp-chat'])
    )
      return cacheLive(currentVideoId, true, false);

    const mp = byId('movie_player');
    if (mp?.classList?.contains('ytp-live'))
      return cacheLive(currentVideoId, true);
    for (const el of qsa(
      '.ytp-live-badge, .ytp-time-display.ytp-live, .html5-video-player.ytp-live',
      mp || document
    )) {
      if (el.classList?.contains('ytp-live'))
        return cacheLive(currentVideoId, true);
      if (
        !hasAttr(el, 'hidden') &&
        !el.hidden &&
        (hasAnyAttr(el, ['disabled', 'data-tooltip-title', 'aria-label']) ||
          el.classList?.contains('ytp-live-badge-is-livehead'))
      )
        return cacheLive(currentVideoId, true);
    }
    return cacheLive(currentVideoId, false, false);
  }

  const isLiveChatClosed = (cf) =>
    hasAnyAttr(cf, ['collapsed', 'hidden', 'hide-chat-frame']);
  const isChatUnavailable = (cf) =>
    Boolean(cf && qs('ytd-message-renderer', cf));

  function isSidebarNeeded(watch, isLive, watchEl, chatFrame) {
    if (!watch) return false;
    if (isLive) {
      if (chatFrame) {
        if (!isLiveChatClosed(chatFrame) && !isChatUnavailable(chatFrame))
          return true;
      } else {
        const f = byId('chatframe');
        if (f && !f.hidden) return true;
      }
    }
    if (hasAttr(watchEl, 'panels-expanded')) return true;

    const panels = qsa(
      'ytd-engagement-panel-section-list-renderer',
      byId('panels') || document
    );
    const commentsHidden = rootCls.contains('ytlite-comments-hide');
    for (const p of panels) {
      const targetId = (
        getAttr(p, 'target-id') ||
        getAttr(p, 'data-target-id') ||
        ''
      ).toLowerCase();
      if (
        /(?:^|[-_])ads?(?:$|[-_])|sponsor/.test(targetId) ||
        (commentsHidden && targetId.includes('comment'))
      )
        continue;
      const vis = getAttr(p, 'visibility');
      if (
        hasAttr(p, 'hidden') ||
        (vis &&
          (vis.includes('HIDDEN') ||
            vis.includes('COLLAPSED') ||
            vis.includes('UNSPECIFIED')))
      )
        continue;
      if (
        vis === 'ENGAGEMENT_PANEL_VISIBILITY_EXPANDED' ||
        vis === 'ENGAGEMENT_PANEL_VISIBILITY_VISIBLE' ||
        hasAnyAttr(p, ['opened', 'expanded', 'is-expanded'])
      )
        return true;
    }
    return false;
  }

  function removeExistingButton() {
    buttonContainer?.remove();
    buttonContainer = null;
    qs('.ytlite-button-container')?.remove();
  }

  function teardownNonWatch() {
    syncVideoBlockedClass(false);
    rootCls.remove(
      'ytlite-comments-hide',
      'ytlite-live',
      'ytlite-sidebar-active'
    );
    removeExistingButton();
    stopObs(commentObs);
    stopObs(chatObs);
    stopObs(panelObs);
    stopObs(videoObs);
  }

  function revealComments() {
    nav.revealedId = videoIdFromUrl();
    rootCls.remove('ytlite-comments-hide');
    removeExistingButton();
    stopObs(commentObs);
    const comments =
      byId('comments') ||
      qs(
        `${COMMENTS_SEL}, ytd-engagement-panel-section-list-renderer[target-id="engagement-panel-comments-section"]`
      );
    if (!comments) return;
    comments.scrollIntoView?.({ block: 'start', behavior: 'auto' });
    const continuation = comments.querySelector(
      'ytd-continuation-item-renderer'
    );
    continuation
      ?.querySelector('button, tp-yt-paper-button, [role="button"]')
      ?.click?.();
    try {
      comments.dispatchEvent(
        new CustomEvent('yt-load-next-continuation', { bubbles: true })
      );
      window.dispatchEvent(new Event('scroll'));
    } catch (_) {}
    window.scrollBy({ top: 1, behavior: 'auto' });
    window.scrollBy({ top: -1, behavior: 'auto' });
  }

  function applyChatOpenedState() {
    chatHandledByMain = true;
    if (!isWatchPage()) return;
    const chat = getChatFrame();
    if (chat)
      ['collapsed', 'hidden', 'hide-chat-frame'].forEach((a) =>
        chat.removeAttribute(a)
      );
    rootCls.add('ytlite-sidebar-active');
    removeExistingButton();
    stopObs(commentObs);
    scheduleSidebarUpdate();
  }

  function openLiveChat() {
    chatHandledByMain = false;
    try {
      window.dispatchEvent(new CustomEvent('ytlite-open-chat'));
    } catch (_) {}
    if (chatHandledByMain) return;
    const chat = getChatFrame();
    if (!chat || isLiveChatClosed(chat)) {
      let toggle = null;
      for (const el of qsa(
        '#show-hide-button button, [aria-label="Show chat"]'
      )) {
        if (
          !el.classList?.contains('ytlite-comments-btn') &&
          !el.closest?.('.ytlite-button-container') &&
          !(getAttr(el, 'aria-label') || el.textContent || '')
            .toLowerCase()
            .includes('hide')
        ) {
          toggle = el;
          break;
        }
      }
      toggle =
        toggle ||
        qs(
          '#teaser-carousel button, yt-video-metadata-carousel-view-model [role="button"], yt-video-metadata-carousel-view-model button'
        );
      try {
        toggle?.click();
      } catch (_) {}
    }
    applyChatOpenedState();
  }

  const isHiddenSidebarNode = (el) =>
    Boolean(el?.closest?.('#secondary, #panels'));
  const visibleById = (id) => {
    const el = byId(id);
    return el && !isHiddenSidebarNode(el) ? el : null;
  };
  function findVisible(rootEl, sel) {
    if (!rootEl) return null;
    for (const el of qsa(sel, rootEl)) if (!isHiddenSidebarNode(el)) return el;
    return null;
  }

  function findMountTarget(isLive) {
    const below = visibleById('below');
    if (!isLive) {
      const commentsEl =
        visibleById('comments') ||
        findVisible(below, COMMENTS_SEL) ||
        findVisible(document, COMMENTS_SEL);
      if (commentsEl) return { el: commentsEl, fallback: false };
    }
    const metaEl =
      findVisible(below, 'ytd-watch-metadata') ||
      findVisible(document, 'ytd-watch-metadata');
    if (metaEl) return { el: metaEl, fallback: false };
    if (below?.children.length > 0) return { el: below, fallback: false };
    const colFallback = visibleById('primary-inner') || visibleById('primary');
    return colFallback?.children.length > 0
      ? { el: colFallback, fallback: true }
      : null;
  }

  const canShowRevealButton = (isLive, chatFrame) =>
    isLive
      ? !rootCls.contains('ytlite-sidebar-active') &&
        isLiveChatClosed(chatFrame) &&
        !isChatUnavailable(chatFrame)
      : rootCls.contains('ytlite-comments-hide');

  function place(state = {}) {
    if (isPlacing) return false;
    const watch = state.watch !== undefined ? state.watch : isWatchPage();
    const isLive =
      (state.isLive !== undefined ? state.isLive : isLiveVideo()) ||
      rootCls.contains('ytlite-live');
    const chatFrame =
      state.chatFrame !== undefined ? state.chatFrame : getChatFrame();
    if (!watch || !canShowRevealButton(isLive, chatFrame)) {
      removeExistingButton();
      stopObs(commentObs);
      return false;
    }

    const mode = isLive ? 'chat' : 'comments';
    const existing = buttonContainer?.isConnected
      ? buttonContainer
      : qs('.ytlite-button-container');
    let targetInfo = null;
    if (existing) {
      if (
        getAttr(existing, 'data-ytlite-mode') === mode &&
        !isHiddenSidebarNode(existing)
      ) {
        if (
          !hasAttr(existing, 'data-ytlite-fallback') ||
          !(targetInfo = findMountTarget(isLive)) ||
          targetInfo.fallback
        ) {
          buttonContainer = existing;
          return true;
        }
      }
      removeExistingButton();
    }

    targetInfo = targetInfo || findMountTarget(isLive);
    const targetEl = targetInfo?.el;
    if (!targetEl?.parentElement) return false;

    isPlacing = true;
    try {
      removeExistingButton();
      const container = Object.assign(document.createElement('div'), {
        className: 'ytlite-button-container',
      });
      container.setAttribute('data-ytlite-mode', mode);
      if (targetInfo.fallback)
        container.setAttribute('data-ytlite-fallback', 'true');

      const btn = Object.assign(document.createElement('button'), {
        type: 'button',
        className: 'ytlite-comments-btn',
        textContent: isLive ? 'Show chat' : 'Show comments',
      });
      btn.setAttribute('aria-expanded', 'false');
      btn.addEventListener('click', isLive ? openLiveChat : revealComments, {
        once: true,
      });
      container.appendChild(btn);

      if (targetEl.id === 'below' || targetInfo.fallback)
        targetEl.appendChild(container);
      else
        targetEl.parentElement.insertBefore(
          container,
          targetEl.tagName === 'YTD-WATCH-METADATA'
            ? targetEl.nextSibling
            : targetEl
        );
      buttonContainer = container;
      return true;
    } finally {
      isPlacing = false;
    }
  }

  function startScopedObserver() {
    const isLive = rootCls.contains('ytlite-live');
    if (
      !isWatchPage() ||
      !canShowRevealButton(isLive, isLive ? getChatFrame() : null) ||
      buttonContainer?.isConnected
    )
      return stopObs(commentObs);
    const target =
      firstById('below', 'primary-inner', 'primary') ||
      getWatchEl() ||
      qs('ytd-page-manager, #page-manager') ||
      qs('ytd-app');
    observeChildren(commentObs, target, 4000, () => {
      const liveNow = rootCls.contains('ytlite-live');
      const cf = liveNow ? getChatFrame() : null;
      if (!isWatchPage() || !canShowRevealButton(liveNow, cf))
        return stopObs(commentObs);
      if (
        buttonContainer?.isConnected ||
        place({ watch: true, isLive: liveNow, chatFrame: cf })
      )
        stopObs(commentObs);
    });
  }

  function syncVideoBtnState(btn) {
    const blocked = rootCls.contains('ytlite-video-blocked');
    btn.setAttribute(
      'title',
      blocked
        ? 'Unblock video (currently AudioOnly)'
        : 'Block video (switch to AudioOnly)'
    );
    btn.setAttribute('aria-pressed', blocked ? 'true' : 'false');
    btn.classList.toggle('ytlite-ao', blocked);
  }

  function placeVideoToggleButton(watch = isWatchPage()) {
    if (!watch) {
      stopObs(videoObs);
      return false;
    }
    if (videoToggleBtn?.isConnected) {
      syncVideoBtnState(videoToggleBtn);
      return true;
    }
    qs('.ytlite-video-toggle-btn')?.remove();

    const rightControls =
      byId('movie_player')?.querySelector('.ytp-right-controls') ||
      qs('.ytp-right-controls');
    if (!rightControls) return false;

    const btn = Object.assign(document.createElement('button'), {
      type: 'button',
      className: 'ytp-button ytlite-video-toggle-btn',
      textContent: 'AudioOnly',
    });
    btn.setAttribute('aria-label', 'AudioOnly');
    syncVideoBtnState(btn);
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const nextBlocked = !rootCls.contains('ytlite-video-blocked');
      rootCls.toggle('ytlite-video-blocked', nextBlocked);
      try {
        localStorage.setItem(
          'ytlite-block-video',
          nextBlocked ? 'true' : 'false'
        );
      } catch (_) {}
      syncVideoBtnState(btn);
      window.dispatchEvent(new CustomEvent('ytlite-set-quality'));
    });

    const autonav = qs('.ytp-autonav-toggle-button-container', rightControls);
    if (autonav && autonav.parentElement === rightControls)
      rightControls.insertBefore(btn, autonav);
    else rightControls.prepend(btn);
    videoToggleBtn = btn;
    stopObs(videoObs);
    return true;
  }

  function startScopedVideoObserver() {
    stopObs(videoObs);
    if (!isWatchPage() || videoToggleBtn?.isConnected) return;
    const target =
      firstById(
        'movie_player',
        'ytd-player',
        'player',
        'player-container-outer'
      ) || qs('.html5-video-player');
    if (target)
      startObs(
        videoObs,
        target,
        { childList: true, subtree: true },
        4000,
        () => {
          if (!isWatchPage() || placeVideoToggleButton(true)) stopObs(videoObs);
        }
      );
  }

  function syncWatchUi(state) {
    const watch = state?.watch !== undefined ? state.watch : isWatchPage();
    if (!watch) {
      teardownNonWatch();
      return { watch: false, isLive: false, needSidebar: false, placed: false };
    }

    const watchEl = getWatchEl();
    const wasLive = rootCls.contains('ytlite-live');
    const isLive =
      state?.isLive !== undefined ? state.isLive : isLiveVideo(watchEl);
    if (isLive) {
      rootCls.add('ytlite-live');
      rootCls.remove('ytlite-comments-hide');
      stopObs(commentObs);
    } else {
      rootCls.remove('ytlite-live');
      if (wasLive) rootCls.add('ytlite-comments-hide');
    }

    const liveActive = isLive || rootCls.contains('ytlite-live');
    const chatFrame = liveActive ? getChatFrame() : null;
    const needSidebar = isSidebarNeeded(watch, isLive, watchEl, chatFrame);
    rootCls.toggle('ytlite-sidebar-active', needSidebar);
    const placed =
      needSidebar && isLive
        ? (removeExistingButton(), false)
        : place({ watch, isLive, chatFrame });

    if (liveActive && !chatFrame) {
      observeChildren(
        chatObs,
        firstById('secondary-inner', 'secondary'),
        4000,
        () => {
          if (!isWatchPage()) return stopObs(chatObs);
          if (getChatFrame()) {
            stopObs(chatObs);
            syncWatchUi();
          }
        }
      );
    } else stopObs(chatObs);

    if (!placed && canShowRevealButton(liveActive, chatFrame))
      startScopedObserver();
    else stopObs(commentObs);
    return { watch, isLive, needSidebar, placed };
  }

  const isSettledNonLive = (res) =>
    Boolean(
      !res.isLive &&
      nav.definitive &&
      nav.videoId === videoIdFromUrl() &&
      res.placed &&
      buttonContainer?.isConnected &&
      !hasAttr(buttonContainer, 'data-ytlite-fallback')
    );

  function init(state = {}) {
    const watch = state.watch !== undefined ? state.watch : isWatchPage();
    clearTimers(hydrationTimers);
    clearTimers(sidebarTimers);
    stopObs(chatObs);
    stopObs(commentObs);
    if (!watch) return teardownNonWatch();

    syncVideoBlockedClass(true);
    if (!placeVideoToggleButton(true)) startScopedVideoObserver();
    if (state.syncQuality)
      window.dispatchEvent(new CustomEvent('ytlite-set-quality'));

    const res = syncWatchUi({ watch, isLive: state.isLive });
    if (!isSettledNonLive(res)) {
      const tick = () => {
        if (isSettledNonLive(syncWatchUi())) clearTimers(hydrationTimers);
      };
      hydrationTimers.push(
        setTimeout(tick, 300),
        setTimeout(tick, 1200),
        setTimeout(tick, 3000)
      );
    }
  }

  function scheduleSidebarUpdate() {
    if (!isWatchPage()) return;
    clearTimers(sidebarTimers);
    sidebarTimers.push(
      setTimeout(() => syncWatchUi(), 150),
      setTimeout(() => syncWatchUi(), 600)
    );
  }

  function syncPanelEvent(e, requireTarget) {
    if (!isWatchPage()) return;
    const t = e?.target;
    const panelOrChat =
      t && t !== document && t !== root && t !== document.body && t.closest
        ? t.closest(PANEL_OR_CHAT_SEL)
        : null;
    if (requireTarget && !panelOrChat) return;
    if (panelOrChat) {
      const opts =
        panelOrChat.id === 'panels'
          ? { childList: true, attributes: true, subtree: false }
          : { attributes: true, attributeFilter: PANEL_ATTRS, subtree: false };
      startObs(panelObs, panelOrChat, opts, 600, () => {
        stopObs(panelObs);
        clearTimers(sidebarTimers);
        syncWatchUi();
      });
    }
    scheduleSidebarUpdate();
  }

  function resetNavState(clearCache) {
    clearTimers(hydrationTimers);
    clearTimers(sidebarTimers);
    stopObs(panelObs);
    stopObs(chatObs);
    if (clearCache) {
      nav.videoId = nav.signal = nav.revealedId = null;
      nav.isLive = nav.definitive = false;
    }
  }

  function handleNavigateStart(e) {
    resetNavState(true);
    const d = e?.detail;
    const ep = d?.endpoint;
    const navUrl =
      typeof d?.url === 'string'
        ? d.url
        : ep?.commandMetadata?.webCommandMetadata?.url ||
          ep?.urlEndpoint?.url ||
          (ep?.watchEndpoint?.videoId
            ? '/watch?v=' + ep.watchEndpoint.videoId
            : null) ||
          (d?.pageType === 'watch' ? '/watch' : null);
    let path = location.pathname;
    if (navUrl) {
      try {
        path = new URL(navUrl, location.origin).pathname;
      } catch (_) {}
    }
    const willBeWatch = WATCH_RE.test(path);
    syncVideoBlockedClass(willBeWatch);

    if (!willBeWatch)
      rootCls.remove(
        'ytlite-comments-hide',
        'ytlite-live',
        'ytlite-sidebar-active'
      );
    else if (isLivePath(path)) {
      rootCls.remove('ytlite-comments-hide');
      rootCls.add('ytlite-live', 'ytlite-sidebar-active');
    } else {
      rootCls.add('ytlite-comments-hide');
      if (navUrl) rootCls.remove('ytlite-live', 'ytlite-sidebar-active');
    }
    removeExistingButton();
    stopObs(commentObs);
    stopObs(videoObs);
  }

  function extractEventLiveSignal(e) {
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
    const videoId =
      vd?.videoId ||
      resp?.currentVideoEndpoint?.watchEndpoint?.videoId ||
      resp?.response?.currentVideoEndpoint?.watchEndpoint?.videoId ||
      e?.detail?.endpoint?.watchEndpoint?.videoId ||
      null;

    if (vd && typeof vd === 'object') {
      if (vd.isLive === true)
        return { isLive: true, definitive: true, videoId };
      if (
        vd.isLiveContent === true ||
        'isLive' in vd ||
        Object.keys(vd).length > 0
      )
        return { isLive: false, definitive: true, videoId };
    }
    if (chatRenderer && typeof chatRenderer === 'object') {
      if (
        chatRenderer.isReplay === true ||
        chatRenderer.liveChatRenderer?.isReplay === true
      )
        return { isLive: false, definitive: true, videoId };
      return { isLive: true, definitive: false, videoId };
    }
    return null;
  }

  function applyEventLiveSignal(e) {
    const signal = extractEventLiveSignal(e);
    const videoId = videoIdFromUrl();
    if (!signal || (signal.videoId && videoId && signal.videoId !== videoId))
      return null;
    if (
      videoId &&
      (signal.definitive ||
        !(nav.signal?.videoId === videoId && nav.signal.definitive))
    ) {
      nav.signal = {
        videoId,
        isLive: signal.isLive,
        definitive: signal.definitive,
      };
      cacheLive(videoId, signal.isLive, signal.definitive);
    }
    return signal;
  }

  function handleNavigateFinish(e) {
    const currentVid = videoIdFromUrl();
    resetNavState(
      e?.type === 'popstate' &&
        Boolean(nav.videoId && currentVid !== nav.videoId)
    );
    const signal = applyEventLiveSignal(e);
    if (!isWatchPage()) return init({ watch: false });

    const isLive = signal?.definitive ? signal.isLive : isLiveVideo();
    if (isLive) {
      rootCls.add('ytlite-live');
      rootCls.remove('ytlite-comments-hide');
    } else {
      rootCls.remove('ytlite-live');
      if (!nav.revealedId || nav.revealedId !== currentVid)
        rootCls.add('ytlite-comments-hide');
    }
    init({ watch: true, isLive });
  }

  init({ syncQuality: true });
  document.addEventListener('yt-navigate-start', handleNavigateStart);
  document.addEventListener('yt-navigate-finish', handleNavigateFinish);
  document.addEventListener('yt-page-data-updated', (e) => {
    applyEventLiveSignal(e);
    const { watch } = syncWatchUi();
    if (watch) placeVideoToggleButton(watch);
  });
  window.addEventListener('ytlite-live-state', () => syncWatchUi());
  window.addEventListener('ytlite-chat-opened', applyChatOpenedState);
  window.addEventListener('popstate', handleNavigateFinish);
  for (const ev of [
    'yt-engagement-panel-visibility-changed',
    'yt-visibility-refresh',
    'yt-chat-collapsed-changed',
  ]) {
    document.addEventListener(ev, (e) => syncPanelEvent(e, false), {
      passive: true,
    });
  }
  document.addEventListener('yt-action', (e) => syncPanelEvent(e, true), {
    capture: true,
    passive: true,
  });
})();
