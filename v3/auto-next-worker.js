/**
 * Reader View — Auto Next Chapter (service-worker side)
 *
 * Installed by worker.js after `lazy` is defined. It only reacts to an
 * explicit `auto-next-chapter` message sent by the reader-page plugin when
 * TTS finished naturally. It never touches TTS initialization.
 */
globalThis.AutoNextWorker = (function () {
  'use strict';

  const install = ({ chrome, lazy, now = () => Date.now() }) => {
    const S = globalThis.AutoNextShared;
    const GUARD_MS = 10000;
    const FLAG_KEY = tabId => 'auto-next-tts-' + tabId;
    const CHAIN_KEY = tabId => 'auto-next-chain-' + tabId;
    const inFlight = new Map();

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

          // Arm the reader-view watcher before navigating away.
          lazy(tabId);

          chrome.tabs.update(tabId, { url }, () => {
            const error = chrome.runtime.lastError;
            if (error) {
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

    return { handle, inFlight };
  };

  return { install };
})();
