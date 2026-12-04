import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..'
);

const MATCH_ATTR =
  /\[([\w-]+)(?:([*^$~|]?=)(?:"([^"]*)"|'([^']*)'|([^\]\s]+)))?\]/;
const DYNAMIC_PSEUDO = /:(?:hover|active|focus-visible|focus|visited)\b/;
const RAW_NODE = Symbol.for('ytlite.raw');
const unwrapNode = (n) => (n && typeof n === 'object' && n[RAW_NODE]) || n;
const isComb = (t) => t === ' ' || t === '>' || t === '+' || t === '~';

class ClassList {
  constructor(node) {
    this.node = node;
  }
  _sync() {
    this.node._class = [...this.node._classSet].join(' ');
    this.node.attributes.set('class', this.node._class);
  }
  add(...names) {
    let changed = false;
    for (const n of names) {
      if (n && !this.node._classSet.has(n)) {
        this.node._classSet.add(n);
        changed = true;
      }
    }
    if (changed) this._sync();
  }
  remove(...names) {
    let changed = false;
    for (const n of names) {
      if (this.node._classSet.delete(n)) changed = true;
    }
    if (changed) this._sync();
  }
  contains(name) {
    return this.node._classSet.has(name);
  }
  values() {
    return [...this.node._classSet];
  }
  [Symbol.iterator]() {
    return this.node._classSet[Symbol.iterator]();
  }
  toString() {
    return this.node._class;
  }
  toggle(name, force) {
    const on =
      force === undefined ? !this.node._classSet.has(name) : Boolean(force);
    if (on) this.node._classSet.add(name);
    else this.node._classSet.delete(name);
    this._sync();
    return on;
  }
}

class EventTargetBase {
  constructor() {
    this._listeners = new Map();
  }
  addEventListener(type, fn, opts) {
    if (typeof fn !== 'function') return;
    let arr = this._listeners.get(type);
    if (!arr) {
      arr = [];
      this._listeners.set(type, arr);
    }
    const options = typeof opts === 'boolean' ? { capture: opts } : opts || {};
    arr.push({
      fn,
      capture: Boolean(options.capture),
      once: Boolean(options.once),
      passive: Boolean(options.passive),
    });
  }
  removeEventListener(type, fn, opts) {
    const arr = this._listeners.get(type);
    if (!arr) return;
    const capture =
      typeof opts === 'boolean' ? opts : Boolean(opts && opts.capture);
    const i = arr.findIndex((l) => l.fn === fn && l.capture === capture);
    if (i >= 0) arr.splice(i, 1);
  }
  _emit(event, capture) {
    const arr = this._listeners.get(event.type);
    if (!arr || arr.length === 0) return;
    for (const listener of arr.slice()) {
      if (listener.capture !== capture) continue;
      if (listener.once) {
        const live = this._listeners.get(event.type);
        const idx = live.indexOf(listener);
        if (idx >= 0) live.splice(idx, 1);
      }
      listener.fn(event);
      if (event._immediateStopped) return;
    }
  }
  dispatchEvent(event) {
    event.target = this;
    event._stopped = false;
    event._immediateStopped = false;
    const chain = [];
    let node = this;
    while (node) {
      chain.push(node);
      node = node.parentElement || node._parentTarget || null;
    }
    for (let i = chain.length - 1; i >= 0; i--) {
      chain[i]._emit(event, true);
      if (event._stopped) return !event.defaultPrevented;
    }
    chain[0]._emit(event, false);
    if (event._stopped) return !event.defaultPrevented;
    if (event.bubbles) {
      for (let i = 1; i < chain.length; i++) {
        chain[i]._emit(event, false);
        if (event._stopped) return !event.defaultPrevented;
      }
      const wins =
        this.ownerDocument?._windows ||
        this._windows ||
        (globalThis.__window ? [globalThis.__window] : []);
      for (const w of wins) {
        w._emit(event, false);
        if (event._stopped) return !event.defaultPrevented;
      }
    }
    return !event.defaultPrevented;
  }
}

let nodeSeq = 0;

class Node extends EventTargetBase {
  constructor(tagName, ownerDocument) {
    super();
    this.tagName = String(tagName).toUpperCase();
    this.ownerDocument = ownerDocument;
    this.children = [];
    this.parentElement = null;
    this.attributes = new Map();
    this._class = '';
    this._classSet = new Set();
    this._classList = null;
    this._text = '';
    this._uid = ++nodeSeq;
  }
  get id() {
    return this.attributes.get('id') || '';
  }
  set id(v) {
    this.setAttribute('id', v);
  }
  get hidden() {
    return this.hasAttribute('hidden');
  }
  set hidden(v) {
    if (v) this.setAttribute('hidden', '');
    else this.removeAttribute('hidden');
  }
  get className() {
    return this._class;
  }
  set className(v) {
    const str = String(v);
    this._setClassStr(str);
    this.attributes.set('class', str);
  }
  get classList() {
    return (this._classList ??= new ClassList(this));
  }
  _setClassStr(str) {
    this._class = str;
    this._classSet.clear();
    if (!str) return;
    for (const part of str.split(/\s+/)) {
      if (part) this._classSet.add(part);
    }
  }
  get isConnected() {
    let n = this;
    while (n) {
      if (n === this.ownerDocument) return true;
      n = n.parentElement;
    }
    return false;
  }
  get nextSibling() {
    if (!this.parentElement) return null;
    const sibs = this.parentElement.children;
    const i = sibs.indexOf(this);
    return i >= 0 && i + 1 < sibs.length ? sibs[i + 1] : null;
  }
  get previousElementSibling() {
    if (!this.parentElement) return null;
    const sibs = this.parentElement.children;
    const i = sibs.indexOf(this);
    return i > 0 ? sibs[i - 1] : null;
  }
  get textContent() {
    if (this.children.length === 0) return this._text;
    let out = this._text;
    for (let i = 0; i < this.children.length; i++) {
      out += this.children[i].textContent;
    }
    return out;
  }
  set textContent(v) {
    this._text = String(v);
    for (let i = 0; i < this.children.length; i++) {
      this.children[i].parentElement = null;
    }
    this.children = [];
  }
  get innerText() {
    return this.textContent;
  }
  set innerText(v) {
    this.textContent = v;
  }

  setAttribute(name, value) {
    const str = String(value);
    if (name === 'id') {
      const prev = this.attributes.get('id') || null;
      this.attributes.set('id', str);
      this.ownerDocument?._reindexId(this, prev, str);
      return;
    }
    this.attributes.set(name, str);
    if (name === 'class') this._setClassStr(str);
  }
  getAttribute(name) {
    return this.attributes.has(name) ? this.attributes.get(name) : null;
  }
  hasAttribute(name) {
    return this.attributes.has(name);
  }
  removeAttribute(name) {
    if (name === 'id') {
      const prev = this.attributes.get('id') || null;
      this.attributes.delete('id');
      this.ownerDocument?._reindexId(this, prev, null);
      return;
    }
    this.attributes.delete(name);
    if (name === 'class') {
      this._class = '';
      this._classSet.clear();
    }
  }
  matches(selector) {
    return matchesSelector(this, selector);
  }
  closest(selector) {
    const compiled = compileSelector(selector);
    let n = this;
    while (n && n.tagName) {
      if (matchCompiled(n, compiled)) return n;
      n = n.parentElement;
    }
    return null;
  }
  appendChild(child) {
    const c = unwrapNode(child);
    if (c.parentElement) c.parentElement._detach(c);
    c.parentElement = this;
    this.children.push(c);
    return child;
  }
  insertBefore(child, ref) {
    const c = unwrapNode(child);
    const r = unwrapNode(ref);
    if (!r) return this.appendChild(child);
    if (c.parentElement) c.parentElement._detach(c);
    const i = this.children.indexOf(r);
    c.parentElement = this;
    if (i < 0) this.children.push(c);
    else this.children.splice(i, 0, c);
    return child;
  }
  prepend(child) {
    return this.insertBefore(child, this.children[0] || null);
  }
  removeChild(child) {
    this._detach(unwrapNode(child));
    return child;
  }
  _detach(child) {
    const i = this.children.indexOf(child);
    if (i >= 0) this.children.splice(i, 1);
    child.parentElement = null;
  }
  remove() {
    if (this.parentElement) this.parentElement._detach(this);
  }
  click() {
    this.dispatchEvent(new Event('click', { bubbles: true, cancelable: true }));
  }
  scrollIntoView() {}
  getBoundingClientRect() {
    return { top: 0, left: 0, width: 0, height: 0, bottom: 0, right: 0 };
  }
  _descendants(out = []) {
    for (let i = 0; i < this.children.length; i++) {
      const c = this.children[i];
      out.push(c);
      if (c.children.length > 0) c._descendants(out);
    }
    return out;
  }
  querySelectorAll(sel) {
    return queryAll(this, sel, false);
  }
  querySelector(sel) {
    if (this.querySelectorAll !== Node.prototype.querySelectorAll) {
      return this.querySelectorAll(sel)[0] || null;
    }
    return queryFirst(this, sel, false);
  }
}

class Document extends EventTargetBase {
  constructor() {
    super();
    this._idIndex = new Map();
    this.documentElement = new Node('html', this);
    this.documentElement.parentElement = this;
    this.head = new Node('head', this);
    this.body = new Node('body', this);
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
    this.readyState = 'complete';
  }
  _reindexId(node, prevId, nextId) {
    if (prevId && prevId !== nextId) {
      const prevSet = this._idIndex.get(prevId);
      if (prevSet) {
        prevSet.delete(node);
        if (prevSet.size === 0) this._idIndex.delete(prevId);
      }
    }
    if (nextId) {
      let nextSet = this._idIndex.get(nextId);
      if (!nextSet) {
        nextSet = new Set();
        this._idIndex.set(nextId, nextSet);
      }
      nextSet.add(node);
    }
  }
  createElement(tag) {
    return new Node(tag, this);
  }
  getElementById(id) {
    if (!id) return null;
    const set = this._idIndex.get(String(id));
    if (!set || set.size === 0) return null;
    if (set.size === 1) {
      const sole = set.values().next().value;
      return sole.isConnected ? sole : null;
    }
    return findFirstNode(this.documentElement, (n) => n.id === id);
  }
  _all() {
    return [this.documentElement, ...this.documentElement._descendants()];
  }
  querySelectorAll(sel) {
    return queryAll(this.documentElement, sel, true);
  }
  querySelector(sel) {
    if (this.querySelectorAll !== Document.prototype.querySelectorAll) {
      return this.querySelectorAll(sel)[0] || null;
    }
    return queryFirst(this.documentElement, sel, true);
  }
  get elements() {
    return this._all();
  }
}

function findFirstNode(node, pred) {
  if (pred(node)) return node;
  for (let i = 0; i < node.children.length; i++) {
    const hit = findFirstNode(node.children[i], pred);
    if (hit) return hit;
  }
  return null;
}

function extractNots(sel) {
  const nots = [];
  let out = '';
  let i = 0;
  while (i < sel.length) {
    if (sel.startsWith(':not(', i)) {
      let depth = 1;
      let j = i + 5;
      let quote = null;
      while (j < sel.length && depth > 0) {
        const ch = sel[j];
        if (quote) {
          if (ch === quote && sel[j - 1] !== '\\') quote = null;
        } else if (ch === '"' || ch === "'") {
          quote = ch;
        } else if (ch === '(') {
          depth++;
        } else if (ch === ')') {
          depth--;
        }
        j++;
      }
      if (depth === 0) {
        nots.push(sel.slice(i + 5, j - 1));
        i = j;
        continue;
      }
    }
    out += sel[i++];
  }
  return { rest: out, nots };
}

function parseCompound(sel) {
  const { rest, nots } = extractNots(sel.trim());
  const spec = {
    tag: null,
    id: null,
    classes: [],
    attrs: [],
    notSpecs: nots.map(compileSelector),
    neverMatches: false,
  };
  let s = rest;
  if (DYNAMIC_PSEUDO.test(s)) {
    spec.neverMatches = true;
    return spec;
  }
  let attrMatch;
  while ((attrMatch = s.match(MATCH_ATTR))) {
    const val = attrMatch[3] ?? attrMatch[4] ?? attrMatch[5];
    spec.attrs.push({
      name: attrMatch[1],
      op: attrMatch[2] || null,
      value: val,
    });
    s = s.replace(MATCH_ATTR, '');
  }
  if (s.startsWith('*')) s = s.slice(1);
  const tagMatch = s.match(/^([a-zA-Z][\w-]*)/);
  if (tagMatch) {
    spec.tag = tagMatch[1].toUpperCase();
    s = s.slice(tagMatch[1].length);
  }
  const idMatch = s.match(/#([\w-]+)/);
  if (idMatch) {
    spec.id = idMatch[1];
    s = s.replace(idMatch[0], '');
  }
  const classRe = /\.([\w-]+)/g;
  let m;
  while ((m = classRe.exec(s))) spec.classes.push(m[1]);
  return spec;
}

function matchSpec(node, spec) {
  if (spec.neverMatches) return false;
  if (spec.tag && node.tagName !== spec.tag) return false;
  if (spec.id && node.id !== spec.id) return false;
  for (let i = 0; i < spec.classes.length; i++) {
    if (!node._classSet.has(spec.classes[i])) return false;
  }
  for (let i = 0; i < spec.attrs.length; i++) {
    const a = spec.attrs[i];
    if (!node.hasAttribute(a.name)) return false;
    if (a.op) {
      const actual = String(node.getAttribute(a.name));
      if (a.op === '=' && actual !== a.value) return false;
      if (a.op === '*=' && !actual.includes(a.value)) return false;
      if (a.op === '^=' && !actual.startsWith(a.value)) return false;
      if (a.op === '$=' && !actual.endsWith(a.value)) return false;
    }
  }
  for (let i = 0; i < spec.notSpecs.length; i++) {
    if (matchCompiled(node, spec.notSpecs[i])) return false;
  }
  return true;
}

function splitTop(sel) {
  const parts = [];
  let paren = 0;
  let bracket = 0;
  let quote = null;
  let cur = '';
  for (let i = 0; i < sel.length; i++) {
    const ch = sel[i];
    if (quote) {
      if (ch === quote && sel[i - 1] !== '\\') quote = null;
      cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === '(') paren++;
    else if (ch === ')' && paren > 0) paren--;
    else if (ch === '[') bracket++;
    else if (ch === ']' && bracket > 0) bracket--;
    if (ch === ',' && paren === 0 && bracket === 0) {
      parts.push(cur);
      cur = '';
    } else cur += ch;
  }
  parts.push(cur);
  return parts.map((p) => p.trim()).filter(Boolean);
}

function tokenizeComplex(group) {
  const tokens = [];
  let paren = 0;
  let bracket = 0;
  let quote = null;
  let cur = '';
  let pendingSpace = false;
  for (let i = 0; i < group.length; i++) {
    const ch = group[i];
    if (quote) {
      if (ch === quote && group[i - 1] !== '\\') quote = null;
      cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      if (
        pendingSpace &&
        cur === '' &&
        tokens.length &&
        !isComb(tokens[tokens.length - 1])
      ) {
        tokens.push(' ');
      }
      pendingSpace = false;
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === '(') paren++;
    else if (ch === ')' && paren > 0) paren--;
    else if (ch === '[') bracket++;
    else if (ch === ']' && bracket > 0) bracket--;

    if (paren === 0 && bracket === 0) {
      if (/\s/.test(ch)) {
        if (cur) {
          tokens.push(cur);
          cur = '';
        }
        pendingSpace = true;
        continue;
      }
      if (ch === '>' || ch === '+' || ch === '~') {
        if (cur) {
          tokens.push(cur);
          cur = '';
        }
        if (tokens.length === 0 || isComb(tokens[tokens.length - 1]))
          return null;
        tokens.push(ch);
        pendingSpace = false;
        continue;
      }
    }
    if (
      pendingSpace &&
      cur === '' &&
      tokens.length &&
      !isComb(tokens[tokens.length - 1])
    ) {
      tokens.push(' ');
    }
    pendingSpace = false;
    cur += ch;
  }
  if (cur) tokens.push(cur);
  if (tokens.length === 0 || isComb(tokens[tokens.length - 1])) return null;
  return tokens.map((t, idx) => (idx % 2 === 0 ? parseCompound(t) : t));
}

const selectorCache = new Map();

function compileSelector(selector) {
  let compiled = selectorCache.get(selector);
  if (compiled) return compiled;
  compiled = [];
  for (const group of splitTop(selector)) {
    const tokens = tokenizeComplex(group);
    if (tokens) compiled.push(tokens);
  }
  selectorCache.set(selector, compiled);
  return compiled;
}

function matchAt(node, tokens, idx) {
  if (!node || !node.tagName) return false;
  if (!matchSpec(node, tokens[idx])) return false;
  if (idx === 0) return true;
  const comb = tokens[idx - 1];
  const prev = idx - 2;
  if (comb === '>') return matchAt(node.parentElement, tokens, prev);
  if (comb === '+') return matchAt(node.previousElementSibling, tokens, prev);
  if (comb === '~') {
    let s = node.previousElementSibling;
    while (s) {
      if (matchAt(s, tokens, prev)) return true;
      s = s.previousElementSibling;
    }
    return false;
  }
  let p = node.parentElement;
  while (p && p.tagName) {
    if (matchAt(p, tokens, prev)) return true;
    p = p.parentElement;
  }
  return false;
}

function matchCompiled(node, compiled) {
  for (let i = 0; i < compiled.length; i++) {
    const tokens = compiled[i];
    if (matchAt(node, tokens, tokens.length - 1)) return true;
  }
  return false;
}

function matchesSelector(node, selector) {
  return matchCompiled(node, compileSelector(selector));
}

function collectMatches(node, compiled, includeSelf, out) {
  if (includeSelf && matchCompiled(node, compiled)) out.push(node);
  const children = node.children;
  for (let i = 0; i < children.length; i++) {
    collectMatches(children[i], compiled, true, out);
  }
  return out;
}

function isDescendantOf(node, ancestor, includeSelf) {
  let cur = includeSelf ? node : node.parentElement;
  while (cur) {
    if (cur === ancestor) return true;
    cur = cur.parentElement;
  }
  return false;
}

function queryAll(root, selector, includeSelf) {
  const compiled = compileSelector(selector);
  if (compiled.length === 0) return [];
  if (compiled.length === 1 && root.ownerDocument) {
    const tokens = compiled[0];
    const last = tokens[tokens.length - 1];
    if (last.neverMatches) return [];

    if (last.id) {
      const set = root.ownerDocument._idIndex.get(last.id);
      if (!set || set.size === 0) return [];
      if (set.size === 1) {
        const sole = set.values().next().value;
        return isDescendantOf(sole, root, includeSelf) &&
          matchAt(sole, tokens, tokens.length - 1)
          ? [sole]
          : [];
      }
    }

    if (tokens.length >= 3) {
      for (let idx = tokens.length - 3; idx >= 0; idx -= 2) {
        const spec = tokens[idx];
        const comb = tokens[idx + 1];
        if (!spec.id || (comb !== '>' && comb !== ' ')) continue;
        const set = root.ownerDocument._idIndex.get(spec.id);
        if (!set || set.size === 0) return [];
        if (set.size === 1) {
          const anchor = set.values().next().value;
          if (idx === tokens.length - 3 && comb === '>') {
            const out = [];
            for (let i = 0; i < anchor.children.length; i++) {
              const c = anchor.children[i];
              if (
                isDescendantOf(c, root, includeSelf) &&
                matchAt(c, tokens, tokens.length - 1)
              ) {
                out.push(c);
              }
            }
            return out;
          }
          if (isDescendantOf(anchor, root, true)) {
            return collectMatches(anchor, compiled, false, []);
          }
        }
        break;
      }
    }
  }
  return collectMatches(root, compiled, includeSelf, []);
}

function queryFirst(root, selector, includeSelf) {
  const compiled = compileSelector(selector);
  if (compiled.length === 0) return null;
  if (
    includeSelf &&
    compiled.length === 1 &&
    compiled[0].length === 1 &&
    compiled[0][0].id &&
    !compiled[0][0].neverMatches &&
    root.ownerDocument
  ) {
    const set = root.ownerDocument._idIndex.get(compiled[0][0].id);
    if (!set || set.size === 0) return null;
    if (set.size === 1) {
      const sole = set.values().next().value;
      return sole.isConnected && matchSpec(sole, compiled[0][0]) ? sole : null;
    }
  }
  return findFirstNode(
    root,
    (n) => (n !== root || includeSelf) && matchCompiled(n, compiled)
  );
}

class Event {
  constructor(type, init = {}) {
    this.type = type;
    this.bubbles = Boolean(init.bubbles);
    this.cancelable = Boolean(init.cancelable);
    this.detail = init.detail ?? null;
    this.defaultPrevented = false;
    this.target = null;
    this._stopped = false;
    this._immediateStopped = false;
  }
  preventDefault() {
    this.defaultPrevented = true;
  }
  stopPropagation() {
    this._stopped = true;
  }
  stopImmediatePropagation() {
    this._stopped = true;
    this._immediateStopped = true;
  }
}
class CustomEvent extends Event {
  constructor(type, init = {}) {
    super(type, init);
    this.detail = init.detail ?? null;
  }
}

export function createEnvironment({
  href = 'https://www.youtube.com/watch?v=abc',
  storage = {},
} = {}) {
  const u = new URL(href);
  const document = new Document();
  const window = new EventTargetBase();
  document._windows = [window];
  window.scrollBy = () => {};
  window.scrollTo = () => {};
  const localStorageMap = new Map(Object.entries(storage));
  const localStorage = {
    getItem: (k) => (localStorageMap.has(k) ? localStorageMap.get(k) : null),
    setItem: (k, v) => localStorageMap.set(k, String(v)),
    removeItem: (k) => localStorageMap.delete(k),
    clear: () => localStorageMap.clear(),
    get length() {
      return localStorageMap.size;
    },
    key: (i) => [...localStorageMap.keys()][i] ?? null,
  };
  const location = {
    href: u.href,
    pathname: u.pathname,
    search: u.search,
    origin: u.origin,
    host: u.host,
    hostname: u.hostname,
    hash: u.hash,
  };

  let now = 0;
  let seq = 1;
  const timers = new Map();
  const setTimeoutFn = (fn, ms = 0) => {
    const id = seq++;
    timers.set(id, { fn, at: now + ms });
    return id;
  };
  const clearTimeoutFn = (id) => {
    timers.delete(id);
  };
  const runTimers = () => {
    let guard = 0;
    for (;;) {
      const due = [...timers.entries()]
        .filter(([, t]) => t.at <= now)
        .sort((a, b) => a[1].at - b[1].at);
      if (due.length === 0 || guard++ > 10000) break;
      for (const [id, t] of due) {
        timers.delete(id);
        t.fn();
      }
    }
  };

  const observerRegistry = [];
  class MutationObserverShim {
    constructor(cb) {
      this.cb = cb;
      this.observations = [];
      this.active = true;
      observerRegistry.push(this);
    }
    observe(target, options) {
      this.observations.push({ target, options });
    }
    disconnect() {
      this.active = false;
    }
    takeRecords() {
      return [];
    }
    trigger() {
      if (this.active) this.cb([], this);
    }
  }
  globalThis.__window = window;

  const sandbox = {
    document,
    window,
    location,
    localStorage,
    navigator: { userAgent: 'bun-test' },
    console,
    URL,
    Event,
    CustomEvent,
    MutationObserver: MutationObserverShim,
    setTimeout: setTimeoutFn,
    clearTimeout: clearTimeoutFn,
    queueMicrotask,
    structuredClone,
    Promise,
    Object,
    Array,
    JSON,
    Math,
    Date,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
    TypeError,
    Symbol,
    Map,
    Set,
    WeakMap,
    WeakSet,
    parseInt,
    parseFloat,
    isNaN,
    Infinity,
    NaN,
  };
  sandbox.globalThis = sandbox;
  const ctx = vm.createContext(sandbox);

  return {
    ctx,
    document,
    window,
    location,
    localStorage,
    localStorageMap,
    observers: () => observerRegistry,
    advance(ms) {
      now += ms;
      runTimers();
    },
    runTimers,
    navigate(newHref) {
      const nu = new URL(newHref);
      location.href = nu.href;
      location.pathname = nu.pathname;
      location.search = nu.search;
    },
    load(relPath) {
      const code = fs.readFileSync(path.resolve(REPO_ROOT, relPath), 'utf8');
      vm.runInContext(code, ctx, { filename: relPath });
    },
  };
}

export { Event, CustomEvent, Node, Document, matchesSelector };
