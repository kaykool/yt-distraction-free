import { test, expect, describe } from 'bun:test';
import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dir, '..');
const SOURCE = fs.readFileSync(path.join(ROOT, 'background.js'), 'utf8');

const plain = (v) => JSON.parse(JSON.stringify(v));

function runBackground({ dynamicRules = [], failGet = false } = {}) {
  const calls = { updateDynamicRules: [], getDynamicRules: 0 };
  let installedHandler = null;

  const chrome = {
    runtime: {
      onInstalled: {
        addListener(fn) {
          installedHandler = fn;
        },
      },
    },
    declarativeNetRequest: {
      async getDynamicRules() {
        calls.getDynamicRules++;
        if (failGet) throw new Error('denied');
        return dynamicRules;
      },
      async updateDynamicRules(arg) {
        calls.updateDynamicRules.push(arg);
      },
    },
  };

  const ctx = vm.createContext({
    chrome,
    console,
    Promise,
    Set,
    Array,
    Number,
  });
  vm.runInContext(SOURCE, ctx, { filename: 'background.js' });
  return { chrome, calls, getHandler: () => installedHandler };
}

describe('background.js: legacy dynamic rule cleanup', () => {
  test('registers an onInstalled listener', () => {
    const { getHandler } = runBackground();
    expect(typeof getHandler()).toBe('function');
  });

  test('removes exactly the legacy rule ids that are present', async () => {
    const { calls, getHandler } = runBackground({
      dynamicRules: [{ id: 1001 }, { id: 1002 }, { id: 1003 }],
    });
    await getHandler()();
    expect(plain(calls.updateDynamicRules)).toEqual([
      { removeRuleIds: [1001, 1002, 1003] },
    ]);
  });

  test('never removes ids that are not legacy', async () => {
    const { calls, getHandler } = runBackground({
      dynamicRules: [{ id: 1001 }, { id: 4242 }, { id: 7 }],
    });
    await getHandler()();
    expect(plain(calls.updateDynamicRules)).toEqual([
      { removeRuleIds: [1001] },
    ]);
  });

  test('makes no update call when no legacy rule exists', async () => {
    const { calls, getHandler } = runBackground({
      dynamicRules: [{ id: 4242 }],
    });
    await getHandler()();
    expect(plain(calls.updateDynamicRules)).toEqual([]);
  });

  test('is a no-op on a fresh install', async () => {
    const { calls, getHandler } = runBackground({ dynamicRules: [] });
    await getHandler()();
    expect(plain(calls.updateDynamicRules)).toEqual([]);
  });

  test('a failing getDynamicRules does not reject the install', async () => {
    const { calls, getHandler } = runBackground({ failGet: true });

    let rejected = false;
    let value = 'unset';
    try {
      value = await getHandler()();
    } catch (_) {
      rejected = true;
    }
    expect(rejected).toBe(false);
    expect(value).toBeUndefined();
    expect(plain(calls.updateDynamicRules)).toEqual([]);
  });

  test('only removes documented legacy rule ids (1001-1003) and ignores adjacent ids', async () => {
    const { calls, getHandler } = runBackground({
      dynamicRules: [
        { id: 999 },
        { id: 1000 },
        { id: 1001 },
        { id: 1002 },
        { id: 1003 },
        { id: 1004 },
        { id: 1005 },
      ],
    });
    await getHandler()();
    expect(plain(calls.updateDynamicRules)).toEqual([
      { removeRuleIds: [1001, 1002, 1003] },
    ]);
  });
});
