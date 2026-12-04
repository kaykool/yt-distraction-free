import { test, expect, describe } from 'bun:test';
import { bootPlayer } from './helpers.js';

describe('player.js: audio-only quality control', () => {
  test('is a complete no-op while audio-only is off', () => {
    // Regression: this used to pin 480p ("large") on every load and every SPA
    // navigation, silently overriding the level the user picked in YouTube's menu.
    const { env, qualityCalls } = bootPlayer();
    env.window.dispatchEvent(new env.ctx.CustomEvent('ytlite-set-quality'));
    expect(qualityCalls).toEqual([]);
  });

  test('audio-only on forces 144p ("tiny")', () => {
    const { env, qualityCalls } = bootPlayer({ 'ytlite-block-video': 'true' });
    env.window.dispatchEvent(new env.ctx.CustomEvent('ytlite-set-quality'));
    expect(qualityCalls).toEqual([['range', 'tiny', 'tiny']]);
  });

  test('uses setPlaybackQualityRange when available, not both APIs', () => {
    const { env, qualityCalls } = bootPlayer({ 'ytlite-block-video': 'true' });
    env.window.dispatchEvent(new env.ctx.CustomEvent('ytlite-set-quality'));
    expect(qualityCalls.length).toBe(1);
    expect(qualityCalls[0][0]).toBe('range');
  });

  test('falls back to setPlaybackQuality when the range API is missing', () => {
    const { env, parts, qualityCalls } = bootPlayer({
      'ytlite-block-video': 'true',
    });
    delete parts.moviePlayer.setPlaybackQualityRange;
    env.window.dispatchEvent(new env.ctx.CustomEvent('ytlite-set-quality'));
    expect(qualityCalls).toEqual([['single', 'tiny']]);
  });

  test('remembers the pre-audio-only level and restores it exactly once', () => {
    const { env, parts, qualityCalls } = bootPlayer();
    parts.moviePlayer.getPlaybackQuality = () => 'hd1080';
    env.localStorage.setItem('ytlite-block-video', 'true');

    env.window.dispatchEvent(new env.ctx.CustomEvent('ytlite-set-quality'));
    expect(qualityCalls).toEqual([['range', 'tiny', 'tiny']]);
    expect(env.localStorage.getItem('ytlite-prev-quality')).toBe('hd1080');

    env.localStorage.setItem('ytlite-block-video', 'false');
    env.window.dispatchEvent(new env.ctx.CustomEvent('ytlite-set-quality'));
    expect(qualityCalls).toEqual([
      ['range', 'tiny', 'tiny'],
      ['range', 'hd1080', 'hd1080'],
    ]);

    // The saved level is consumed on restore, so a later event cannot re-apply it.
    env.window.dispatchEvent(new env.ctx.CustomEvent('ytlite-set-quality'));
    expect(qualityCalls.length).toBe(2);
  });

  test('remembers and restores auto via preference API even when playback resolution reports a fixed tier', () => {
    const { env, parts, qualityCalls } = bootPlayer();
    let pref = 'auto';
    parts.moviePlayer.getUserPlaybackQualityPreference = () => pref;
    parts.moviePlayer.getPreferredQuality = () => pref;
    parts.moviePlayer.getPlaybackQuality = () => 'large';

    env.localStorage.setItem('ytlite-block-video', 'true');
    env.window.dispatchEvent(new env.ctx.CustomEvent('ytlite-set-quality'));
    expect(env.localStorage.getItem('ytlite-prev-quality')).toBe('auto');

    // Subsequent sync tick sees 'tiny' preference while stream buffer still reports 'large': keep 'auto'.
    pref = 'tiny';
    env.window.dispatchEvent(new env.ctx.CustomEvent('ytlite-set-quality'));
    expect(env.localStorage.getItem('ytlite-prev-quality')).toBe('auto');

    env.localStorage.setItem('ytlite-block-video', 'false');
    env.window.dispatchEvent(new env.ctx.CustomEvent('ytlite-set-quality'));
    expect(qualityCalls).toEqual([
      ['range', 'tiny', 'tiny'],
      ['range', 'tiny', 'tiny'],
      ['range', 'auto', 'auto'],
    ]);
    expect(env.localStorage.getItem('ytlite-prev-quality')).toBeNull();
  });

  test('falls back to auto when audio-only pins 144p before player quality is ready, without clobbering an existing saved level', () => {
    const { env, parts, qualityCalls } = bootPlayer();
    parts.moviePlayer.getPlaybackQuality = () => 'unknown';

    env.localStorage.setItem('ytlite-block-video', 'true');
    env.window.dispatchEvent(new env.ctx.CustomEvent('ytlite-set-quality'));
    expect(env.localStorage.getItem('ytlite-prev-quality')).toBe('auto');

    // An already-saved manual quality is not replaced by the 'auto' fallback on a later unready tick.
    env.localStorage.setItem('ytlite-prev-quality', 'hd1080');
    env.window.dispatchEvent(new env.ctx.CustomEvent('ytlite-set-quality'));
    expect(env.localStorage.getItem('ytlite-prev-quality')).toBe('hd1080');

    env.localStorage.setItem('ytlite-block-video', 'false');
    env.window.dispatchEvent(new env.ctx.CustomEvent('ytlite-set-quality'));
    expect(qualityCalls).toEqual([
      ['range', 'tiny', 'tiny'],
      ['range', 'tiny', 'tiny'],
      ['range', 'hd1080', 'hd1080'],
    ]);
  });

  test('restores nothing when no prior level was ever recorded', () => {
    const { env, qualityCalls } = bootPlayer();
    env.window.dispatchEvent(new env.ctx.CustomEvent('ytlite-set-quality'));
    expect(qualityCalls).toEqual([]);
  });

  test('missing player does not throw', () => {
    const { env, parts, qualityCalls } = bootPlayer({
      'ytlite-block-video': 'true',
    });
    parts.moviePlayer.remove();
    expect(() =>
      env.window.dispatchEvent(new env.ctx.CustomEvent('ytlite-set-quality'))
    ).not.toThrow();
    expect(qualityCalls.length).toBe(0);
  });

  test('reads shared localStorage, not the (world-crossing) event detail', () => {
    const { env, qualityCalls } = bootPlayer({ 'ytlite-block-video': 'true' });
    env.window.dispatchEvent(
      new env.ctx.CustomEvent('ytlite-set-quality', {
        detail: { quality: '480' },
      })
    );
    // localStorage is the source of truth; the stale detail must be ignored.
    expect(qualityCalls).toEqual([['range', 'tiny', 'tiny']]);
  });

  test('SPA navigation re-applies quality after the debounce', () => {
    const { env, qualityCalls } = bootPlayer({ 'ytlite-block-video': 'true' });
    env.window.dispatchEvent(new env.ctx.CustomEvent('yt-navigate-finish'));
    expect(qualityCalls.length).toBe(0); // deferred via setTimeout(600)
    env.advance(700);
    expect(qualityCalls).toEqual([['range', 'tiny', 'tiny']]);
  });

  test('SPA navigation with audio-only off leaves quality untouched', () => {
    const { env, qualityCalls } = bootPlayer();
    env.window.dispatchEvent(new env.ctx.CustomEvent('yt-navigate-finish'));
    env.advance(700);
    expect(qualityCalls).toEqual([]);
  });

  test('never sets any quality level other than tiny while audio-only is on across prior tiers', () => {
    for (const prior of ['hd1080', 'large', 'medium', 'auto']) {
      const { env, parts, qualityCalls } = bootPlayer();
      parts.moviePlayer.getPlaybackQuality = () => prior;
      env.window.dispatchEvent(new env.ctx.CustomEvent('yt-navigate-finish'));
      env.document.dispatchEvent(
        new env.ctx.CustomEvent('yt-page-data-updated')
      );
      env.window.dispatchEvent(new env.ctx.CustomEvent('ytlite-set-quality'));
      env.advance(2500);
      expect(qualityCalls).toEqual([]);

      env.localStorage.setItem('ytlite-block-video', 'true');
      env.window.dispatchEvent(new env.ctx.CustomEvent('ytlite-set-quality'));
      expect(qualityCalls).toEqual([['range', 'tiny', 'tiny']]);
    }
  });
});

