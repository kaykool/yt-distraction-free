// Static guardrails: enforce performance, zero-dependency, dual-world, layout,
// and manifest/DNR contracts without needing a browser. Structural JS/CSS checks
// parse tokens, calls, and stylesheet rules rather than matching brittle regexes.
import { test, expect, describe } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {
  DEFAULT_VERIFY_URL,
  measureForcedReflow,
  resolveVerifyUrls,
} from '../bench/browser.js';
import { runVerifyDom } from '../bench/verify-dom.js';
import { CHECKS, runVerifyCss } from '../bench/verify-css.js';
import { Document, matchesSelector } from './dom.js';
import {
  enclosingFunctionTokens,
  findCalls,
  findCatchOkTrueReturns,
  findConditionalExpects,
  parseCssRules,
  parseObjectLiteral,
  scanModuleSyntax,
  tokenizeJs,
} from './source-check.js';

const ROOT = path.resolve(import.meta.dir, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const manifest = JSON.parse(read('manifest.json'));
const rules = JSON.parse(read('rules.json'));

function hasBooleanSubtreeTrue(argTokens) {
  const obj = parseObjectLiteral(argTokens);
  if (!obj) return false;
  const val = obj.get('subtree');
  return Boolean(
    val && val.length === 1 && val[0].type === 'id' && val[0].value === 'true'
  );
}

function hasBooleanSubtreeFalse(argTokens) {
  const obj = parseObjectLiteral(argTokens);
  if (!obj) return false;
  const val = obj.get('subtree');
  return Boolean(
    val && val.length === 1 && val[0].type === 'id' && val[0].value === 'false'
  );
}

function tokensEqualIds(toks, parts) {
  const ids = toks.filter(
    (t) => !(t.type === 'punct' && (t.value === '.' || t.value === '?.'))
  );
  return (
    ids.length === parts.length &&
    ids.every((t, idx) => t.type === 'id' && t.value === parts[idx])
  );
}

function hasDecl(rule, prop, expectedValue, { important } = {}) {
  return rule.declarations.some(
    (d) =>
      d.prop === prop &&
      d.value === expectedValue &&
      (important === undefined || d.important === important)
  );
}

async function runCheckInVm(checkName, setupFn) {
  const check = CHECKS.find((c) => c.name === checkName);
  if (!check) throw new Error(`Missing CHECK: ${checkName}`);

  const doc = new Document();
  const storage = new Map();
  let now = 1000;
  let nextTimerId = 1;
  const timers = new Map();
  let styleResolver = () => ({ display: 'block' });
  let backHandler = () => {};

  const localStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k),
    clear: () => storage.clear(),
  };
  const location = {
    pathname: '/watch',
    search: '?v=dQw4w9WgXcQ',
    href: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
  };
  const history = {
    back: () => backHandler(),
  };

  class FakeDate extends Date {
    constructor(...args) {
      super(...(args.length ? args : [now]));
    }
    static now() {
      return now;
    }
  }

  const fakeSetTimeout = (fn, ms = 0) => {
    const id = nextTimerId++;
    timers.set(id, { at: now + Math.max(0, Number(ms) || 0), fn });
    return id;
  };
  const fakeClearTimeout = (id) => {
    timers.delete(id);
  };

  const windowObj = {
    localStorage,
    location,
    history,
    document: doc,
  };

  const ctx = vm.createContext({
    document: doc,
    window: windowObj,
    location,
    history,
    localStorage,
    getComputedStyle: (el) => styleResolver(el),
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
    Date: FakeDate,
    Node: { DOCUMENT_POSITION_FOLLOWING: 4 },
    Promise,
    Error,
    JSON,
    Math,
    Number,
    Boolean,
    String,
    Array,
    Object,
    Set,
    Map,
  });

  if (setupFn) {
    setupFn({
      doc,
      location,
      localStorage,
      setStyleResolver: (fn) => {
        styleResolver = fn;
      },
      setHistoryBack: (fn) => {
        backHandler = fn;
      },
      schedule: (fn, ms) => fakeSetTimeout(fn, ms),
    });
  }

  let settled = false;
  let value;
  let error;
  const runPromise = Promise.resolve()
    .then(() => vm.runInContext(check.run, ctx))
    .then(
      (v) => {
        settled = true;
        value = v;
      },
      (err) => {
        settled = true;
        error = err;
      }
    );

  const pump = async () => {
    let steps = 0;
    while (!settled && steps++ < 500) {
      for (let i = 0; i < 6 && !settled; i++) await Promise.resolve();
      if (settled) break;
      let earliestId = null;
      let earliest = null;
      for (const [id, entry] of timers.entries()) {
        if (!earliest || entry.at < earliest.at) {
          earliest = entry;
          earliestId = id;
        }
      }
      if (!earliest) {
        await Bun.sleep(0);
        continue;
      }
      timers.delete(earliestId);
      now = Math.max(now, earliest.at);
      earliest.fn();
    }
    await runPromise;
    if (error) throw error;
    return value;
  };

  return await Promise.race([
    pump(),
    Bun.sleep(250).then(() => {
      throw new Error(`runCheckInVm(${checkName}) timed out`);
    }),
  ]);
}

