import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const shared = readFileSync(new URL('../../v3/auto-next-shared.js', import.meta.url), 'utf8');
const worker = readFileSync(new URL('../../v3/auto-next-worker.js', import.meta.url), 'utf8');

const harness = ({ failNavigation = false } = {}) => {
  const store = {};
  const calls = { updates: [], opened: [], removes: [], warns: [], listeners: [], schedules: [] };
  const chrome = {
    storage: {
      local: {
        get(keys, cb) {
          const out = {};
          if (typeof keys === 'string') out[keys] = store[keys];
          else for (const k of Object.keys(keys)) out[k] = store[k] === undefined ? keys[k] : store[k];
          cb(out);
        },
        set(obj, cb) { Object.assign(store, obj); if (cb) cb(); },
        remove(keys, cb) {
          for (const k of (Array.isArray(keys) ? keys : [keys])) { delete store[k]; calls.removes.push(k); }
          if (cb) cb();
        }
      }
    },
    tabs: {
      get(id, cb) { cb({ id, url: calls.getUrl || 'https://x.test/2' }); },
      update(id, props, cb) {
        calls.updates.push({ id, props });
        if (failNavigation) { chrome.runtime.lastError = { message: 'navigation failed' }; cb(); }
        else { chrome.runtime.lastError = null; cb(); }
      },
      onUpdated: {
        addListener: fn => calls.listeners.push(fn),
        removeListener: fn => {
          const i = calls.listeners.indexOf(fn);
          if (i !== -1) calls.listeners.splice(i, 1);
        }
      }
    },
    runtime: { lastError: null }
  };
  const context = vm.createContext({
    URL, chrome,
    console: { warn: (...args) => calls.warns.push(args.map(String).join(' ')), info() {} }
  });
  vm.runInContext(shared, context);
  vm.runInContext(worker, context);
  const installed = context.AutoNextWorker.install({
    chrome,
    openReader: tab => calls.opened.push(tab.url),
    now: () => 1_700_000_000_000,
    schedule: (fn, ms) => { calls.schedules.push(ms); fn(); }
  });
  return { store, calls, handle: installed.handle, onPageCompleted: installed.onPageCompleted, onTabUpdated: installed.onTabUpdated, inFlight: installed.inFlight };
};

const request = (url, currentUrl) => ({ cmd: 'auto-next-chapter', url, currentUrl });
const sender = { tab: { id: 42 } };
const flush = () => new Promise(resolve => setImmediate(resolve));

test('first EOF message stores one-shot flag, arms lazy and navigates once', async () => {
  const h = harness();
  assert.equal(h.handle(request('https://x.test/chapter-2', 'https://x.test/chapter-1'), sender), true);
  await flush();
  assert.equal(h.calls.updates.length, 1);
  assert.equal(h.calls.updates[0].props.url, 'https://x.test/chapter-2');
  assert.equal(h.store['auto-next-pending-42'].url, 'https://x.test/chapter-2',
    'a persisted pending request is stored before navigation');
  assert.equal(h.store['auto-next-tts-42'].url, 'https://x.test/chapter-2');
  assert.equal(h.store['auto-next-chain-42'].hops, 1);
});

test('reader view opens once the tab shows an http article, not the old extension page', async () => {
  const h = harness();
  h.handle(request('https://x.test/2', 'https://x.test/1'), sender);
  await flush();
  const fire = async (info, url) => {
    await h.onTabUpdated(42, info, { url });
    await flush();
  };

  await fire({ status: 'loading' }, 'chrome-extension://abc/data/reader/index.html');
  assert.equal(h.calls.opened.length, 0, 'must not inject while the old reader page is still shown');

  await fire({ status: 'complete' }, 'https://x.test/2?redirected=1');
  assert.deepEqual(h.calls.opened, ['https://x.test/2?redirected=1'],
    'redirects/query differences must not block reopening');
  assert.equal(h.store['auto-next-pending-42'], undefined, 'pending is consumed');

  await fire({ status: 'complete' }, 'https://x.test/2');
  assert.equal(h.calls.opened.length, 1, 'one-shot');
});

test('webNavigation completion reopens Reader View even with a redirected URL', async () => {
  const h = harness();
  h.handle(request('https://x.test/2', 'https://x.test/1'), sender);
  await flush();
  h.calls.getUrl = 'https://x.test/2?redirected=1';
  await h.onPageCompleted({ tabId: 42, frameId: 0, url: 'https://x.test/2?redirected=1' });
  await flush();
  assert.deepEqual(h.calls.opened, ['https://x.test/2?redirected=1']);
  assert.equal(h.store['auto-next-pending-42'], undefined);

  await h.onPageCompleted({ tabId: 42, frameId: 0, url: 'https://x.test/2' });
  await flush();
  assert.equal(h.calls.opened.length, 1, 'one-shot');
});

test('Reader View injection is delayed 3s so the chapter body is loaded', async () => {
  const h = harness();
  h.handle(request('https://x.test/2', 'https://x.test/1'), sender);
  await flush();
  await h.onPageCompleted({ tabId: 42, frameId: 0, url: 'https://x.test/2' });
  await flush();
  assert.ok(h.calls.schedules.includes(3000), `delays used: ${h.calls.schedules}`);
  assert.equal(h.calls.opened.length, 1);
});

test('pending state survives a service-worker restart', async () => {
  const h = harness();
  h.handle(request('https://x.test/2', 'https://x.test/1'), sender);
  await flush();
  const stored = JSON.parse(JSON.stringify(h.store['auto-next-pending-42']));
  const restarted = harness();
  restarted.store['auto-next-pending-42'] = stored;
  await restarted.onTabUpdated(42, { status: 'complete' }, { url: 'https://x.test/2' });
  await flush();
  assert.deepEqual(restarted.calls.opened, ['https://x.test/2']);
});

test('duplicate message within the guard window is ignored', async () => {
  const h = harness();
  const r = request('https://x.test/chapter-2', 'https://x.test/chapter-1');
  h.handle(r, sender);
  h.handle(r, sender);
  await flush();
  assert.equal(h.calls.updates.length, 1);
});

test('unsupported and self URLs are rejected without navigation or flag', () => {
  const h = harness();
  h.handle(request('javascript:alert(1)', 'https://x.test/chapter-1'), sender);
  h.handle(request('https://x.test/chapter-1', 'https://x.test/chapter-1'), sender);
  assert.equal(h.calls.updates.length, 0);
  assert.equal(h.store['auto-next-tts-42'], undefined);
  assert.ok(h.calls.warns.length >= 1);
});

test('already visited chapter is refused (no infinite loop)', async () => {
  const h = harness();
  h.handle(request('https://x.test/2', 'https://x.test/1'), sender);
  await flush();
  h.inFlight.clear();
  h.handle(request('https://x.test/1', 'https://x.test/2'), sender);
  await flush();
  assert.equal(h.calls.updates.length, 1);
});

test('navigation failure clears the flag so the next page never autoplays', async () => {
  const h = harness({ failNavigation: true });
  h.handle(request('https://x.test/2', 'https://x.test/1'), sender);
  await flush();
  assert.equal(h.store['auto-next-tts-42'], undefined);
  assert.ok(h.calls.removes.includes('auto-next-tts-42'));
  assert.equal(h.calls.updates.length, 1);
});

test('unrelated commands pass through untouched', () => {
  const h = harness();
  assert.equal(h.handle({ cmd: 'ping' }, sender), false);
  assert.equal(h.calls.updates.length, 0);
});
