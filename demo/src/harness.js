/*
 * Demo harness: runs the userscripts outside Jira / the admin, without Tampermonkey and without network.
 * - GM_* functions are replaced with local stubs (in-memory storage, no-op menu).
 * - fetch() and GM_xmlhttpRequest() are answered by MOCK.route(url, opts) with sample data.
 * - The script gets a fake `location`, so its URL checks (SUP-1234, orderlog/.../change) pass.
 * All data is fictional. Nothing leaves the browser.
 */
(function () {
  'use strict';
  const store = {};
  window.GM_getValue = (k, d) => (k in store ? store[k] : d);
  window.GM_setValue = (k, v) => { store[k] = v; };
  window.GM_registerMenuCommand = () => {};
  window.GM_setClipboard = (t) => { try { navigator.clipboard.writeText(t); } catch (e) {} };
  window.GM_addStyle = (css) => { const s = document.createElement('style'); s.textContent = css; document.head.appendChild(s); };

  const delay = (ms) => new Promise((r) => setTimeout(r, ms));
  const log = (...a) => console.log('[demo]', ...a);

  // fetch: same-origin calls of the scripts (Jira REST, admin pages)
  const realFetch = window.fetch.bind(window);
  window.fetch = async (input, opts = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    const r = window.MOCK && window.MOCK.route(url, opts);
    if (r === undefined) { log('fetch not mocked:', url); return new Response('not mocked', { status: 404 }); }
    await delay(120 + Math.random() * 200);
    const body = typeof r.body === 'string' ? r.body : JSON.stringify(r.body);
    return new Response(r.status === 204 ? null : body, { status: r.status || 200, headers: { 'Content-Type': r.type || 'application/json' } });
  };

  // GM_xmlhttpRequest: cross-origin calls (Grafana, Tableau, Confluence, LLM)
  window.GM_xmlhttpRequest = (o) => {
    const r = window.MOCK && window.MOCK.route(o.url, o);
    setTimeout(() => {
      if (r === undefined) { log('GM_xmlhttpRequest not mocked:', o.url); o.onload && o.onload({ status: 404, responseText: '' }); return; }
      const text = typeof r.body === 'string' ? r.body : JSON.stringify(r.body);
      o.onload && o.onload({ status: r.status || 200, responseText: text });
    }, 200 + Math.random() * 300);
    return { abort() {} };
  };

  window.confirm = (m) => { log('confirm():', m); return false; }; // never post anything
  window.alert = (m) => log('alert():', m);

  // run the userscript with a fake location
  window.runUserscript = (code, fakeUrl) => {
    const u = new URL(fakeUrl);
    const fakeLocation = { href: u.href, origin: u.origin, host: u.host, hostname: u.hostname, pathname: u.pathname, search: u.search, hash: u.hash, protocol: u.protocol };
    // eslint-disable-next-line no-new-func
    new Function('location', code)(fakeLocation);
  };

  // ?full=1 — panel without inner scrolling, for full-height screenshots
  if (new URLSearchParams(location.search).get('full') === '1') {
    const s = document.createElement('style');
    s.textContent = '#sa-assist,#tqa,#ouh{max-height:none!important;position:absolute!important;top:120px!important;bottom:auto!important}#sa-assist details,#tqa details{}';
    document.head.appendChild(s);
    document.addEventListener('DOMContentLoaded', () => {});
  }

  // helpers for sample data
  window.DEMO = {
    daysAgo: (n, h = 10, m = 0) => { const d = new Date(); d.setDate(d.getDate() - n); d.setHours(h, m, 0, 0); return d.toISOString(); },
    ddmmyyyy: (d) => [String(d.getDate()).padStart(2, '0'), String(d.getMonth() + 1).padStart(2, '0'), d.getFullYear()].join('.'),
    autoClick: (selector, ms = 400) => setTimeout(() => { const b = document.querySelector(selector); if (b) b.click(); }, ms),
  };
})();
