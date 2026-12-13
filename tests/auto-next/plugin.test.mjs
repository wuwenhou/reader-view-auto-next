import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const shared = readFileSync(new URL('../../v3/auto-next-shared.js', import.meta.url), 'utf8');
const context = vm.createContext({ URL, console });
vm.runInContext(shared, context);
const S = context.AutoNextShared;

const plugin = await import(new URL('../../v3/data/reader/plugins/auto-next/core.mjs', import.meta.url).href);

const storageHarness = flag => {
  const calls = { removed: [] };
  const store = flag ? { 'auto-next-tts-42': flag } : {};
  const chrome = {
    storage: {
      local: {
        get(key, cb) { cb({ [key]: store[key] }); },
        remove(key, cb) { delete store[key]; calls.removed.push(key); if (cb) cb(); }
      }
    }
  };
  return { chrome, store, calls };
};

test('resume flag is consumed exactly once, before playback starts', async () => {
  const flag = { kind: 'resume', ts: 1_700_000_000_000, url: 'https://x.test/2', chainId: 'c', hops: 1 };
  const h = storageHarness(flag);
  const args = { chrome: h.chrome, tabId: 42, currentUrl: 'https://x.test/2', now: flag.ts + 1000, S };
  assert.equal(await plugin.consumeResumeFlag(args), true);
  assert.equal(h.store['auto-next-tts-42'], undefined);
  assert.deepEqual(h.calls.removed, ['auto-next-tts-42']);
  assert.equal(await plugin.consumeResumeFlag(args), false, 'reload must not autoplay again');
});

test('no flag means no autoplay', async () => {
  const h = storageHarness(null);
  assert.equal(await plugin.consumeResumeFlag({
    chrome: h.chrome, tabId: 42, currentUrl: 'https://x.test/2', now: 1_700_000_000_000, S
  }), false);
});

test('stale flag or URL mismatch is consumed but ignored', async () => {
  const stale = { kind: 'resume', ts: 1_700_000_000_000, url: 'https://x.test/2', chainId: 'c', hops: 1 };
  const h1 = storageHarness(stale);
  assert.equal(await plugin.consumeResumeFlag({
    chrome: h1.chrome, tabId: 42, currentUrl: 'https://x.test/2', now: stale.ts + S.FLAG_TTL_MS + 1, S
  }), false);

  const h2 = storageHarness({ ...stale });
  assert.equal(await plugin.consumeResumeFlag({
    chrome: h2.chrome, tabId: 42, currentUrl: 'https://x.test/manual', now: stale.ts + 1000, S
  }), false, 'manually opened chapter must not autoplay');
});

test('plugin reads reader globals as free identifiers, not globalThis properties', () => {
  const src = readFileSync(new URL('../../v3/data/reader/plugins/auto-next/core.mjs', import.meta.url), 'utf8');
  assert.ok(!/globalThis\.(article|ready|add)\b/.test(src),
    'article/ready/add are global lexical bindings in index.js, not globalThis properties');
  assert.ok(/typeof article !== 'undefined'/.test(src));
  assert.ok(/typeof ready === 'function'/.test(src));
  assert.ok(/typeof add === 'function'/.test(src));
});

test('EOF watcher sends one message on natural end and ignores manual stop', () => {
  class MO { constructor(cb) { this.cb = cb; } observe() {} disconnect() {} }
  const make = ({ nextUrl, send }) => {
    const msg = { textContent: '' };
    const player = { dataset: { mode: 'play' }, shadowRoot: { getElementById: () => msg } };
    const watcher = plugin.createEofWatcher({
      doc: { querySelector: () => player, body: {} },
      chromeApi: { runtime: { sendMessage: send } },
      locationObj: { search: '?id=42&url=https%3A%2F%2Fx.test%2F1' },
      getArticle: () => ({ chapters: { next: nextUrl } }),
      MutationObserverCtor: MO,
      S
    });
    return { watcher, player, msg };
  };

  const sent = [];
  const natural = make({ nextUrl: 'https://x.test/2', send: m => sent.push(m) });
  assert.equal(natural.watcher.watch(), true);
  natural.msg.textContent = 'End of Document';
  natural.player.dataset.mode = 'stop';
  assert.equal(natural.watcher.check(), true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].cmd, 'auto-next-chapter');
  assert.equal(sent[0].url, 'https://x.test/2');
  assert.equal(sent[0].currentUrl, 'https://x.test/1');
  assert.equal(natural.watcher.check(), false, 'only one message per page');

  const manualSent = [];
  const manual = make({ nextUrl: 'https://x.test/2', send: m => manualSent.push(m) });
  manual.watcher.watch();
  manual.player.dataset.mode = 'stop';
  manual.msg.textContent = '';
  assert.equal(manual.watcher.check(), false, 'user Stop must not advance');
  assert.equal(manualSent.length, 0);

  const last = make({ nextUrl: '', send: m => manualSent.push(m) });
  last.watcher.watch();
  last.msg.textContent = 'End of Document';
  last.player.dataset.mode = 'stop';
  assert.equal(last.watcher.check(), false, 'last chapter must stop normally');
  assert.equal(manualSent.length, 0);
});