describe('manifest.json', () => {
  test('is MV3 with the expected content scripts', () => {
    expect(manifest.manifest_version).toBe(3);
    const scripts = manifest.content_scripts;
    const byFile = Object.fromEntries(scripts.map((s) => [s.js.join(','), s]));
    expect(byFile['start.js'].run_at).toBe('document_start');
    expect(byFile['start.js'].css).toEqual(['hide.css']);
    expect(byFile['player.js'].world).toBe('MAIN');
    expect(byFile['player.js'].run_at).toBe('document_start');
    expect(byFile['comments.js'].run_at).toBe('document_idle');
  });

  test('every referenced file exists on disk', () => {
    for (const icon of Object.values(manifest.icons))
      expect(fs.existsSync(path.join(ROOT, icon))).toBe(true);
    for (const cs of manifest.content_scripts) {
      for (const f of [...(cs.js || []), ...(cs.css || [])])
        expect(fs.existsSync(path.join(ROOT, f))).toBe(true);
    }
    expect(
      fs.existsSync(path.join(ROOT, manifest.background.service_worker))
    ).toBe(true);
    for (const r of manifest.declarative_net_request.rule_resources)
      expect(fs.existsSync(path.join(ROOT, r.path))).toBe(true);
  });

  test('version is consistent across manifest, package and release-please', () => {
    const rel = JSON.parse(read('.release-please-manifest.json'));
    const pkg = JSON.parse(read('package.json'));
    expect(manifest.version).toBe(rel['.']);
    expect(pkg.version).toBe(rel['.']);
  });

  test('release-please is configured to keep both version files in sync', () => {
    const config = JSON.parse(read('release-please-config.json'));
    const extraFiles = config.packages['.']['extra-files'];
    const tracked = extraFiles
      .filter((e) => e.jsonpath === '$.version')
      .map((e) => e.path);
    expect(tracked).toContain('manifest.json');
    expect(tracked).toContain('package.json');
  });

  test('requests no unnecessary (JS-cost) permissions', () => {
    expect(manifest.permissions).toEqual(['declarativeNetRequest']);
    expect(manifest.permissions).not.toContain('tabs');
    expect(manifest.permissions).not.toContain('webRequest');
    expect(manifest.host_permissions).toEqual([
      '*://www.youtube.com/*',
      '*://youtube.com/*',
    ]);
  });

  test('never runs on non-YouTube subdomains', () => {
    // Regression: *://*.youtube.com/* also matched music.youtube.com, where hide.css
    // silently restyled elements the extension was never meant to touch.
    const patterns = [
      ...manifest.host_permissions,
      ...manifest.content_scripts.flatMap((cs) => cs.matches),
    ];
    for (const p of patterns) {
      expect(p).not.toContain('*.youtube.com');
    }
    for (const cs of manifest.content_scripts) {
      expect(cs.matches).toEqual([
        '*://www.youtube.com/*',
        '*://youtube.com/*',
      ]);
    }
  });
});

describe('rules.json (declarative ad/telemetry blocking)', () => {
  test('all rules use the native block action', () => {
    expect(rules.length).toBeGreaterThan(0);
    for (const r of rules) expect(r.action.type).toBe('block');
  });

  test('rule ids are unique positive integers', () => {
    const ids = rules.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(Number.isInteger(id) && id > 0).toBe(true);
  });

  test('blocks the documented ad/tracker and telemetry endpoints', () => {
    const filters = rules.map((r) => r.condition.urlFilter);
    for (const needle of [
      'doubleclick.net',
      'googlesyndication.com',
      'googleadservices.com',
      'google-analytics.com',
      'log_event',
      'feedback',
    ]) {
      expect(filters.some((f) => f.includes(needle))).toBe(true);
    }
  });

  test('every rule is scoped to YouTube, never global', () => {
    // Regression: unscoped rules blocked DoubleClick/GA on every site the user
    // visited, despite the extension advertising itself as YouTube-only.
    for (const r of rules) {
      const scoped = r.condition.initiatorDomains || r.condition.requestDomains;
      expect(Array.isArray(scoped) && scoped.length > 0).toBe(true);
      expect(scoped).toEqual(['www.youtube.com']);
    }
  });

  test('tracker requests are scoped by initiator so only YouTube loses them', () => {
    for (const needle of [
      'doubleclick.net',
      'google-analytics.com',
      'googlesyndication.com',
      'googleadservices.com',
    ]) {
      const rule = rules.find((r) => r.condition.urlFilter.includes(needle));
      // Third-party hostnames cannot be matched by requestDomains, so these must
      // gate on who is asking, not on where the request goes.
      expect(rule.condition.initiatorDomains).toEqual(['www.youtube.com']);
    }
  });

  test('no rule is scoped to a YouTube subdomain other than www', () => {
    // music.youtube.com and m.youtube.com are separate products with their own DOM.
    for (const r of rules) {
      const scoped =
        r.condition.initiatorDomains || r.condition.requestDomains || [];
      expect(
        scoped.some((d) => d.startsWith('music.') || d.startsWith('m.'))
      ).toBe(false);
    }
  });
});

describe('source-check.js self-tests', () => {
  test('tokenizeJs ignores comments, preserves URLs in strings, and handles regex/templates', () => {
    const sample = [
      '// comment mentions setInterval and document.body',
      '/* block comment with :has( and getVideoData */',
      'const u = "https://www.youtube.com/watch?v=1";',
      'const r = /[a/b]+/.test(u) / 2;',
      'const t = `prefix-${foo({ a: 1 })}-suffix`;',
    ].join('\n');
    const tokens = tokenizeJs(sample);
    const ids = tokens.filter((t) => t.type === 'id').map((t) => t.value);
    expect(ids).not.toContain('setInterval');
    expect(ids).not.toContain('getVideoData');
    expect(
      tokens.some(
        (t) =>
          t.type === 'string' && t.value === 'https://www.youtube.com/watch?v=1'
      )
    ).toBe(true);
    expect(
      tokens.some((t) => t.type === 'regex' && t.value === '/[a/b]+/')
    ).toBe(true);
    expect(findCalls(tokens).map((c) => c.callee)).toEqual(['test', 'foo']);
  });

  test('findConditionalExpects and parseCssRules catch structural patterns accurately', () => {
    const condCode = `
      if (foo(a)) expect(a).toBe(1);
      if (b) { const x = 2; expect(x).toBe(2); } else { expect(3).toBe(3); }
      expect(ok).toBe(true);
    `;
    expect(findConditionalExpects(tokenizeJs(condCode)).length).toBe(3);

    const parsed = parseCssRules(`
      /* ignored comment with :has(.foo) */
      @media (min-width: 1px) {
        .a, .b[title="x,y"] { display: none !important; }
      }
      #plain { opacity: 1; }
    `);
    expect(parsed.length).toBe(2);
    expect(parsed[0].atRule).toBe('@media (min-width: 1px)');
    expect(parsed[0].selectors).toEqual(['.a', '.b[title="x,y"]']);
    expect(parsed[0].declarations[0]).toEqual({
      prop: 'display',
      value: 'none',
      important: true,
      rawValue: 'none !important',
    });
    expect(parsed[1].selectors).toEqual(['#plain']);
  });
});

