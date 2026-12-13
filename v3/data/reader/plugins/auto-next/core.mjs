/**
    Reader View — Auto Next Chapter (reader page side)

    This plugin never modifies the original TTS initialization. It only:
      1. watches the existing <tts-component> for a natural end-of-document,
      2. asks the service worker to open the detected next chapter,
      3. consumes a one-shot flag on the new page and clicks the existing
         speaker button so the original TTS plugin starts reading again.
*/

/* global article, add, ready */
'use strict';

const FLAG_KEY = tabId => 'auto-next-tts-' + tabId;

const consumeResumeFlag = async ({ chrome, tabId, currentUrl, now = Date.now(), S }) => {
  const key = FLAG_KEY(tabId);
  let flag;
  try {
    flag = await new Promise(resolve => chrome.storage.local.get(key, ps => resolve(ps[key])));
  }
  catch (e) {
    return false;
  }
  // One shot: remove it before starting playback. A reload must not replay.
  try {
    await new Promise(resolve => chrome.storage.local.remove(key, () => resolve()));
  }
  catch (e) {}
  if (!flag) return false;
  return S.isValidResumeFlag(flag, { currentUrl, now });
};

const createEofWatcher = ({ doc, chromeApi, locationObj, getArticle, MutationObserverCtor, S }) => {
  let player = null;
  let messageElement = null;
  let observer = null;
  let previousMode = '';
  let sent = false;

  const readState = () => ({
    mode: (player && player.dataset && player.dataset.mode) || '',
    message: (messageElement && messageElement.textContent) || ''
  });

  const check = () => {
    if (!player || sent) return false;
    const state = readState();
    const nextUrl = getArticle() && getArticle().chapters && getArticle().chapters.next;
    if (!S.shouldAdvance({
      previousMode,
      mode: state.mode,
      message: state.message,
      nextUrl,
      sent
    })) {
      previousMode = state.mode;
      return false;
    }
    const url = S.normalizeUrl(nextUrl);
    const params = new URLSearchParams(locationObj.search || '');
    const currentUrl = S.normalizeUrl(params.get('url'));
    if (!url || !currentUrl) {
      previousMode = state.mode;
      return false;
    }
    sent = true;
    chromeApi.runtime.sendMessage({ cmd: 'auto-next-chapter', url, currentUrl });
    return true;
  };

  const attach = () => {
    player = doc.querySelector('tts-component');
    if (!player || !player.shadowRoot) return false;
    messageElement = player.shadowRoot.getElementById('msg');
    if (!messageElement) return false;

    observer = new MutationObserverCtor(() => check());
    observer.observe(player, { attributes: true, attributeFilter: ['data-mode'] });
    observer.observe(messageElement, { childList: true, characterData: true, subtree: true });
    previousMode = (player.dataset && player.dataset.mode) || '';
    return true;
  };

  const watch = () => {
    if (attach()) return true;
    // The TTS plugin creates the player after the user first clicks the
    // speaker button; keep watching the DOM until it appears.
    const root = doc.body || doc.documentElement;
    if (!root) return false;
    const pending = new MutationObserverCtor(() => {
      if (attach()) pending.disconnect();
    });
    pending.observe(root, { childList: true, subtree: true });
    return false;
  };

  const stop = () => {
    if (observer) observer.disconnect();
  };

  return { watch, check, stop, get sent() { return sent; } };
};

const waitFor = (predicate, timeout = 10000) => new Promise(resolve => {
  const started = Date.now();
  const tick = () => {
    let value = null;
    try { value = predicate(); } catch (e) {}
    if (value) return resolve(value);
    if (Date.now() - started >= timeout) return resolve(null);
    setTimeout(tick, 100);
  };
  tick();
});

const enable = async (deps = {}) => {
  const doc = deps.document || globalThis.document;
  const chromeApi = deps.chrome || globalThis.chrome;
  const locationObj = deps.location || globalThis.location;
  // `article`, `ready` and `add` are top-level const/let in reader/index.js:
  // they live in the global lexical environment, NOT on globalThis. Referencing
  // them as free identifiers (with a typeof guard) is the only way to reach
  // them from this ES module without eval (blocked by the extension CSP).
  const getArticle = deps.getArticle || (() => (typeof article !== 'undefined' ? article : undefined));
  const readyFn = deps.ready || (() => (typeof ready === 'function' ? ready : undefined));
  const addScript = deps.add || (src => (typeof add === 'function' ? add(src) : Promise.reject(new Error('add() unavailable'))));
  const MutationObserverCtor = deps.MutationObserver || globalThis.MutationObserver;
  const nowFn = deps.now || (() => Date.now());

  if (!doc || !chromeApi || !locationObj || !MutationObserverCtor) return;

  if (!globalThis.AutoNextShared && typeof addScript === 'function') {
    try { await addScript('../../auto-next-shared.js'); }
    catch (e) { return; }
  }
  const S = globalThis.AutoNextShared;
  if (!S) return;

  const watcher = createEofWatcher({ doc, chromeApi, locationObj, getArticle, MutationObserverCtor, S });
  if (typeof readyFn === 'function') {
    Promise.resolve(readyFn()).then(() => watcher.watch()).catch(() => {});
  }
  else {
    watcher.watch();
  }

  const params = new URLSearchParams(locationObj.search || '');
  const tabId = params.get('id');
  const currentUrl = params.get('url');
  if (!tabId || !currentUrl) return;

  const shouldResume = await consumeResumeFlag({
    chrome: chromeApi,
    tabId,
    currentUrl,
    now: nowFn(),
    S
  });
  if (!shouldResume) return;

  // Reuse the original speaker button: the TTS plugin's own onclick loads its
  // libraries, restores voice/rate/pitch/volume and starts playback.
  const button = await waitFor(() => {
    const b = doc.getElementById('speech-button');
    return b && typeof b.onclick === 'function' ? b : null;
  }, deps.resumeTimeout || 10000);
  if (button) button.click();
};

const disable = () => {};

export { enable, disable, consumeResumeFlag, createEofWatcher };
