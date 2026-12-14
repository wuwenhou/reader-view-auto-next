import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../../v3/auto-next-shared.js', import.meta.url), 'utf8');
const context = vm.createContext({ URL, console });
vm.runInContext(source, context);
const S = context.AutoNextShared;

test('manifest grants host access required for automatic injection', () => {
  const manifest = JSON.parse(readFileSync(new URL('../../v3/manifest.json', import.meta.url), 'utf8'));
  assert.ok(manifest.host_permissions && manifest.host_permissions.includes('<all_urls>'),
    'without host permissions chrome.tabs.get() omits tab.url and the reader view cannot reopen');
  assert.ok(manifest.permissions.includes('webNavigation'));
});

test('normalizeUrl accepts only http(s) and strips the fragment', () => {
  assert.equal(S.normalizeUrl('https://truyenfull.live/a-ti-1#top'), 'https://truyenfull.live/a-ti-1');
  assert.equal(S.normalizeUrl('http://example.com/chapter-2'), 'http://example.com/chapter-2');
  assert.equal(S.normalizeUrl('javascript:alert(1)'), null);
  assert.equal(S.normalizeUrl('chrome-extension://abc/data/reader/index.html'), null);
  assert.equal(S.normalizeUrl('not a url'), null);
});

test('shouldAdvance requires play -> stop plus the exact EOF message', () => {
  const base = { previousMode: 'play', mode: 'stop', message: 'End of Document', nextUrl: 'https://x.test/2', sent: false };
  assert.equal(S.shouldAdvance(base), true);
  assert.equal(S.shouldAdvance({ ...base, message: '' }), false, 'manual Stop must not advance');
  assert.equal(S.shouldAdvance({ ...base, previousMode: 'paused' }), false);
  assert.equal(S.shouldAdvance({ ...base, mode: 'play' }), false);
  assert.equal(S.shouldAdvance({ ...base, sent: true }), false, 'one message per page');
  assert.equal(S.shouldAdvance({ ...base, nextUrl: '' }), false, 'last chapter stops normally');
});

test('advanceChain creates a one-shot resume flag and refuses loops', () => {
  const t = 1_700_000_000_000;
  const first = S.advanceChain(null, { currentUrl: 'https://x.test/1', nextUrl: 'https://x.test/2', now: t });
  assert.equal(first.chain.hops, 1);
  assert.equal(first.flag.url, 'https://x.test/2');
  assert.equal(first.flag.kind, 'resume');

  const second = S.advanceChain(first.chain, { currentUrl: 'https://x.test/2', nextUrl: 'https://x.test/3', now: t });
  assert.equal(second.chain.hops, 2);
  assert.equal([...second.chain.visited].join(','), 'https://x.test/1,https://x.test/2,https://x.test/3');

  assert.equal(S.advanceChain(second.chain, { currentUrl: 'https://x.test/3', nextUrl: 'https://x.test/1', now: t }), null);
  assert.equal(S.advanceChain(first.chain, { currentUrl: 'https://x.test/2', nextUrl: 'https://x.test/2', now: t }), null);
});

test('advanceChain resets stale chains and caps consecutive hops', () => {
  const t = 1_700_000_000_000;
  const stale = { chainId: 'old', startedAt: t - 700_000, hops: 3, visited: ['https://x.test/9'] };
  assert.equal(S.advanceChain(stale, { currentUrl: 'https://x.test/1', nextUrl: 'https://x.test/2', now: t }).chain.hops, 1);
  const huge = { chainId: 'huge', startedAt: t, hops: S.MAX_HOPS, visited: [] };
  assert.equal(S.advanceChain(huge, { currentUrl: 'https://x.test/1', nextUrl: 'https://x.test/2', now: t }), null);
});

test('isValidResumeFlag enforces freshness, kind and URL match', () => {
  const t = 1_700_000_000_000;
  const flag = { kind: 'resume', ts: t, url: 'https://x.test/2', chainId: 'c', hops: 1 };
  assert.equal(S.isValidResumeFlag(flag, { currentUrl: 'https://x.test/2', now: t + 1000 }), true);
  assert.equal(S.isValidResumeFlag(flag, { currentUrl: 'https://x.test/2', now: t + S.FLAG_TTL_MS + 1 }), false);
  assert.equal(S.isValidResumeFlag(flag, { currentUrl: 'https://x.test/3', now: t + 1000 }), false);
  assert.equal(S.isValidResumeFlag({ ...flag, kind: 'other' }, { currentUrl: 'https://x.test/2', now: t }), false);
});
