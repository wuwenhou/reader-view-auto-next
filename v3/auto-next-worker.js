/**
 * Reader View — Auto Next Chapter (service-worker side)
 *
 * Installed by worker.js after `lazy` is defined. It only reacts to an
 * explicit `auto-next-chapter` message sent by the reader-page plugin when
 * TTS finished naturally. It never touches TTS initialization.
 */
globalThis.AutoNextWorker = (function () {
  'use strict';

  const install = ({ chrome, openReader, now = () => Date.now() }) => {
    const S = globalThis.AutoNextShared;
    const GUARD_MS = 10000;
    const FLAG_KEY = tabId => 'auto-next-tts-' + tabId;
    const CHAIN_KEY = tabId => 'auto-next-chain-' + tabId;
    const inFlight = new Map();
    const pending = new Map();

    // The generic `lazy()` watcher reacts to the first onUpdated event, which
    // can still carry the old chrome-extension reader URL. In that case
    // onClicked() sends `close` instead of injecting the next article. Wait for
    // `status === 'complete'` and for the expected article URL instead.
    const armReaderOnLoad = (tabId, expectedUrl) => {
      const previous = pending.get(tabId);
      if (previous) chrome.tabs.onUpdated.removeListener(previous.listener);
      const listener = (id, info, tab) => {
        if (id !== tabId) return;
        if (!info || info.status !== 'complete') return;
        if (!tab || !tab.url || S.normalizeUrl(tab.url) !== S.normalizeUrl(expectedUrl)) return;
        chrome.tabs.onUpdated.removeListener(listener);
        pending.delete(tabId);
        openReader(tab);
      };
      chrome.tabs.onUpdated.addListener(listener);
      pending.set(tabId, { listener });
    };

    const get = (key, def) => new Promise(resolve => {
      try {
        chrome.storage.local.get({ [key]: def }, ps => resolve(ps[key]));
      }
      catch (e) {
        resolve(def);
      }
    });
    const set = obj => new Promise(resolve => {
      try { chrome.storage.local.set(obj, () => resolve()); }
      catch (e) { resolve(); }
    });
    const remove = (...keys) => new Promise(resolve => {
      try { chrome.storage.local.remove(keys, () => resolve()); }
      catch (e) { resolve(); }
    });

    const handle = (request, sender) => {
      if (!request || request.cmd !== 'auto-next-chapter') return false;
      const tabId = sender && sender.tab && sender.tab.id;
      if (tabId === undefined) return false;

      const t = now();
      if (inFlight.has(tabId) && (t - inFlight.get(tabId)) < GUARD_MS) return true;

      const url = S.normalizeUrl(request.url);
      // The reader page sends the article URL explicitly: sender.tab.url is
      // the chrome-extension reader page, not the article being read.
      const currentUrl = S.normalizeUrl(request.currentUrl);
      if (!url || !currentUrl || url === currentUrl) {
        console.warn('Auto Next: rejected URL', request.url);
        return true;
      }

      inFlight.set(tabId, t);
      (async () => {
        try {
          const chain = await get(CHAIN_KEY(tabId), null);
          const advanced = S.advanceChain(chain, { currentUrl, nextUrl: url, now: t });
          if (!advanced) {
            inFlight.delete(tabId);
            return;
          }
          await set({ [CHAIN_KEY(tabId)]: advanced.chain });
          await set({ [FLAG_KEY(tabId)]: advanced.flag });

          // Arm a dedicated watcher before navigating away. It opens Reader
          // View only once the new article has actually finished loading.
          armReaderOnLoad(tabId, url);

          chrome.tabs.update(tabId, { url }, () => {
            const error = chrome.runtime.lastError;
            if (error) {
              const p = pending.get(tabId);
              if (p) chrome.tabs.onUpdated.removeListener(p.listener);
              pending.delete(tabId);
              remove(FLAG_KEY(tabId), CHAIN_KEY(tabId));
              console.warn('Auto Next: cannot open next chapter', error.message || error);
            }
          });
        }
        catch (e) {
          inFlight.delete(tabId);
          console.warn('Auto Next: error', e);
        }
      })();
      return true;
    };

    return { handle, inFlight, pending };
  };

  return { install };
})();