describe('player.js: single quality sync & navigation timer hygiene', () => {
  test('does not attach a duplicate capture-phase click timer on .ytlite-video-toggle-btn', () => {
    const { env, parts, qualityCalls } = bootPlayer();
    const btn = env.document.createElement('button');
    btn.className = 'ytlite-video-toggle-btn';
    parts.rightControls.appendChild(btn);

    env.localStorage.setItem('ytlite-block-video', 'true');
    btn.dispatchEvent(new env.ctx.Event('click', { bubbles: true }));
    env.advance(10);
    expect(qualityCalls).toEqual([]);
  });

  test('yt-navigate-start cancels a pending yt-navigate-finish quality sync', () => {
    const { env, qualityCalls } = bootPlayer({ 'ytlite-block-video': 'true' });
    env.window.dispatchEvent(new env.ctx.CustomEvent('yt-navigate-finish'));
    env.advance(300);
    env.window.dispatchEvent(new env.ctx.CustomEvent('yt-navigate-start'));
    env.advance(700);
    expect(qualityCalls).toEqual([]);
  });

  test('rapid duplicate yt-navigate-finish events coalesce to a single quality sync', () => {
    const { env, qualityCalls } = bootPlayer({ 'ytlite-block-video': 'true' });
    env.window.dispatchEvent(new env.ctx.CustomEvent('yt-navigate-finish'));
    env.advance(200);
    env.window.dispatchEvent(new env.ctx.CustomEvent('yt-navigate-finish'));
    env.advance(700);
    expect(qualityCalls).toEqual([['range', 'tiny', 'tiny']]);
  });

  test('SPA navigation to a non-watch page does not touch quality', () => {
    const { env, qualityCalls } = bootPlayer({ 'ytlite-block-video': 'true' });
    env.navigate('https://www.youtube.com/feed/subscriptions');
    env.window.dispatchEvent(new env.ctx.CustomEvent('yt-navigate-finish'));
    env.advance(700);
    expect(qualityCalls).toEqual([]);
  });
});

