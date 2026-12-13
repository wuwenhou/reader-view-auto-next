/**
 * Reader View — Auto Next Chapter (shared rules)
 *
 * Pure helpers shared by the service worker and the reader-page plugin.
 * Deliberately a classic script so it can be loaded with importScripts()
 * in a Manifest V3 service worker and with a plain <script> in the reader.
 */
globalThis.AutoNextShared = (function () {
  'use strict';

  const FLAG_TTL_MS = 120000;   // resume flag expires after 2 minutes
  const CHAIN_TTL_MS = 600000;  // a chain is considered stale after 10 minutes
  const MAX_HOPS = 60;          // hard cap on consecutive automatic advances
  const EOF_MESSAGE = 'End of Document';

  const normalizeUrl = value => {
    try {
      const u = new URL(String(value));
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
      u.hash = '';
      return u.href;
    }
    catch (e) {
      return null;
    }
  };

  const sameUrl = (a, b) => {
    const x = normalizeUrl(a);
    return x !== null && x === normalizeUrl(b);
  };

  // Only a natural end of document (play -> stop with the upstream EOF
  // message) may advance. A manual Stop clears the message, so it is ignored.
  const shouldAdvance = ({ previousMode, mode, message, nextUrl, sent }) => {
    if (sent) return false;
    if (previousMode !== 'play' || mode !== 'stop') return false;
    if (message !== EOF_MESSAGE) return false;
    return Boolean(normalizeUrl(nextUrl));
  };

  const newChain = ({ currentUrl, now }) => ({
    chainId: String(now) + '-' + Math.random().toString(36).slice(2),
    startedAt: now,
    hops: 0,
    visited: [normalizeUrl(currentUrl)].filter(Boolean)
  });

  // Returns {chain, flag} or null when the navigation must be refused.
  const advanceChain = (chain, { currentUrl, nextUrl, now }) => {
    const current = normalizeUrl(currentUrl);
    const next = normalizeUrl(nextUrl);
    if (!current || !next || current === next) return null;

    const fresh = chain && Number.isFinite(chain.hops) && Number.isFinite(chain.startedAt) &&
      now >= chain.startedAt && (now - chain.startedAt) < CHAIN_TTL_MS &&
      Array.isArray(chain.visited);
    const base = fresh ? chain : newChain({ currentUrl: current, now });

    if (base.visited.includes(next)) return null; // loop back to an already read chapter
    if (base.hops >= MAX_HOPS) return null;

    const nextChain = {
      chainId: base.chainId,
      startedAt: base.startedAt,
      hops: base.hops + 1,
      visited: base.visited.concat(next).slice(-MAX_HOPS)
    };
    const flag = {
      kind: 'resume',
      ts: now,
      url: next,
      chainId: nextChain.chainId,
      hops: nextChain.hops
    };
    return { chain: nextChain, flag };
  };

  const isValidResumeFlag = (flag, { currentUrl, now }) => {
    if (!flag || flag.kind !== 'resume') return false;
    if (!Number.isFinite(flag.ts) || now < flag.ts || (now - flag.ts) > FLAG_TTL_MS) return false;
    if (!Number.isFinite(flag.hops) || flag.hops < 1 || flag.hops > MAX_HOPS) return false;
    if (!sameUrl(flag.url, currentUrl)) return false;
    return true;
  };

  return {
    FLAG_TTL_MS, CHAIN_TTL_MS, MAX_HOPS, EOF_MESSAGE,
    normalizeUrl, sameUrl, shouldAdvance, newChain, advanceChain, isValidResumeFlag
  };
})();
