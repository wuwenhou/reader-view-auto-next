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
    const PENDING_TTL_MS = 120000;
    const FLAG_KEY = tabId => 'auto-next-tts-' + tabId;
    const CHAIN_KEY = tabId => 'auto-next-chain-' + tabId;
    const PENDING_KEY = tabId => 'auto-next-pending-' + tabId;
    const inFlight = new Map();

    const get = (key, def) => new Promise(resolve => {
      try { chrome.storage.local.get({ [key]: def }, ps => resolve(ps[key])); }
      catch (e) { resolve(def); }
    });
    const set = obj => new Promise(resolve => {
      try { chrome.storage.local.set(obj, () => resolve()); }
      catch (e) { resolve(); }
    });
    const remove = (...keys) => new Promise(resolve => {
      try { chrome.storage.local.remove(keys, () => resolve()); }
      catch (e) { resolve(); }
    });

    // The generic lazy() watcher reacts to the first onUpdated event, which can
    // still carry the old chrome-extension reader URL; onClicked() would then
    // send `close` instead of injecting the new article. The pending record is
    // persisted because an MV3 service worker may be suspended and restarted
    // while the next chapter is loading, losing in-memory listeners.
    const onTabUpdated = (tabId, info, tab) => {
      (async () => {
        const pending = await get(PENDING_KEY(tabId), null);
        if (!pending) return;
        if (now() - pending.ts > PENDING_TTL_MS) {
          remove(PENDING_KEY(tabId));
          return;
        }
        // Ignore transient loading states, and never act while the tab still
        // shows the old chrome-extension reader page. Do NOT compare against
        // pending.url: the site may redirect or add a query string.
        if (info && info.status && info.status !== 'complete') return;
        if (!tab || !tab.url || !/^https?:\/\//i.test(tab.url)) return;
        await remove(PENDING_KEY(tabId));
        openReader(tab);
      })();
    };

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
          await set({
            [CHAIN_KEY(tabId)]: advanced.chain,
            [FLAG_KEY(tabId)]: advanced.flag,
            [PENDING_KEY(tabId)]: { url, ts: t }
          });

          chrome.tabs.update(tabId, { url }, () => {
            const error = chrome.runtime.lastError;
            if (error) {
              remove(PENDING_KEY(tabId), FLAG_KEY(tabId), CHAIN_KEY(tabId));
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

    return { handle, onTabUpdated, inFlight };
  };

  return { install };
})();