describe('player.js: live-state publication (isolated world cannot call the player)', () => {
  const attr = (env, name) => env.document.documentElement.getAttribute(name);

  test('publishes a positive isLive on <html> so the isolated world can read it', () => {
    const { env, parts } = bootPlayer();
    parts.moviePlayer.getVideoData = () => ({
      isLive: true,
      video_id: 'abc123',
    });
    env.window.dispatchEvent(new env.ctx.CustomEvent('yt-navigate-finish'));
    env.advance(700);
    expect(attr(env, 'data-ytlite-live')).toBe('true');
    expect(attr(env, 'data-ytlite-video')).toBe('abc123');
  });

  test('a negative answer is never published', () => {
    // Regression: publishing isLive:false made an unreliable cold-load reading
    // definitive, so it outranked the DOM's own [live] attribute and a live stream
    // could render as a normal video.
    const { env, parts } = bootPlayer();
    parts.moviePlayer.getVideoData = () => ({
      isLive: false,
      video_id: 'abc123',
    });
    env.window.dispatchEvent(new env.ctx.CustomEvent('yt-navigate-finish'));
    env.advance(700);
    expect(attr(env, 'data-ytlite-live')).toBeNull();
    expect(attr(env, 'data-ytlite-video')).toBeNull();
  });

  test('a stale positive is dropped once the player reports not-live', () => {
    const { env, parts } = bootPlayer();
    parts.moviePlayer.getVideoData = () => ({
      isLive: true,
      video_id: 'abc123',
    });
    env.window.dispatchEvent(new env.ctx.CustomEvent('yt-navigate-finish'));
    env.advance(700);
    expect(attr(env, 'data-ytlite-live')).toBe('true');

    let live = true;
    parts.moviePlayer.getVideoData = () => ({
      isLive: live,
      video_id: 'abc123',
    });
    live = false;
    env.window.dispatchEvent(new env.ctx.CustomEvent('yt-navigate-finish'));
    env.advance(700);
    expect(attr(env, 'data-ytlite-live')).toBeNull();
  });

  test('a missing or broken player API publishes nothing and does not throw', () => {
    const { env, parts } = bootPlayer();
    parts.moviePlayer.remove();
    expect(() => {
      env.window.dispatchEvent(new env.ctx.CustomEvent('yt-navigate-finish'));
      env.advance(700);
    }).not.toThrow();
    expect(attr(env, 'data-ytlite-live')).toBeNull();
  });

  test('a stale flag is cleared when the next video starts', () => {
    const { env, parts } = bootPlayer();
    parts.moviePlayer.getVideoData = () => ({
      isLive: true,
      video_id: 'abc123',
    });
    env.window.dispatchEvent(new env.ctx.CustomEvent('yt-navigate-finish'));
    env.advance(700);
    expect(attr(env, 'data-ytlite-live')).toBe('true');

    env.window.dispatchEvent(new env.ctx.CustomEvent('yt-navigate-start'));
    expect(attr(env, 'data-ytlite-live')).toBeNull();
    expect(attr(env, 'data-ytlite-video')).toBeNull();
  });

  test('open-chat request reaches setCollapsedState in this world and notifies ytlite-chat-opened', () => {
    const { env, parts } = bootPlayer();
    let collapsedState = 'collapsed';
    let calls = 0;
    let openedEvent = 0;
    env.window.addEventListener('ytlite-chat-opened', () => {
      openedEvent++;
    });
    parts.chatFrame = env.document.createElement('ytd-live-chat-frame');
    parts.chatFrame.setCollapsedState = (v) => {
      calls++;
      collapsedState = v ? 'collapsed' : 'expanded';
    };
    env.document.body.appendChild(parts.chatFrame);

    env.window.dispatchEvent(new env.ctx.CustomEvent('ytlite-open-chat'));
    expect(collapsedState).toBe('expanded');
    expect(calls).toBe(1);
    expect(openedEvent).toBe(1);
  });

  test('open-chat falls back to onShowHideChat only when chat is collapsed, never toggling open chat closed', () => {
    const { env, parts } = bootPlayer();
    let calls = 0;
    let openedEvent = 0;
    env.window.addEventListener('ytlite-chat-opened', () => {
      openedEvent++;
    });
    parts.chatFrame = env.document.createElement('ytd-live-chat-frame');
    parts.chatFrame.setAttribute('collapsed', '');
    parts.chatFrame.onShowHideChat = () => {
      calls++;
      parts.chatFrame.removeAttribute('collapsed');
    };
    env.document.body.appendChild(parts.chatFrame);

    env.window.dispatchEvent(new env.ctx.CustomEvent('ytlite-open-chat'));
    expect(calls).toBe(1);
    expect(openedEvent).toBe(1);

    // Second dispatch when already open must not call toggle method onShowHideChat again.
    env.window.dispatchEvent(new env.ctx.CustomEvent('ytlite-open-chat'));
    expect(calls).toBe(1);
    expect(openedEvent).toBe(1);
  });

  test('open-chat with no chat frame does not throw', () => {
    const { env } = bootPlayer();
    expect(() =>
      env.window.dispatchEvent(new env.ctx.CustomEvent('ytlite-open-chat'))
    ).not.toThrow();
  });

  test('publishes live state on cold Watch Page load without waiting for yt-navigate-finish', () => {
    const { env, parts } = bootPlayer();
    parts.moviePlayer.getVideoData = () => ({
      isLive: true,
      video_id: 'abc123',
    });
    env.advance(700);
    expect(attr(env, 'data-ytlite-live')).toBe('true');
    expect(attr(env, 'data-ytlite-video')).toBe('abc123');
  });

  test('yt-navigate-start cancels stale 600ms and 2000ms live timers from the previous video', () => {
    const { env, parts } = bootPlayer();
    parts.moviePlayer.getVideoData = () => ({
      isLive: true,
      video_id: 'live1',
    });
    env.navigate('https://www.youtube.com/watch?v=live1');
    env.window.dispatchEvent(new env.ctx.CustomEvent('yt-navigate-finish'));
    env.advance(700);
    expect(attr(env, 'data-ytlite-live')).toBe('true');

    // Navigate to a non-live video before the 2000ms timer fires; also verify a
    // fresh yt-navigate-finish + fast yt-navigate-start leaves no orphaned 600ms/2000ms timers.
    env.navigate('https://www.youtube.com/watch?v=next1');
    env.window.dispatchEvent(new env.ctx.CustomEvent('yt-navigate-start'));
    env.advance(2500);
    expect(attr(env, 'data-ytlite-live')).toBeNull();
    expect(attr(env, 'data-ytlite-video')).toBeNull();

    // Even if yt-navigate-finish armed new 600/2000ms timers, a subsequent
    // yt-navigate-start before 600ms must cancel both timers.
    env.window.dispatchEvent(new env.ctx.CustomEvent('yt-navigate-finish'));
    env.window.dispatchEvent(new env.ctx.CustomEvent('yt-navigate-start'));
    env.advance(2500);
    expect(attr(env, 'data-ytlite-live')).toBeNull();
  });

  test('skips live-state publishing outside Watch Pages even when a miniplayer remains mounted', () => {
    const { env, parts } = bootPlayer();
    parts.moviePlayer.getVideoData = () => ({
      isLive: true,
      video_id: 'abc123',
    });
    env.navigate('https://www.youtube.com/feed/subscriptions');
    env.window.dispatchEvent(new env.ctx.CustomEvent('yt-navigate-finish'));
    env.advance(2500);
    expect(attr(env, 'data-ytlite-live')).toBeNull();
    expect(attr(env, 'data-ytlite-video')).toBeNull();
  });

  test('publishes replay flag on Stream Replay without setting data-ytlite-live', () => {
    const { env, parts } = bootPlayer();
    parts.moviePlayer.getVideoData = () => ({
      isLive: false,
      video_id: 'abc123',
    });
    parts.chatFrame = env.document.createElement('ytd-live-chat-frame');
    parts.chatFrame.data = { liveChatRenderer: { isReplay: true } };
    parts.secondaryInner.appendChild(parts.chatFrame);

    env.advance(700);
    expect(attr(env, 'data-ytlite-live')).toBeNull();
    expect(attr(env, 'data-ytlite-video')).toBeNull();
    expect(attr(env, 'data-ytlite-replay')).toBe('abc123');
  });

  test('detectReplay ignores stale chatFrame.data.isReplay when ytd-watch-flexy lacks video-id during SPA transition', () => {
    const { env, parts } = bootPlayer();
    parts.chatFrame = env.document.createElement('ytd-live-chat-frame');
    parts.chatFrame.data = { liveChatRenderer: { isReplay: true } };
    parts.secondaryInner.appendChild(parts.chatFrame);

    env.navigate('https://www.youtube.com/watch?v=nextLive');
    env.window.dispatchEvent(new env.ctx.CustomEvent('yt-navigate-start'));
    parts.root.removeAttribute('video-id');
    parts.moviePlayer.getVideoData = () => ({
      isLive: false,
      video_id: 'nextLive',
    });

    env.window.dispatchEvent(new env.ctx.CustomEvent('yt-navigate-finish'));
    env.advance(700);
    expect(attr(env, 'data-ytlite-replay')).toBeNull();
  });

  test('detectReplay uses flexyVd.videoId when video-id is absent and rejects stale flexyVd without videoId', () => {
    const { env, parts } = bootPlayer();
    env.navigate('https://www.youtube.com/watch?v=replayNext');
    env.window.dispatchEvent(new env.ctx.CustomEvent('yt-navigate-start'));
    parts.root.removeAttribute('video-id');
    parts.moviePlayer.getVideoData = () => ({
      isLive: false,
      video_id: 'replayNext',
    });

    // Stale flexyVd lacking videoId must not match while video-id is missing.
    parts.root.data = {
      playerResponse: {
        videoDetails: { isLiveContent: true, isLive: false },
      },
    };
    env.window.dispatchEvent(new env.ctx.CustomEvent('yt-navigate-finish'));
    env.advance(700);
    expect(attr(env, 'data-ytlite-replay')).toBeNull();

    // Matching flexyVd.videoId identifies the replay even before video-id is stamped.
    parts.root.data = {
      playerResponse: {
        videoDetails: {
          videoId: 'replayNext',
          isLiveContent: true,
          isLive: false,
        },
      },
    };
    env.window.dispatchEvent(new env.ctx.CustomEvent('yt-navigate-finish'));
    env.advance(700);
    expect(attr(env, 'data-ytlite-replay')).toBe('replayNext');
  });

  test('yt-page-data-updated publishes data-ytlite-replay when yt-navigate-finish omitted playerResponse and rejects stale videoId', () => {
    const { env, parts } = bootPlayer();
    env.navigate('https://www.youtube.com/watch?v=repUpd');
    env.window.dispatchEvent(new env.ctx.CustomEvent('yt-navigate-start'));
    parts.moviePlayer.getVideoData = () => ({
      isLive: false,
      video_id: 'repUpd',
    });
    env.window.dispatchEvent(new env.ctx.CustomEvent('yt-navigate-finish'));
    expect(attr(env, 'data-ytlite-replay')).toBeNull();

    // Stale mismatched payload is ignored.
    env.document.dispatchEvent(
      new env.ctx.CustomEvent('yt-page-data-updated', {
        detail: {
          playerResponse: {
            videoDetails: {
              videoId: 'oldVid',
              isLiveContent: true,
              isLive: false,
            },
          },
        },
      })
    );
    expect(attr(env, 'data-ytlite-replay')).toBeNull();

    // Matching replay payload publishes data-ytlite-replay immediately.
    env.document.dispatchEvent(
      new env.ctx.CustomEvent('yt-page-data-updated', {
        detail: {
          playerResponse: {
            videoDetails: {
              videoId: 'repUpd',
              isLiveContent: true,
              isLive: false,
            },
          },
        },
      })
    );
    expect(attr(env, 'data-ytlite-replay')).toBe('repUpd');
  });

  test('scheduleWatchSync skips redundant 600ms/2000ms timers when audio-only is off and live state settled', () => {
    const { env, parts } = bootPlayer();
    let videoDataCalls = 0;
    parts.moviePlayer.getVideoData = () => {
      videoDataCalls++;
      return { isLive: true, video_id: 'liveSettled' };
    };
    env.navigate('https://www.youtube.com/watch?v=liveSettled');
    env.window.dispatchEvent(new env.ctx.CustomEvent('yt-navigate-start'));
    videoDataCalls = 0;

    env.window.dispatchEvent(new env.ctx.CustomEvent('yt-navigate-finish'));
    expect(videoDataCalls).toBe(1);
    expect(attr(env, 'data-ytlite-live')).toBe('true');

    env.advance(2500);
    expect(videoDataCalls).toBe(1);
  });
});