describe('performance guardrails', () => {
  const jsFiles = ['comments.js', 'player.js', 'start.js', 'background.js'];
  const cssRules = parseCssRules(read('hide.css'));

  test('no :has() selectors anywhere in CSS', () => {
    for (const r of cssRules) {
      for (const sel of r.selectors) {
        expect(sel.includes(':has(')).toBe(false);
      }
    }
  });

  test('no setInterval / recursive polling in scripts', () => {
    for (const f of jsFiles) {
      const ids = tokenizeJs(read(f))
        .filter((t) => t.type === 'id')
        .map((t) => t.value);
      expect(ids).not.toContain('setInterval');
    }
  });

  test('never registers document-wide click or keyup handlers for sidebar polling', () => {
    const calls = findCalls(tokenizeJs(read('comments.js'))).filter(
      (c) => c.callee === 'document.addEventListener'
    );
    for (const call of calls) {
      const first = call.args[0]?.[0];
      if (first?.type === 'string') {
        expect(first.value).not.toBe('click');
        expect(first.value).not.toBe('keyup');
      }
    }
  });

  test('blur/shadows are only ever set to none, never enabled', () => {
    const matched = [];
    for (const r of cssRules) {
      for (const d of r.declarations) {
        if (d.prop === 'backdrop-filter' || d.prop === 'box-shadow') {
          matched.push(d);
          expect(d.value).toBe('none');
          expect(d.important).toBe(true);
        }
      }
    }
    expect(matched.length).toBeGreaterThan(0);
  });

  test('ambient canvas is disabled in CSS', () => {
    const ambient = cssRules.find((r) =>
      r.selectors.includes('.ytp-ambient-canvas')
    );
    expect(ambient).toBeDefined();
    expect(hasDecl(ambient, 'display', 'none', { important: true })).toBe(true);
  });

  test('hide.css keeps pure CSS #related suppression without malformed or duplicate declarations', () => {
    const related = cssRules.find((r) => r.selectors.includes('#related'));
    expect(related).toBeDefined();
    expect(hasDecl(related, 'display', 'none', { important: true })).toBe(true);

    // Teaser carousel must be its own rule, never concatenated with description cleanup selectors.
    const teaser = cssRules.find((r) =>
      r.selectors.includes('#teaser-carousel')
    );
    expect(teaser).toBeDefined();
    expect(teaser.selectors).toEqual([
      '#teaser-carousel',
      'yt-video-metadata-carousel-view-model',
    ]);
    expect(hasDecl(teaser, 'display', 'none', { important: true })).toBe(true);

    // No rule should repeat both background-color and background shorthand.
    for (const r of cssRules) {
      const props = r.declarations.map((d) => d.prop);
      expect(
        props.includes('background-color') && props.includes('background')
      ).toBe(false);
    }
  });

  test('extension .ytlite-* rules declare no active CSS transitions', () => {
    const activeTransitions = [];
    for (const r of cssRules) {
      if (!r.selectors.some((s) => s.includes('.ytlite-'))) continue;
      for (const d of r.declarations) {
        if (
          /^transition(?:-duration|-property|-delay|-timing-function)?$/.test(
            d.prop
          ) &&
          d.value !== 'none'
        ) {
          activeTransitions.push({
            selectors: r.selectors,
            prop: d.prop,
            value: d.rawValue,
          });
        }
      }
    }
    expect(activeTransitions).toEqual([]);
  });

  test('the default suite stays browser-free', () => {
    // `bun test` must not launch Chrome. Anything needing a browser lives in bench/.
    const testFiles = fs
      .readdirSync(path.join(ROOT, 'test'))
      .filter((f) => f.endsWith('.test.js') && f !== 'static.test.js');
    expect(testFiles.length).toBeGreaterThan(0);
    for (const f of testFiles) {
      const src = read(path.join('test', f));
      const { imports } = scanModuleSyntax(src);
      expect(imports.some((i) => /(?:^|\/)bench\//.test(i.path))).toBe(false);
      const ids = tokenizeJs(src)
        .filter((t) => t.type === 'id')
        .map((t) => t.value);
      expect(ids).not.toContain('launchPage');
    }
  });
});

describe('playback quality & Audio-Only structural contracts', () => {
  test('player.js never hardcodes any non-144p quality tier string literal', () => {
    // Regression: hardcoded '480'/'large' pinned quality even when Audio-Only was off.
    const strings = tokenizeJs(read('player.js'))
      .filter((t) => t.type === 'string')
      .map((t) => t.value);
    for (const disallowed of ['480', 'large', 'medium', 'hd720', 'hd1080']) {
      expect(strings).not.toContain(disallowed);
    }
    expect(strings).toContain('tiny');
  });

  test('Audio-Only Mode pairs content-visibility: hidden with visibility: hidden on <video>', () => {
    const cssRules = parseCssRules(read('hide.css'));
    const videoBlockRule = cssRules.find((r) =>
      r.selectors.some(
        (s) => s.includes('html.ytlite-video-blocked') && s.includes('video')
      )
    );
    expect(videoBlockRule).toBeDefined();
    expect(
      hasDecl(videoBlockRule, 'content-visibility', 'hidden', {
        important: true,
      })
    ).toBe(true);
    expect(
      hasDecl(videoBlockRule, 'visibility', 'hidden', { important: true })
    ).toBe(true);
  });
});

describe('verification harness integrity (verify-css & blink-parity)', () => {
  test('verify-css.js never awaits unguarded video.play() outside bounded(...)', () => {
    const sources = [read('bench/verify-css.js'), ...CHECKS.map((c) => c.run)];
    let boundedAwaitCount = 0;

    for (const src of sources) {
      const tokens = tokenizeJs(src);
      const calls = findCalls(tokens);
      for (let i = 0; i < tokens.length; i++) {
        if (tokens[i].type !== 'id' || tokens[i].value !== 'await') continue;
        // Direct `await video.play(...)` is forbidden.
        const nextCall = calls.find((c) => c.startIndex === i + 1);
        if (!nextCall) continue;
        if (nextCall.callee === 'video.play') {
          throw new Error(
            'Found unguarded await video.play() in bench/verify-css.js'
          );
        }
        if (nextCall.callee === 'bounded') {
          const argCalls = nextCall.args[0] ? findCalls(nextCall.args[0]) : [];
          if (argCalls.some((c) => c.callee === 'video.play')) {
            boundedAwaitCount++;
          }
        }
      }
    }
    expect(boundedAwaitCount).toBeGreaterThan(0);
  });

  test('CHECKS fail closed on missing elements/APIs and report diagnostics on AudioOnly stall', async () => {
    const commentsNoBtn = await runCheckInVm(
      'interactive: Show comments reveals comments'
    );
    expect(commentsNoBtn.ok).toBe(false);

    const chatNoHide = await runCheckInVm(
      'interactive: Show chat opens collapsed chat',
      ({ doc }) => {
        doc.documentElement.classList.add('ytlite-live');
        const sec = doc.createElement('div');
        sec.id = 'secondary';
        const cf = doc.createElement('ytd-live-chat-frame');
        sec.appendChild(cf);
        doc.body.appendChild(sec);
      }
    );
    expect(chatNoHide.ok).toBe(false);

    const audioMissingEls = await runCheckInVm(
      'interactive: AudioOnly hides video, syncs quality, plays/seeks stall-free, and restores'
    );
    expect(audioMissingEls.ok).toBe(false);

    const audioNoQualityApi = await runCheckInVm(
      'interactive: AudioOnly hides video, syncs quality, plays/seeks stall-free, and restores',
      ({ doc }) => {
        const btn = doc.createElement('button');
        btn.className = 'ytlite-video-toggle-btn';
        const mp = doc.createElement('div');
        mp.id = 'movie_player';
        const video = doc.createElement('video');
        mp.appendChild(video);
        doc.body.appendChild(btn);
        doc.body.appendChild(mp);
      }
    );
    expect(audioNoQualityApi.ok).toBe(false);
    expect(audioNoQualityApi.detail).toContain('quality API');

    // Never-resolving video.play() + stalled playback with .ad-showing settles quickly and reports diagnostics.
    const audioStalledAd = await runCheckInVm(
      'interactive: AudioOnly hides video, syncs quality, plays/seeks stall-free, and restores',
      ({ doc }) => {
        const btn = doc.createElement('button');
        btn.className = 'ytlite-video-toggle-btn';
        const mp = doc.createElement('div');
        mp.id = 'movie_player';
        mp.classList.add('ad-showing');
        mp.setPlaybackQualityRange = () => {};
        mp.mute = () => {};
        mp.playVideo = () => {};
        mp.pauseVideo = () => {};
        const video = doc.createElement('video');
        video.readyState = 2;
        video.networkState = 1;
        video.paused = true;
        video.currentTime = 0;
        video.currentSrc = 'blob:https://www.youtube.com/test';
        video.play = () => new Promise(() => {});
        video.pause = () => {};
        mp.appendChild(video);
        doc.body.appendChild(btn);
        doc.body.appendChild(mp);
      }
    );
    expect(audioStalledAd.ok).toBe(false);
    expect(audioStalledAd.detail).toContain('readyState=2');
    expect(audioStalledAd.detail).toContain('networkState=1');
    expect(audioStalledAd.detail).toContain('paused=true');
    expect(audioStalledAd.detail).toContain(
      'currentSrc="blob:https://www.youtube.com/test"'
    );
    expect(audioStalledAd.detail).toContain('adShowing=true');
    expect(audioStalledAd.detail).toContain('adInterrupting=false');
  });

  test('SPA navigation check fails closed without home logo and passes simulated Watch -> Home -> Watch flow', async () => {
    const missingLogo = await runCheckInVm(
      'interactive: SPA navigation Watch -> Home -> Watch cleans up and re-arms',
      ({ doc }) => {
        const toggle = doc.createElement('button');
        toggle.className = 'ytlite-video-toggle-btn';
        toggle.setAttribute('aria-pressed', 'true');
        doc.documentElement.classList.add('ytlite-video-blocked');
        doc.body.appendChild(toggle);
      }
    );
    expect(missingLogo.ok).toBe(false);
    expect(missingLogo.detail).toContain('logo');

    const spaOk = await runCheckInVm(
      'interactive: SPA navigation Watch -> Home -> Watch cleans up and re-arms',
      ({
        doc,
        location,
        localStorage,
        setStyleResolver,
        setHistoryBack,
        schedule,
      }) => {
        const html = doc.documentElement;
        html.classList.add('ytlite-comments-hide');

        const mp = doc.createElement('div');
        mp.id = 'movie_player';
        mp.pauseVideo = () => {};
        const video = doc.createElement('video');
        video.pause = () => {};
        mp.appendChild(video);

        const toggle = doc.createElement('button');
        toggle.className = 'ytlite-video-toggle-btn';
        toggle.setAttribute('aria-pressed', 'false');
        toggle.addEventListener('click', () => {
          localStorage.setItem('ytlite-block-video', 'true');
          html.classList.add('ytlite-video-blocked');
          toggle.setAttribute('aria-pressed', 'true');
          toggle.classList.add('ytlite-ao');
        });

        const btnWrap = doc.createElement('div');
        btnWrap.className = 'ytlite-button-container';
        const cBtn = doc.createElement('button');
        cBtn.className = 'ytlite-comments-btn';
        cBtn.textContent = 'Show comments';
        btnWrap.appendChild(cBtn);

        const comments = doc.createElement('ytd-comments');
        comments.id = 'comments';

        const logoWrap = doc.createElement('ytd-topbar-logo-renderer');
        const logo = doc.createElement('a');
        logo.id = 'logo';
        logo.setAttribute('href', '/');
        logo.addEventListener('click', () => {
          schedule(() => {
            location.pathname = '/';
            location.search = '';
            location.href = 'https://www.youtube.com/';
            html.classList.remove(
              'ytlite-comments-hide',
              'ytlite-video-blocked'
            );
            btnWrap.remove();
          }, 20);
        });
        logoWrap.appendChild(logo);

        doc.body.appendChild(logoWrap);
        doc.body.appendChild(toggle);
        doc.body.appendChild(mp);
        doc.body.appendChild(btnWrap);
        doc.body.appendChild(comments);

        setStyleResolver((el) => {
          if (el === comments) {
            return {
              display: html.classList.contains('ytlite-comments-hide')
                ? 'none'
                : 'block',
            };
          }
          if (el === mp) return { maxWidth: '854px', maxHeight: '480px' };
          return { display: 'block' };
        });

        setHistoryBack(() => {
          schedule(() => {
            location.pathname = '/watch';
            location.search = '?v=dQw4w9WgXcQ';
            location.href = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
            html.classList.add('ytlite-video-blocked', 'ytlite-comments-hide');
            toggle.setAttribute('aria-pressed', 'true');
            toggle.classList.add('ytlite-ao');
            if (!btnWrap.isConnected) doc.body.appendChild(btnWrap);
          }, 20);
        });
      }
    );
    expect(spaOk.ok).toBe(true);
    expect(spaOk.detail).toContain('onHome=true');
    expect(spaOk.detail).toContain('backWatch=true');
    expect(spaOk.detail).toContain('tokenSame=true');
  });

  test('DOM-shim supports special selectors tested in bench/blink-parity.js', () => {
    // Behavioral proof that test/dom.js evaluates *, *.class, :not(...), >, +, ~.
    const doc = new Document();
    const wrap = doc.createElement('div');
    wrap.id = 'w';
    const a = doc.createElement('span');
    a.className = 'alpha keep';
    const b = doc.createElement('span');
    b.className = 'beta';
    const c = doc.createElement('span');
    c.className = 'gamma';
    const nested = doc.createElement('i');
    nested.className = 'beta';
    a.appendChild(nested);
    wrap.appendChild(a);
    wrap.appendChild(b);
    wrap.appendChild(c);
    doc.body.appendChild(wrap);

    expect(doc.querySelectorAll('*').length).toBeGreaterThanOrEqual(5);
    expect(doc.querySelectorAll('*.beta')).toEqual([nested, b]);
    expect(doc.querySelectorAll('#w > span:not(.beta)')).toEqual([a, c]);
    expect(doc.querySelectorAll('.alpha + .beta')).toEqual([b]);
    expect(doc.querySelectorAll('.alpha ~ span')).toEqual([b, c]);
    expect(matchesSelector(b, '#w > *.beta')).toBe(true);

    // Ensure bench/blink-parity.js exercises all of those selector features against real Blink.
    const tokens = tokenizeJs(read('bench/blink-parity.js'));
    const stringLiterals = tokens
      .filter((t) => t.type === 'string')
      .map((t) => t.value);
    expect(stringLiterals).toContain('*');
    expect(stringLiterals.some((s) => /^\*[.#\[]/.test(s))).toBe(true);
    expect(stringLiterals.some((s) => /:not\([^)]+\)/.test(s))).toBe(true);
    expect(stringLiterals.some((s) => /[^>]+>\s*[^>\s]+/.test(s))).toBe(true);
    expect(stringLiterals.some((s) => /\+\s*[^\s+]/.test(s))).toBe(true);
    expect(stringLiterals.some((s) => /~\s*[^\s~]/.test(s))).toBe(true);
  });

  test('measureForcedReflow probe uses !important and higher specificity than hide.css #primary and cleans up', async () => {
    const doc = new Document();
    const html = doc.documentElement;
    const wf = doc.createElement('ytd-watch-flexy');
    const sec = doc.createElement('div');
    sec.id = 'secondary';
    const below = doc.createElement('div');
    below.id = 'below';
    const primary = doc.createElement('div');
    primary.id = 'primary';
    wf.appendChild(primary);
    wf.appendChild(below);
    wf.appendChild(sec);
    doc.body.appendChild(wf);

    let capturedCss = '';
    const origAppend = doc.head.appendChild.bind(doc.head);
    doc.head.appendChild = (node) => {
      if (node.id === 'ytlite-bench-style') capturedCss = node.textContent;
      return origAppend(node);
    };

    const ctx = vm.createContext({
      document: doc,
      getComputedStyle: () => ({ display: 'block' }),
      performance: { now: () => Date.now() },
    });
    const avgMs = await measureForcedReflow(
      (expr) => vm.runInContext(expr, ctx),
      3
    );
    expect(typeof avgMs).toBe('number');
    expect(html.classList.contains('ytlite-bench-toggle')).toBe(false);
    expect(doc.getElementById('ytlite-bench-style')).toBeNull();

    const probeRules = parseCssRules(capturedCss);
    const pRule = probeRules.find((r) =>
      r.selectors.includes('html.ytlite-bench-toggle #primary')
    );
    const bRule = probeRules.find((r) =>
      r.selectors.includes('html.ytlite-bench-toggle #below')
    );
    expect(pRule).toBeDefined();
    expect(hasDecl(pRule, 'padding-left', '1px', { important: true })).toBe(
      true
    );
    expect(bRule).toBeDefined();
    expect(hasDecl(bRule, 'margin-top', '1px', { important: true })).toBe(true);
  });
});

describe('multi-URL verification support', () => {
  test('resolveVerifyUrls supports positional args, VERIFY_URLS, VERIFY_URL, and default fallback', () => {
    expect(resolveVerifyUrls([], {})).toEqual([DEFAULT_VERIFY_URL]);
    expect(resolveVerifyUrls(['https://www.youtube.com/live/abc'], {})).toEqual(
      ['https://www.youtube.com/live/abc']
    );
    expect(
      resolveVerifyUrls(
        ['https://www.youtube.com/watch?v=1', 'https://www.youtube.com/live/2'],
        { VERIFY_URLS: 'https://ignored', VERIFY_URL: 'https://ignored-single' }
      )
    ).toEqual([
      'https://www.youtube.com/watch?v=1',
      'https://www.youtube.com/live/2',
    ]);
    expect(
      resolveVerifyUrls([], {
        VERIFY_URLS:
          ' https://www.youtube.com/watch?v=1 , , https://www.youtube.com/live/2 ',
        VERIFY_URL: 'https://ignored-single',
      })
    ).toEqual([
      'https://www.youtube.com/watch?v=1',
      'https://www.youtube.com/live/2',
    ]);
    expect(
      resolveVerifyUrls(['', ' -- '], {
        VERIFY_URLS: ' , ',
        VERIFY_URL: ' https://www.youtube.com/watch?v=single ',
      })
    ).toEqual(['https://www.youtube.com/watch?v=single']);
  });

  test('runVerifyDom verifies all URLs sequentially, counts failures, and closes every session', async () => {
    const visited = [];
    let closedCount = 0;
    const fakeLaunch = async () => {
      let currentUrl = '';
      return {
        async goto(url) {
          currentUrl = url;
          visited.push(url);
          if (url.includes('boom')) throw new Error('navigation failed');
        },
        async evaluate() {
          if (currentUrl.includes('drift')) {
            return {
              validity: [
                { s: '#bad', invalid: true, error: 'syntax', count: 0 },
              ],
              structure: [
                {
                  name: 'watch container',
                  selector: 'ytd-watch-flexy',
                  count: 0,
                },
              ],
            };
          }
          return {
            validity: [{ s: '#comments', invalid: false, count: 1 }],
            structure: [
              {
                name: 'watch container',
                selector: 'ytd-watch-flexy',
                count: 1,
              },
            ],
          };
        },
        async close() {
          closedCount++;
        },
      };
    };

    const okRun = await runVerifyDom(
      [
        'https://www.youtube.com/watch?v=ok1',
        'https://www.youtube.com/live/ok2',
      ],
      {
        launch: fakeLaunch,
        waitReady: async () => true,
        sleep: async () => {},
        rmSync: () => {},
        log: () => {},
      }
    );
    expect(okRun.ok).toBe(true);
    expect(okRun.failed).toBe(0);
    expect(okRun.passed).toBe(2);
    expect(visited).toEqual([
      'https://www.youtube.com/watch?v=ok1',
      'https://www.youtube.com/live/ok2',
    ]);
    expect(closedCount).toBe(2);

    visited.length = 0;
    closedCount = 0;
    const mixedRun = await runVerifyDom(
      [
        'https://www.youtube.com/watch?v=drift',
        'https://www.youtube.com/watch?v=boom',
        'https://www.youtube.com/live/good',
      ],
      {
        launch: fakeLaunch,
        waitReady: async () => true,
        sleep: async () => {},
        rmSync: () => {},
        log: () => {},
      }
    );
    expect(mixedRun.ok).toBe(false);
    expect(mixedRun.passed).toBe(1);
    expect(mixedRun.failed).toBe(2);
    expect(visited).toEqual([
      'https://www.youtube.com/watch?v=drift',
      'https://www.youtube.com/watch?v=boom',
      'https://www.youtube.com/live/good',
    ]);
    expect(closedCount).toBe(3);
  });

  test('runVerifyCss verifies all URLs sequentially, counts failures, bounds checks, and clears timers', async () => {
    const visited = [];
    let closedCount = 0;
    const fakeLaunch = async () => {
      let currentUrl = '';
      let checkIdx = 0;
      return {
        async goto(url) {
          currentUrl = url;
          visited.push(url);
          if (url.includes('nav-err')) throw new Error('nav failed');
        },
        async evaluate() {
          const idx = checkIdx++;
          if (currentUrl.includes('broken') && idx === 0) {
            return { ok: false, detail: 'comments visible' };
          }
          if (currentUrl.includes('hang') && idx === 0) {
            return new Promise(() => {});
          }
          return { ok: true, detail: 'ok' };
        },
        async close() {
          closedCount++;
        },
      };
    };

    const activeTimers = new Set();
    const origSetTimeout = globalThis.setTimeout;
    const origClearTimeout = globalThis.clearTimeout;
    globalThis.setTimeout = (...args) => {
      const id = origSetTimeout(...args);
      activeTimers.add(id);
      return id;
    };
    globalThis.clearTimeout = (id) => {
      activeTimers.delete(id);
      return origClearTimeout(id);
    };

    try {
      const okRun = await runVerifyCss(
        [
          'https://www.youtube.com/watch?v=v1',
          'https://www.youtube.com/live/l1',
        ],
        {
          launch: fakeLaunch,
          waitReady: async () => true,
          sleep: async () => {},
          rmSync: () => {},
          log: () => {},
          checkTimeoutMs: 50,
        }
      );
      expect(okRun.ok).toBe(true);
      expect(okRun.passed).toBe(2);
      expect(okRun.failed).toBe(0);
      expect(closedCount).toBe(2);
      expect(activeTimers.size).toBe(0);

      visited.length = 0;
      closedCount = 0;
      const failRun = await runVerifyCss(
        [
          'https://www.youtube.com/watch?v=broken',
          'https://www.youtube.com/watch?v=nav-err',
          'https://www.youtube.com/live/hang',
          'https://www.youtube.com/live/good',
        ],
        {
          launch: fakeLaunch,
          waitReady: async () => true,
          sleep: async () => {},
          rmSync: () => {},
          log: () => {},
          checkTimeoutMs: 25,
        }
      );
      expect(failRun.ok).toBe(false);
      expect(failRun.passed).toBe(1);
      expect(failRun.failed).toBe(3);
      expect(visited).toEqual([
        'https://www.youtube.com/watch?v=broken',
        'https://www.youtube.com/watch?v=nav-err',
        'https://www.youtube.com/live/hang',
        'https://www.youtube.com/live/good',
      ]);
      expect(closedCount).toBe(4);
      expect(activeTimers.size).toBe(0);
    } finally {
      globalThis.setTimeout = origSetTimeout;
      globalThis.clearTimeout = origClearTimeout;
    }
  });
});

describe('zero-dependency extension core', () => {
  test('package.json declares no runtime dependencies', () => {
    const pkg = JSON.parse(read('package.json'));
    const deps = Object.keys(pkg.dependencies || {});
    expect(deps).toEqual([]);
  });

  test('runtime extension scripts contain no module imports, exports, or require calls', () => {
    const runtimeFiles = [
      manifest.background.service_worker,
      ...manifest.content_scripts.flatMap((cs) => cs.js || []),
    ];
    expect(runtimeFiles.length).toBeGreaterThan(0);
    for (const file of runtimeFiles) {
      const src = read(file);
      const { imports, exports } = scanModuleSyntax(src);
      expect(imports).toEqual([]);
      expect(exports).toEqual([]);
      const reqCalls = findCalls(tokenizeJs(src)).filter(
        (c) => c.callee === 'require'
      );
      expect(reqCalls).toEqual([]);
    }
  });
});

describe('world boundaries and dual-world bridge contract', () => {
  test('only player.js runs in the MAIN world', () => {
    const mainScripts = manifest.content_scripts
      .filter((cs) => cs.world === 'MAIN')
      .flatMap((cs) => cs.js || []);
    expect(mainScripts).toEqual(['player.js']);
  });

  test('all ISOLATED-world scripts avoid MAIN-world expandos and bootstrap globals', () => {
    const isolatedFiles = manifest.content_scripts
      .filter((cs) => cs.world !== 'MAIN')
      .flatMap((cs) => cs.js || []);
    expect(isolatedFiles.length).toBeGreaterThan(0);

    const forbidden = new Set([
      'getVideoData',
      'setCollapsedState',
      'onShowHideChat',
      'setPlaybackQuality',
      'setPlaybackQualityRange',
      'getPlaybackQuality',
      'getPreferredQuality',
      'getUserPlaybackQualityPreference',
      'ytInitialPlayerResponse',
      'ytInitialData',
    ]);
    for (const file of isolatedFiles) {
      const tokens = tokenizeJs(read(file));
      for (const tok of tokens) {
        if (tok.type === 'id' || tok.type === 'string') {
          expect(forbidden.has(tok.value)).toBe(false);
        }
      }
    }
  });

  test('cross-world ytlite-* CustomEvents omit detail payloads and pair listeners across worlds', () => {
    const inspectWorldEvents = (file) => {
      const calls = findCalls(tokenizeJs(read(file)));
      const dispatches = calls
        .filter(
          (c) =>
            c.isNew &&
            c.callee === 'CustomEvent' &&
            c.args[0]?.[0]?.type === 'string' &&
            c.args[0][0].value.startsWith('ytlite-')
        )
        .map((c) => ({ name: c.args[0][0].value, argCount: c.args.length }));
      const listeners = new Set(
        calls
          .filter(
            (c) =>
              c.method === 'addEventListener' &&
              c.args[0]?.[0]?.type === 'string' &&
              c.args[0][0].value.startsWith('ytlite-')
          )
          .map((c) => c.args[0][0].value)
      );
      return { dispatches, listeners };
    };

    const comments = inspectWorldEvents('comments.js');
    const player = inspectWorldEvents('player.js');

    expect(comments.dispatches.length).toBeGreaterThan(0);
    expect(player.dispatches.length).toBeGreaterThan(0);

    for (const ev of [...comments.dispatches, ...player.dispatches]) {
      expect(ev.argCount).toBe(1);
    }
    for (const ev of comments.dispatches) {
      expect(player.listeners.has(ev.name)).toBe(true);
    }
    for (const ev of player.dispatches) {
      expect(comments.listeners.has(ev.name)).toBe(true);
    }
  });

  test('published data-ytlite-* attributes stay symmetric between player.js and comments.js', () => {
    const playerCalls = findCalls(tokenizeJs(read('player.js')));
    const commentsStrings = new Set(
      tokenizeJs(read('comments.js'))
        .filter((t) => t.type === 'string')
        .map((t) => t.value)
    );

    for (const attr of [
      'data-ytlite-live',
      'data-ytlite-video',
      'data-ytlite-replay',
    ]) {
      expect(
        playerCalls.some(
          (c) =>
            c.method === 'setAttribute' &&
            c.args[0]?.[0]?.type === 'string' &&
            c.args[0][0].value === attr
        )
      ).toBe(true);
      expect(
        playerCalls.some(
          (c) =>
            c.method === 'removeAttribute' &&
            c.args[0]?.[0]?.type === 'string' &&
            c.args[0][0].value === attr
        )
      ).toBe(true);
      expect(commentsStrings.has(attr)).toBe(true);
    }
  });

  test('shared Audio-Only localStorage keys stay aligned across scripts', () => {
    const hasStr = (file, val) =>
      tokenizeJs(read(file)).some(
        (t) => t.type === 'string' && t.value === val
      );
    expect(hasStr('start.js', 'ytlite-block-video')).toBe(true);
    expect(hasStr('comments.js', 'ytlite-block-video')).toBe(true);
    expect(hasStr('player.js', 'ytlite-block-video')).toBe(true);
    expect(hasStr('player.js', 'ytlite-prev-quality')).toBe(true);
  });
});

describe('zero-stall Audio-Only suppression contract', () => {
  test('rules.json never blocks media segments or googlevideo streams', () => {
    for (const r of rules) {
      const urlFilter = r.condition.urlFilter || '';
      expect(urlFilter.includes('videoplayback')).toBe(false);
      expect(urlFilter.includes('googlevideo')).toBe(false);
      expect(r.condition.resourceTypes || []).not.toContain('media');
    }
  });

  test('runtime scripts never hook MediaSource or SourceBuffer.appendBuffer', () => {
    const forbidden = new Set(['MediaSource', 'SourceBuffer', 'appendBuffer']);
    for (const file of [
      'start.js',
      'player.js',
      'comments.js',
      'background.js',
    ]) {
      for (const tok of tokenizeJs(read(file))) {
        if (tok.type === 'id') expect(forbidden.has(tok.value)).toBe(false);
      }
    }
  });
});

describe('strict MutationObserver scoping', () => {
  test('all .observe() calls stay tightly scoped off document.body and #primary-inner subtrees', () => {
    let sawNonSubtreeCommentsObserver = false;

    for (const file of [
      'start.js',
      'player.js',
      'comments.js',
      'background.js',
    ]) {
      const tokens = tokenizeJs(read(file));
      const observeCalls = findCalls(tokens).filter(
        (c) => c.method === 'observe'
      );

      for (const call of observeCalls) {
        const targetToks = call.args[0] || [];
        const optToks = call.args[1] || [];

        expect(tokensEqualIds(targetToks, ['document', 'body'])).toBe(false);

        if (tokensEqualIds(targetToks, ['document', 'documentElement'])) {
          expect(hasBooleanSubtreeTrue(optToks)).toBe(false);
        }

        if (file === 'comments.js' && hasBooleanSubtreeFalse(optToks)) {
          sawNonSubtreeCommentsObserver = true;
        }

        if (hasBooleanSubtreeTrue(optToks)) {
          const fnToks = enclosingFunctionTokens(tokens, call.startIndex);
          expect(fnToks).not.toBeNull();
          expect(
            fnToks.some(
              (t) => t.type === 'string' && t.value === '#primary-inner'
            )
          ).toBe(false);
          for (let i = 0; i + 2 < fnToks.length; i++) {
            const isDocBody =
              fnToks[i].type === 'id' &&
              fnToks[i].value === 'document' &&
              fnToks[i + 1].type === 'punct' &&
              (fnToks[i + 1].value === '.' || fnToks[i + 1].value === '?.') &&
              fnToks[i + 2].type === 'id' &&
              fnToks[i + 2].value === 'body';
            expect(isDocBody).toBe(false);
          }
        }
      }
    }

    expect(sawNonSubtreeCommentsObserver).toBe(true);
  });
});

describe('UI and layout CSS contracts', () => {
  const cssRules = parseCssRules(read('hide.css'));

  test('clamps watch player to 854x480 16:9 and centers watch columns', () => {
    const columns = cssRules.find((r) =>
      r.selectors.includes('ytd-watch-flexy:not([fullscreen]) #columns')
    );
    expect(columns).toBeDefined();
    expect(
      hasDecl(columns, 'justify-content', 'center', { important: true })
    ).toBe(true);

    const clamp = cssRules.find((r) =>
      r.selectors.includes(
        'ytd-watch-flexy:not([fullscreen]):not([theater]) #movie_player'
      )
    );
    expect(clamp).toBeDefined();
    expect(hasDecl(clamp, 'max-width', '854px', { important: true })).toBe(
      true
    );
    expect(hasDecl(clamp, 'max-height', '480px', { important: true })).toBe(
      true
    );

    const ratio = cssRules.find(
      (r) =>
        r.selectors.includes(
          'ytd-watch-flexy:not([fullscreen]):not([theater]) #player-container-outer'
        ) && r.declarations.some((d) => d.prop === 'aspect-ratio')
    );
    expect(ratio).toBeDefined();
    expect(hasDecl(ratio, 'aspect-ratio', '16 / 9', { important: true })).toBe(
      true
    );
  });

  test('collapses #secondary by default and reveals it only when active or expanded', () => {
    const hiddenRule = cssRules.find(
      (r) =>
        r.selectors.includes('ytd-watch-flexy #secondary') &&
        r.selectors.includes('ytd-watch-grid #secondary')
    );
    expect(hiddenRule).toBeDefined();
    expect(hasDecl(hiddenRule, 'display', 'none', { important: true })).toBe(
      true
    );

    const revealRule = cssRules.find(
      (r) =>
        r.selectors.includes(
          'html.ytlite-sidebar-active ytd-watch-flexy:not([fullscreen]) #secondary'
        ) &&
        r.selectors.includes(
          'ytd-watch-flexy:not([fullscreen])[panels-expanded] #secondary'
        )
    );
    expect(revealRule).toBeDefined();
    expect(hasDecl(revealRule, 'display', 'block', { important: true })).toBe(
      true
    );
  });

  test('description cleanup targets clutter under structured description and never hides creator text', () => {
    const descRule = cssRules.find((r) =>
      r.selectors.some((s) =>
        s.startsWith('ytd-structured-description-content-renderer ')
      )
    );
    expect(descRule).toBeDefined();
    expect(hasDecl(descRule, 'display', 'none', { important: true })).toBe(
      true
    );

    for (const clutter of [
      'ytd-video-description-transcript-section-renderer',
      'ytd-video-description-infocards-section-renderer',
      'ytd-video-description-music-section-renderer',
      '#footer-section',
    ]) {
      expect(
        descRule.selectors.includes(
          `ytd-structured-description-content-renderer ${clutter}`
        )
      ).toBe(true);
    }

    for (const creatorSel of [
      '#description-inline-expander',
      'ytd-text-inline-expander',
      '#attributed-snippet-text',
    ]) {
      for (const r of cssRules) {
        expect(r.selectors.some((s) => s.includes(creatorSel))).toBe(false);
      }
    }
  });
});

describe('test, verification, and git-hook integrity', () => {
  test('unit tests contain no silent conditional expect() assertions', () => {
    const testFiles = fs
      .readdirSync(path.join(ROOT, 'test'))
      .filter((f) => f.endsWith('.test.js') && f !== 'static.test.js');
    for (const file of testFiles) {
      const tokens = tokenizeJs(read(path.join('test', file)));
      expect(findConditionalExpects(tokens)).toEqual([]);
    }
  });

  test('verification scripts never mask catch blocks with ok: true', () => {
    const sources = [
      read('bench/verify-css.js'),
      read('bench/verify-dom.js'),
      ...CHECKS.map((c) => c.run),
    ];
    for (const src of sources) {
      const tokens = tokenizeJs(src);
      expect(findCatchOkTrueReturns(tokens)).toEqual([]);
    }
  });

  test('comments.js uses explicit options objects instead of boolean init(true)/init(false)', () => {
    const calls = findCalls(tokenizeJs(read('comments.js')));
    for (const call of calls) {
      if (call.callee !== 'init' && call.callee !== 'initVideoToggle') continue;
      for (const arg of call.args) {
        const isBoolLiteral =
          arg.length === 1 &&
          arg[0].type === 'id' &&
          (arg[0].value === 'true' || arg[0].value === 'false');
        expect(isBoolLiteral).toBe(false);
      }
    }
  });

  test('git hooks enforce formatting, tests, and Conventional Commits', () => {
    const preCommit = read('.githooks/pre-commit');
    const commitMsg = read('.githooks/commit-msg');
    expect(preCommit).toContain('bun fmt');
    expect(preCommit).toContain('bun run test');
    expect(commitMsg).toContain('feat|fix|perf|chore|docs|test|refactor');
    expect(
      fs.statSync(path.join(ROOT, '.githooks/pre-commit')).mode & 0o111
    ).toBeGreaterThan(0);
    expect(
      fs.statSync(path.join(ROOT, '.githooks/commit-msg')).mode & 0o111
    ).toBeGreaterThan(0);
  });
});
