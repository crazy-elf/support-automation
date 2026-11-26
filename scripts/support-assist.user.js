// ==UserScript==
// @name         Support Assist — supplier context in a SUP ticket
// @namespace    example.support-tools
// @version      0.4.1
// @description  Panel in a SUP ticket: supplier, field hints, Grafana metrics, Tableau supplier success rate, similar resolved tickets, matching Partner FAQ entries and (optionally) LLM-drafted steps and reply. Sends nothing to the supplier; an internal comment is posted only on click.
// @match        https://jira.example.com/browse/SUP-*
// @match        https://jira.example.com/projects/SUP/queues/*
// @match        https://jira.example.com/servicedesk/customer/portal/*/SUP-*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @connect      grafana.example.com
// @connect      tableau.example.com
// @connect      wiki.example.com
// @connect      api.anthropic.com
// @run-at       document-idle
// ==/UserScript==

/*
 * 0.4.1: per-feed SR for feeds mentioned in the ticket and the busiest feeds from Grafana (not the first 10 alphabetically);
 *        shows the date up to which the supplier SR view has data (the source currently lags).
 * 0.4.0: Tableau data comes from the supplier SR view: weekly SR and error structure for the supplier
 *        (booking_supplier filter) and per-feed SR for the last / previous week (booking_supplier_feed;
 *        the feed list comes from Grafana and the ticket text). THURSDAY / MONDAY FEED PERFORMANCE — in a collapsed block.
 * 0.3.2: fixed the "Grafana chart" link — the query had "ABC\..*" instead of "ABC\\..*", Grafana answered 422 invalid syntax.
 * 0.3.1: removed the Booking process dynamics breakdown — its CSV export returned old periods instead of current ones.
 * 0.3.0 (based on 0.2.0)
 * - New "Tableau — Booking process" block:
 *   SR / OK / errors per supplier feed from THURSDAY and MONDAY FEED PERFORMANCE,
 *   via CSV export of views with your Tableau session; without a session — "Sign in to Tableau" / "Retry" buttons.
 * - Similar resolved tickets: tickets with another supplier's code in the summary are filtered out (e.g. [ABC] in an XYZ ticket).
 * - Tableau data is added to the LLM prompt and to the internal comment.
 * Everything else (field hints, Grafana and sign-in, FAQ, LLM) is unchanged.
 */

(function () {
  'use strict';

  // ---------- settings ----------
  const CFG = {
    grafanaProm: 'https://grafana.example.com/api/datasources/proxy/uid/PROM_DATASOURCE_UID/api/v1/query',
    faqPageId: 'FAQ_PAGE_ID', // Partner FAQ (Confluence)
    docsBase: 'https://wiki.example.com',
    supplierField: 'customfield_10001',
    typeField: 'customfield_10002',
    subtypeField: 'customfield_10003',
    sourceField: 'customfield_10004',
    linkField: 'customfield_10005',
    grafanaBase: 'https://grafana.example.com',
    promUid: 'PROM_DATASOURCE_UID',
    tableauBase: 'https://tableau.example.com',
    tableauViews: {
      srSupplier: 'BookingProcess/SupplierSR', // main: Supplier Success Rate, filters booking_supplier / booking_supplier_feed, weeks
      thursday: 'BookingProcess/THURSDAYFEEDPERFORMANCE', // feed × (Success rate, OK, Error Summary)
      monday: 'BookingProcess/MONDAYFEEDPERFORMANCE',
      main: 'BookingProcess/Bookingprocess',
    },
    similarDays: 365,
    // LLM is off by default. Enable it in the Tampermonkey menu.
    llmModel: GM_getValue('llmModel', 'claude-sonnet-4-5'),
  };

  GM_registerMenuCommand('Support Assist: set LLM API key', () => {
    const k = prompt('API key (stored locally in Tampermonkey). Empty — turn LLM off.\nEnable only if sending ticket data to an LLM is allowed by your company policy.', GM_getValue('llmKey', ''));
    if (k !== null) GM_setValue('llmKey', k.trim());
  });
  GM_registerMenuCommand('Support Assist: LLM model', () => {
    const m = prompt('Model', GM_getValue('llmModel', CFG.llmModel));
    if (m) GM_setValue('llmModel', m.trim());
  });

  // ---------- utilities ----------
  const $ = (s, r = document) => r.querySelector(s);
  const esc = (t) => String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const strip = (s) => String(s || '').replace(/ \(CAT-\d+\)/, '');
  const issueKey = () => {
    const m = location.pathname.match(/(SUP-\d+)/) || (($('meta[name="ajs-issue-key"]') || {}).content || '').match(/(SUP-\d+)/);
    return m ? m[1] : null;
  };
  const jira = async (path, opts = {}) => {
    const r = await fetch(path, { credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Atlassian-Token': 'no-check' }, ...opts });
    if (!r.ok) throw new Error(path + ' ' + r.status);
    return r.status === 204 ? null : r.json();
  };
  const gm = (method, url, data, headers = {}) => new Promise((res, rej) => {
    GM_xmlhttpRequest({
      method, url, data, headers, anonymous: false, timeout: 30000,
      onload: (r) => { if (r.status >= 200 && r.status < 300) return res(r.responseText); const e = new Error('HTTP ' + r.status + ' ' + url.split('?')[0]); e.status = r.status; rej(e); },
      onerror: () => rej(new Error('network ' + url)), ontimeout: () => rej(new Error('timeout ' + url)),
    });
  });
  const prom = async (q) => {
    const t = await gm('GET', CFG.grafanaProm + '?query=' + encodeURIComponent(q));
    return JSON.parse(t).data.result;
  };
  // CSV with quotes and decimal comma (Tableau export format)
  function parseCSV(text) {
    const rows = []; let row = [], cell = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (q) { if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch; }
      else if (ch === '"') q = true;
      else if (ch === ',') { row.push(cell); cell = ''; }
      else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
      else cell += ch;
    }
    if (cell || row.length) { row.push(cell); rows.push(row); }
    return rows.filter((r) => r.some((c) => c !== ''));
  }
  const toNum = (s) => { const n = parseFloat(String(s).replace(/\s/g, '').replace(',', '.')); return isNaN(n) ? null : n; };
  const pctTxt = (x) => (x == null ? '—' : (x * 100).toFixed(1) + '%');

  // ---------- panel ----------
  function panel() {
    let p = $('#sa-assist');
    if (p) return p;
    p = document.createElement('div');
    p.id = 'sa-assist';
    p.style.cssText = 'position:fixed;right:12px;bottom:12px;width:440px;max-height:75vh;overflow:auto;z-index:9999;background:#fff;border:1px solid #c1c7d0;border-radius:8px;box-shadow:0 4px 16px rgba(0,0,0,.15);font:13px/1.45 -apple-system,Segoe UI,Arial;color:#172b4d';
    p.innerHTML = '<div style="display:flex;justify-content:space-between;align-items:center;padding:8px 12px;border-bottom:1px solid #ebecf0;position:sticky;top:0;background:#fff"><b>Support Assist</b><span><button data-a="run">Collect</button> <button data-a="hide">×</button></span></div><div id="sa-body" style="padding:8px 12px">Click "Collect".</div>';
    document.body.appendChild(p);
    p.addEventListener('click', (e) => {
      const a = e.target.dataset.a;
      if (a === 'hide') p.remove();
      if (a === 'run') run();
      if (a === 'llm') runLLM();
      if (a === 'comment') postComment();
      if (a === 'grafana-login') grafanaLogin();
      if (a === 'grafana-retry') retryMetrics();
      if (a === 'tableau-login') tableauLogin();
      if (a === 'tableau-retry') retryTableau();
    });
    return p;
  }
  const body = () => $('#sa-body');
  const section = (title, html) => `<div style="margin:8px 0"><div style="font-weight:600;margin-bottom:4px">${esc(title)}</div>${html}</div>`;

  // ---------- data collection ----------
  const state = {};

  async function run() {
    const key = issueKey();
    if (!key) { body().textContent = 'Ticket key not found.'; return; }
    body().textContent = 'Collecting…';
    try {
      const is = await jira(`/rest/api/2/issue/${key}?fields=summary,description,status,${CFG.supplierField},${CFG.typeField},${CFG.subtypeField},labels,comment,created,${CFG.sourceField},${CFG.linkField}`);
      const f = is.fields;
      const rawSup = f[CFG.supplierField] || [];
      const suppliers = rawSup.map(strip);
      const supplierKeys = rawSup.map((s) => (String(s).match(/\((CAT-\d+)\)/) || [])[1]).filter(Boolean);
      const supplier = (suppliers[0] || '').split(':').pop().trim(); // "ABC:DEF" -> "DEF"
      const feedsInText = [...new Set(((f.summary || '') + ' ' + (f.description || '')).match(/\b[A-Z0-9]{3}\.[A-Z0-9_]{3,}\b/g) || [])];
      state.key = key; state.issue = is; state.supplier = supplier; state.supplierKeys = supplierKeys; state.feedsInText = feedsInText;
      let html = section('Ticket', `${esc(key)} · ${esc(f.status.name)} · ${esc((f[CFG.typeField] || []).map(strip).join(', ') || 'type not set')} / ${esc((f[CFG.subtypeField] || []).map(strip).join(', ') || '—')}<br>Supplier: <b>${esc(suppliers.join(', ') || 'not set')}</b>${feedsInText.length ? '<br>Feeds in the ticket: ' + esc(feedsInText.join(', ')) : ''}`);
      body().innerHTML = html + '<div id="sa-more">…</div>';

      const mP = supplier ? metrics(supplier) : Promise.resolve(null);
      const parts = await Promise.allSettled([
        mP,
        similar(key, supplierKeys, f.summary, suppliers),
        faqMatches(f.summary + ' ' + (f.description || '')),
        fieldHints(is),
        supplier ? tableau(supplier, feedsInText, mP) : Promise.resolve(null),
      ]);
      const [m, s, q, h, t] = parts.map((x) => (x.status === 'fulfilled' ? x.value : { error: x.reason && x.reason.message, status: x.reason && x.reason.status }));
      state.metrics = m; state.similar = s; state.faq = q; state.tableau = t;

      let more = '';
      if (h && !h.error) more += section('Fields: what to choose', h.html);
      else if (h && h.error) more += section('Fields: what to choose', 'failed: ' + esc(h.error));
      more += `<div id="sa-grafana">${grafanaHtml(m, supplier)}</div>`;
      more += `<div id="sa-tableau">${tableauHtml(t, supplier)}</div>`;
      if (s && !s.error) more += section('Similar resolved tickets', s.html);
      if (q && !q.error) more += section('Partner FAQ — matching answers', q.html);
      more += `<div style="margin-top:8px"><button data-a="llm">Steps and reply draft (LLM)</button> <button data-a="comment" title="Internal comment, the customer won't see it">To internal comment</button></div><div id="sa-llm"></div>`;
      $('#sa-more').innerHTML = more;
    } catch (e) {
      body().textContent = 'Error: ' + e.message;
    }
  }

  async function metrics(code) {
    const sel = `feed=~"${code}\\\\..*"`;
    const q = (off) => `sum by (feed,error_type)(increase(gateway_provider_http_call_duration_seconds_count{${sel}}[24h]${off}))`;
    const [now, prev] = await Promise.all([prom(q('')), prom(q(' offset 7d'))]);
    const agg = (rows) => {
      const m = {};
      rows.forEach((r) => {
        const feed = r.metric.feed, et = r.metric.error_type || 'ok', v = +r.value[1];
        m[feed] = m[feed] || { ok: 0, err: 0, types: {} };
        if (et === 'ok') m[feed].ok += v; else { m[feed].err += v; m[feed].types[et] = (m[feed].types[et] || 0) + v; }
      });
      return m;
    };
    const a = agg(now), b = agg(prev);
    const feeds = Object.keys({ ...a, ...b }).sort();
    // feeds by 24h request volume — the busiest ones are used for per-feed SR
    state.metricFeeds = feeds.filter((fd) => a[fd]).sort((x, y) => (a[y].ok + a[y].err) - (a[x].ok + a[x].err));
    if (!feeds.length) return { html: 'No requests found for feeds ' + esc(code) + '.*' };
    const pct = (x) => (x.ok + x.err ? ((x.err / (x.ok + x.err)) * 100).toFixed(2) + '%' : '—');
    const rows = feeds.map((fd) => {
      const x = a[fd] || { ok: 0, err: 0, types: {} }, y = b[fd] || { ok: 0, err: 0 };
      const types = Object.entries(x.types).map(([k, v]) => `${k} ${Math.round(v)}`).join(', ');
      return `<tr><td>${esc(fd)}</td><td>${Math.round(x.ok + x.err)}</td><td>${pct(x)}</td><td>${pct(y)}</td><td style="color:#6b778c">${esc(types)}</td></tr>`;
    }).join('');
    state.metricsText = feeds.map((fd) => { const x = a[fd] || { ok: 0, err: 0 }, y = b[fd] || { ok: 0, err: 0 }; return `${fd}: ${Math.round(x.ok + x.err)} calls/24h, errors ${pct(x)} (week ago ${pct(y)})`; }).join('\n');
    return { html: `<table style="width:100%;border-collapse:collapse;font-size:12px"><tr style="text-align:left;color:#6b778c"><th>feed</th><th>req.</th><th>errors</th><th>-7d</th><th>types</th></tr>${rows}</table>` };
  }

  // ---------- Grafana: sign-in and links ----------
  const promQuery = (code) => `sum by (feed,error_type)(increase(gateway_provider_http_call_duration_seconds_count{feed=~"${code}\\\\..*"}[1h]))`; // PromQL needs a double backslash: "ABC\\..*"
  const exploreUrl = (code) => CFG.grafanaBase + '/explore?orgId=1&left=' + encodeURIComponent(JSON.stringify({ datasource: CFG.promUid, queries: [{ refId: 'A', expr: promQuery(code), datasource: { uid: CFG.promUid } }], range: { from: 'now-24h', to: 'now' } }));
  function grafanaHtml(m, code) {
    const link = code ? ` <a href="${esc(exploreUrl(code))}" target="_blank">Grafana chart ↗</a>` : '';
    if (!code) return section('Grafana', 'Supplier not set — metrics are not collected.');
    if (m && !m.error) return section('Grafana (gateway, 24 h / a week ago)', m.html + '<div style="margin-top:4px">' + link + '</div>');
    const st = m && m.error && m.error.match(/HTTP (\d+)/);
    if (st && (st[1] === '401' || st[1] === '403')) {
      return section('Grafana', `No Grafana session (response ${st[1]}). The script uses your Grafana cookies, so you need to sign in once.<div style="margin-top:6px"><button data-a="grafana-login">Sign in to Grafana</button> <button data-a="grafana-retry">Retry</button>${link}</div><div style="color:#6b778c;margin-top:4px">After signing in, come back to this tab — metrics will load automatically. If 401 persists: Tampermonkey → Settings → "Advanced" mode → Security → "Allow scripts to access cookies" = All.</div>`);
    }
    return section('Grafana', 'no data: ' + esc(m && m.error) + ' (check VPN).' + link);
  }
  function grafanaLogin() {
    window.open(CFG.grafanaBase + '/login', '_blank');
    const onFocus = () => { window.removeEventListener('focus', onFocus); retryMetrics(); };
    window.addEventListener('focus', onFocus);
  }
  async function retryMetrics() {
    const box = $('#sa-grafana');
    if (!box || !state.supplier) return;
    box.innerHTML = section('Grafana', 'Loading…');
    let m;
    try { m = await metrics(state.supplier); } catch (e) { m = { error: e.message }; }
    state.metrics = m;
    box.innerHTML = grafanaHtml(m, state.supplier);
  }

  // ---------- Tableau (supplier SR) ----------
  const tableauViewUrl = () => `${CFG.tableauBase}/#/views/${CFG.tableauViews.srSupplier}`;
  function tableauCSV(view, params = {}) {
    const qs = Object.entries(params).map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v)).join('&');
    const url = `${CFG.tableauBase}/views/${view}.csv${qs ? '?' + qs : ''}`;
    return new Promise((res, rej) => GM_xmlhttpRequest({
      method: 'GET', url, anonymous: false, timeout: 45000,
      onload: (r) => {
        const text = r.responseText || '';
        // without a session Tableau returns the sign-in page (HTML) or 401/403
        if (r.status === 401 || r.status === 403 || /<html|<!doctype/i.test(text.slice(0, 300))) { const e = new Error('HTTP 401 no Tableau session'); e.status = 401; return rej(e); }
        if (r.status < 200 || r.status >= 300) { const e = new Error('HTTP ' + r.status + ' ' + view); e.status = r.status; return rej(e); }
        res(parseCSV(text));
      },
      onerror: () => rej(new Error('network ' + url)), ontimeout: () => rej(new Error('timeout ' + view)),
    }));
  }
  // Supplier SR: rows "period, supplier_booking_outcome, booking_attempts, % of Total errors_cnt" by week
  async function srWeeks(params) {
    const rows = await tableauCSV(CFG.tableauViews.srSupplier, params);
    const per = {};
    rows.slice(1).forEach(([period, outcome, attempts]) => {
      if (!period || !outcome) return;
      const n = toNum(attempts) || 0;
      const p = (per[period] = per[period] || { total: 0, ok: 0, out: {} });
      p.total += n;
      if (/^ok$/i.test(outcome)) p.ok += n; else p.out[outcome] = (p.out[outcome] || 0) + n;
    });
    const ord = (d) => { const [dd, mm, yy] = String(d).split('.'); return +yy * 1e4 + +mm * 100 + +dd; };
    return Object.keys(per).sort((x, y) => ord(x) - ord(y)).map((k) => ({ period: k, ...per[k], sr: per[k].total ? per[k].ok / per[k].total : null }));
  }
  async function tableau(code, feedsInText = [], metricsPromise = null) {
    const lines = [];
    let html = '';
    // 1) Supplier SR — last 4 weeks (also checks the session: 401 is rethrown)
    const [weeks0, days] = await Promise.all([
      srWeeks({ booking_supplier: code }),
      srWeeks({ booking_supplier: code, 'Period 1': 'day' }).catch(() => []),
    ]);
    const weeks = weeks0.slice(-4);
    const lastDay = days.length ? days[days.length - 1].period : null;
    if (lastDay) {
      const [dd, mm, yy] = lastDay.split('.'); const lag = Math.floor((Date.now() - Date.parse(`${yy}-${mm}-${dd}`)) / 864e5);
      html += `<div style="color:${lag > 3 ? '#de350b' : '#6b778c'};font-size:12px">Supplier SR data up to ${esc(lastDay)}${lag > 3 ? ` — ${lag} days behind, the last week may be incomplete` : ''}.</div>`;
      lines.push(`Supplier SR data until ${lastDay}`);
    }
    if (weeks.length) {
      const outs = [...new Set(weeks.flatMap((w) => Object.keys(w.out)))].sort((x, y) => (weeks[weeks.length - 1].out[y] || 0) - (weeks[weeks.length - 1].out[x] || 0)).slice(0, 4);
      html += `<div>Supplier SR, ${esc(code)}, by week (share of booking attempts):</div><table style="width:100%;border-collapse:collapse;font-size:12px"><tr style="text-align:left;color:#6b778c"><th>week of</th><th>attempts</th><th>SR</th>${outs.map((o) => `<th>${esc(o.replace(/^Core_/, ''))}</th>`).join('')}</tr>` +
        weeks.map((w) => `<tr><td>${esc(w.period)}</td><td>${w.total}</td><td><b>${pctTxt(w.sr)}</b></td>${outs.map((o) => `<td>${pctTxt(w.total ? (w.out[o] || 0) / w.total : null)}</td>`).join('')}</tr>`).join('') + '</table>';
      lines.push(`Supplier SR ${code} by week: ` + weeks.map((w) => `${w.period} SR ${pctTxt(w.sr)} (${w.total} attempts; ${Object.entries(w.out).sort((x, y) => y[1] - x[1]).slice(0, 3).map(([o, n]) => `${o} ${pctTxt(n / w.total)}`).join(', ')})`).join(' | '));
    } else html += `<div>No booking attempts for ${esc(code)} in the supplier SR view for the dashboard period.</div>`;

    // 2) Supplier SR per feed — last and previous week
    // order: feeds from the ticket text, then the busiest ones from Grafana
    if (metricsPromise) { try { await metricsPromise; } catch (e) {} }
    let feeds = [...feedsInText, ...(state.metricFeeds || [])];
    feeds = [...new Set(feeds.filter((fd) => fd.startsWith(code + '.') && !/\.TEST$/.test(fd)))].slice(0, 10);
    if (feeds.length) {
      const res = await Promise.all(feeds.map((fd) => srWeeks({ booking_supplier_feed: fd }).then((w) => [fd, w.slice(-2)]).catch(() => [fd, []])));
      const withData = res.filter(([, w]) => w.length);
      if (withData.length) {
        html += `<div style="margin-top:6px">By feed:</div><table style="width:100%;border-collapse:collapse;font-size:12px"><tr style="text-align:left;color:#6b778c"><th>feed</th><th>attempts</th><th>SR</th><th>prev. week</th></tr>` +
          withData.map(([fd, w]) => { const cur = w[w.length - 1], prev = w.length > 1 ? w[0] : null; lines.push(`${fd}: week ${cur.period} SR ${pctTxt(cur.sr)} (${cur.total} attempts), previous ${prev ? pctTxt(prev.sr) : '—'}`); return `<tr style="${feedsInText.includes(fd) ? 'font-weight:600' : ''}"><td>${esc(fd)}</td><td>${cur.total}</td><td>${pctTxt(cur.sr)}</td><td>${prev ? pctTxt(prev.sr) : '—'}</td></tr>`; }).join('') + '</table>';
      } else html += `<div style="color:#6b778c;margin-top:4px">No booking attempts in the supplier SR view for feeds ${esc(feeds.join(', '))} (new feed or no bookings in the period).</div>`;
    } else html += '<div style="color:#6b778c;margin-top:4px">Feed list is unknown (no Grafana data and no feeds in the ticket text) — per-feed SR is not collected.</div>';

    // 3) THURSDAY / MONDAY FEED PERFORMANCE — extra, collapsed
    const perf = async (view) => {
      const rows = await tableauCSV(view);
      const m = {};
      rows.slice(1).forEach(([feed, measure, v]) => { if (!feed || !feed.startsWith(code + '.')) return; (m[feed] = m[feed] || {})[measure] = toNum(v); });
      return m;
    };
    const [thu, mon] = await Promise.all([perf(CFG.tableauViews.thursday).catch(() => ({})), perf(CFG.tableauViews.monday).catch(() => ({}))]);
    const pf = [...new Set([...Object.keys(thu), ...Object.keys(mon)])].sort();
    const pick = (o, re) => o[Object.keys(o).find((k) => re.test(k))];
    html += `<details style="margin-top:6px"><summary>THURSDAY / MONDAY FEED PERFORMANCE (${pf.length ? pf.length + ' feeds' : 'no feeds'})</summary>` +
      (pf.length ? `<table style="width:100%;border-collapse:collapse;font-size:12px"><tr style="text-align:left;color:#6b778c"><th>feed</th><th>SR Thu</th><th>OK</th><th>errors</th><th>SR Mon</th></tr>` +
        pf.map((fd) => { const t = thu[fd] || {}, mo = mon[fd] || {}; return `<tr><td>${esc(fd)}</td><td>${pctTxt(pick(t, /success rate/i))}</td><td>${pick(t, /^ok$/i) ?? '—'}</td><td>${pick(t, /error/i) ?? '—'}</td><td>${pctTxt(pick(mo, /success rate/i))}</td></tr>`; }).join('') + '</table>' : '') +
      '<div style="color:#6b778c;font-size:11px">Only feeds with a low SR get into these reports.</div></details>';
    html += `<div style="margin-top:4px"><a href="${CFG.tableauBase}/#/views/${CFG.tableauViews.srSupplier}" target="_blank">Supplier SR ↗</a></div>`;
    state.tableauText = lines.join('\n');
    return { html };
  }
  function tableauHtml(t, code) {
    const link = ` <a href="${esc(tableauViewUrl())}" target="_blank">Supplier SR ↗</a>`;
    if (!code) return section('Tableau', 'Supplier not set — data is not collected.');
    if (t && !t.error) return section('Tableau — Supplier SR', t.html);
    if (t && (t.status === 401 || t.status === 403)) {
      return section('Tableau', `No Tableau session. Sign in once — the script will use your cookies.<div style="margin-top:6px"><button data-a="tableau-login">Sign in to Tableau</button> <button data-a="tableau-retry">Retry</button>${link}</div><div style="color:#6b778c;margin-top:4px">After signing in, come back to this tab — data will load automatically.</div>`);
    }
    return section('Tableau', 'no data: ' + esc(t && t.error) + ' (check VPN).' + link);
  }
  function tableauLogin() {
    window.open(tableauViewUrl(), '_blank');
    const onFocus = () => { window.removeEventListener('focus', onFocus); retryTableau(); };
    window.addEventListener('focus', onFocus);
  }
  async function retryTableau() {
    const box = $('#sa-tableau');
    if (!box || !state.supplier) return;
    box.innerHTML = section('Tableau', 'Loading…');
    let t;
    try { t = await tableau(state.supplier, state.feedsInText || [], null); } catch (e) { t = { error: e.message, status: e.status }; }
    state.tableau = t;
    box.innerHTML = tableauHtml(t, state.supplier);
  }

  // ---------- Type / SubType / Source hint ----------
  const val = (v) => (v == null ? '' : Array.isArray(v) ? v.map(val).filter(Boolean).join(', ') : typeof v === 'object' ? strip(v.value || v.name || v.label || '') : strip(v));
  // keywords (English and Russian — tickets come in both) -> SubType name substring (checked against the reference built from history)
  const RULES = [
    [/i\/s flag|splitter/i, 'Splitter'],
    [/new .*feed|create .*feed|new feed/i, 'Create feed'],
    [/credential|password|api ?key|кред/i, 'credentials'],
    [/\bttl\b|cache/i, 'TTL'],
    [/content download|download content|static download/i, 'Content Downloading'],
    [/content job/i, 'Content Job'],
    [/log(s)? (search|unload)|выгрузи.*лог|\blogs?\b.*(request|booking|search)/i, 'Logs unloading'],
    [/reply .*email|answer .*email|email from|письм/i, 'Email'],
    [/tech(nical)? agreement|nda|contract/i, 'Tech agreement'],
    [/consult|how to|question/i, 'Consultation'],
    [/booking|cancel|отмен|брон/i, 'Booking'],
    [/static|content|hotel(s)? (list|data)|giata|mapping/i, 'content'],
  ];
  async function loadHistory() {
    const ck = 'saHist2';
    try { const c = JSON.parse(sessionStorage.getItem(ck) || 'null'); if (c && Date.now() - c.t < 6 * 3600e3) return c.d; } catch (e) {}
    const fl = ['summary', CFG.typeField, CFG.subtypeField, CFG.sourceField, CFG.linkField].join(',');
    const jql = `project = SUP AND cf[10003] is not EMPTY AND created >= -180d ORDER BY created DESC`;
    const out = [];
    for (let start = 0; start < 400; start += 100) {
      const r = await jira(`/rest/api/2/search?maxResults=100&startAt=${start}&fields=${fl}&jql=` + encodeURIComponent(jql));
      r.issues.forEach((i) => out.push({ k: i.key, s: i.fields.summary || '', t: val(i.fields[CFG.typeField]), st: val(i.fields[CFG.subtypeField]), src: val(i.fields[CFG.sourceField]), ln: val(i.fields[CFG.linkField]) }));
      if (r.issues.length < 100) break;
    }
    try { sessionStorage.setItem(ck, JSON.stringify({ t: Date.now(), d: out })); } catch (e) {}
    return out;
  }
  const STOP = new Set('please check reply back with from this that have need feed feeds hotel hotels issue description here slack attachments link subtype other tpp the and for are attaching well also could you'.split(' '));
  const toks = (t) => new Set(String(t).toLowerCase().replace(/\[[^\]]*\]/g, ' ').replace(/[a-z0-9]{3}\.[a-z0-9_]+/g, ' ').split(/[^a-zа-яё0-9\/]+/).filter((w) => w.length > 3 && !STOP.has(w)));
  const linkKind = (u) => (/slack\.com/.test(u) ? 'slack' : /mail\.google|gmail|outlook|@/.test(u) ? 'email' : /tracker/.test(u) ? 'tracker' : u ? 'other' : 'none');
  async function fieldHints(is) {
    const f = is.fields;
    const hist = await loadHistory();
    if (!hist.length) return { html: 'No history for hints.' };
    const text = (f.summary || '') + ' ' + (f.description || '');
    const subtypes = [...new Set(hist.map((h) => h.st).filter(Boolean))];
    const pairCount = {}; hist.forEach((h) => { if (h.st) { const k = h.t + '||' + h.st; pairCount[k] = (pairCount[k] || 0) + 1; } });
    const typeOf = (st) => { let best = '', n = 0; for (const [k, c] of Object.entries(pairCount)) { const [t, s] = k.split('||'); if (s === st && c > n) { best = t; n = c; } } return best; };
    const votes = {}; const why = {};
    const add = (st, w, reason) => { if (!st) return; votes[st] = (votes[st] || 0) + w; (why[st] = why[st] || []).push(reason); };
    // 1) SubType from the Slack form in the description
    const fm = (f.description || '').match(/SubType:\s*([^\n\r]+)/i);
    if (fm) { const v = fm[1].trim().toLowerCase(); const hit = subtypes.find((s) => s.toLowerCase() === v) || subtypes.find((s) => v.length > 4 && s.toLowerCase().includes(v)); if (hit && !/^other$/i.test(v)) add(hit, 5, 'set in the form'); }
    // 2) keyword rules
    RULES.forEach(([re, sub]) => { if (re.test(text)) { const hit = subtypes.filter((s) => s.toLowerCase().includes(sub.toLowerCase())); hit.slice(0, 2).forEach((h) => add(h, 3 / hit.slice(0, 2).length, 'keywords "' + (text.match(re) || [''])[0].slice(0, 25) + '"')); } });
    // 3) tickets with a similar summary
    const me = toks(text);
    const sim = hist.filter((h) => h.k !== is.key).map((h) => { const o = toks(h.s); let n = 0; o.forEach((w) => { if (me.has(w)) n++; }); return { h, sc: n / Math.sqrt((o.size || 1) * (me.size || 1)) }; }).filter((x) => x.sc > 0.15).sort((a, b) => b.sc - a.sc).slice(0, 12);
    sim.forEach(({ h, sc }) => add(h.st, sc * 2, h.k));
    const ranked = Object.entries(votes).sort((a, b) => b[1] - a[1]).slice(0, 3);
    // Source by link type
    const kind = linkKind(val(f[CFG.linkField]) || (/description from slack/i.test(f.description || '') ? 'slack.com' : ''));
    const srcCount = {}; hist.filter((h) => h.src && linkKind(h.ln) === kind).forEach((h) => { srcCount[h.src] = (srcCount[h.src] || 0) + 1; });
    const srcBest = Object.entries(srcCount).sort((a, b) => b[1] - a[1])[0];
    const curT = val(f[CFG.typeField]), curS = val(f[CFG.subtypeField]), curSrc = val(f[CFG.sourceField]);
    const fmtWhy = (arr) => { const keys = arr.filter((x) => /^SUP-\d+$/.test(x)); const rest = [...new Set(arr.filter((x) => !/^SUP-\d+$/.test(x)))]; return [...rest, keys.length ? 'similar: ' + keys.slice(0, 3).map((k) => `<a href="/browse/${k}" target="_blank">${k}</a>`).join(', ') : ''].filter(Boolean).join('; '); };
    state.hintText = ranked.length ? `Type: ${typeOf(ranked[0][0])}; SubType: ${ranked[0][0]}; Source: ${srcBest ? srcBest[0] : '?'}` : '';
    let html = '';
    if (ranked.length) {
      const [st0] = ranked[0];
      html += `<div><b>Type:</b> ${esc(typeOf(st0) || '?')}${curT ? ' <span style="color:#6b778c">(now: ' + esc(curT) + ')</span>' : ' <span style="color:#de350b">— empty</span>'}</div>`;
      html += `<div><b>SubType:</b> ${esc(st0)}${curS ? ' <span style="color:#6b778c">(now: ' + esc(curS) + ')</span>' : ' <span style="color:#de350b">— empty</span>'}<br><span style="color:#6b778c">why: ${fmtWhy(why[st0])}</span></div>`;
      if (ranked.length > 1) html += `<div style="color:#6b778c;margin-top:2px">other options: ${ranked.slice(1).map(([s]) => esc(typeOf(s) + ' / ' + s)).join('; ')}</div>`;
    } else html += '<div>No confident Type/SubType hint — choose using the <a href="https://wiki.example.com/pages/viewpage.action?pageId=CHECKLIST_PAGE_ID" target="_blank">checklist</a>.</div>';
    html += `<div style="margin-top:4px"><b>Source:</b> ${esc(srcBest ? srcBest[0] : 'not detected')} <span style="color:#6b778c">(link: ${esc(kind)})</span>${curSrc ? ' <span style="color:#6b778c">(now: ' + esc(curSrc) + ')</span>' : ' <span style="color:#de350b">— empty</span>'}</div>`;
    return { html };
  }

  async function similar(key, supplierKeys, summary, suppliers = []) {
    const parts = [`project = SUP`, `key != ${key}`, `resolution is not EMPTY`, `created >= -${CFG.similarDays}d`];
    const generic = suppliers.length && suppliers.every((s) => /^(Other|General)$/i.test(s));
    if (supplierKeys.length && !generic) parts.push(`"Suppliers" in (${supplierKeys.map((s) => `"${s}"`).join(',')})`);
    else if (summary) parts.push(`text ~ "${summary.replace(/["\\\[\]]/g, ' ').slice(0, 60)}"`);
    const jql = parts.join(' AND ') + ' ORDER BY resolutiondate DESC';
    let res;
    try { res = await jira('/rest/api/2/search?maxResults=10&fields=summary,resolutiondate,comment&jql=' + encodeURIComponent(jql)); }
    catch (e) { // the Suppliers field may not be searchable by name — fall back to text search
      res = await jira('/rest/api/2/search?maxResults=10&fields=summary,resolutiondate,comment&jql=' + encodeURIComponent(`project = SUP AND key != ${key} AND resolution is not EMPTY AND text ~ "${(suppliers[0] || summary || '').replace(/["\\]/g, ' ').slice(0, 40)}" ORDER BY resolutiondate DESC`));
    }
    // filter out tickets with another supplier's code in the summary (e.g. "[ABC]" or "ABC.B2C_…" in an XYZ ticket)
    const code = (suppliers[0] || '').split(':').pop().trim();
    const foreign = (s) => {
      if (!code) return false;
      const tags = [...(s.match(/\[([A-Z0-9]{3})(?=[\]:\s/,])/g) || []), ...(s.match(/\b([A-Z0-9]{3})\.[A-Z0-9_]{3,}/g) || [])].map((t) => t.replace(/^\[/, '').slice(0, 3));
      return tags.length > 0 && !tags.includes(code);
    };
    const issues = res.issues.filter((i) => !foreign(i.fields.summary || '')).slice(0, 5);
    if (!issues.length) return { html: 'Nothing found.' };
    state.similarText = issues.map((i) => { const c = (i.fields.comment.comments || []).slice(-1)[0]; return `${i.key} ${i.fields.summary} :: ${c ? c.body.replace(/\s+/g, ' ').slice(0, 300) : ''}`; }).join('\n');
    return {
      html: issues.map((i) => {
        const c = (i.fields.comment.comments || []).slice(-1)[0];
        return `<div style="margin-bottom:6px"><a href="/browse/${i.key}" target="_blank">${i.key}</a> ${esc(i.fields.summary)}<br><span style="color:#6b778c">${esc(c ? c.body.replace(/\s+/g, ' ').slice(0, 220) : '')}</span></div>`;
      }).join(''),
    };
  }

  let faqCache = null;
  async function loadFaq() {
    if (faqCache) return faqCache;
    const t = await gm('GET', `${CFG.docsBase}/rest/api/content/${CFG.faqPageId}?expand=body.storage`);
    const html = JSON.parse(t).body.storage.value;
    const d = document.createElement('div'); d.innerHTML = html;
    const items = [];
    d.querySelectorAll('h3').forEach((h) => {
      let n = h.nextElementSibling, ans = '', notes = '';
      while (n && n.tagName !== 'H3' && n.tagName !== 'H2') {
        if (n.tagName === 'BLOCKQUOTE') ans = n.innerText.trim();
        if (n.tagName === 'UL') notes = n.innerText.trim();
        n = n.nextElementSibling;
      }
      items.push({ q: h.innerText.trim(), ans, notes });
    });
    faqCache = items;
    return items;
  }
  // FAQ topic -> keywords in the ticket (English and Russian)
  const KW = {
    'success rate': ['success rate', ' sr ', 'success ratio', 'конверс', 'her', 'fail', 'ошибк'],
    'her': ['her', 'reprice', 'репрайс', 'empty', 'soldout', 'sold out'],
    'prebook': ['prebook', 'ratedetails', 'пребук', 'rate update'],
    'alert': ['alert', 'алерт', 'suspension', 'ban', 'бан', 'warning'],
    'logs': ['log', 'лог', 'rq', 'rs', 'curl', 'dispute', 'диспут'],
    'price on prebook': ['price', 'цена', 'mismatch', 'higher'],
    'whitelist': ['ip', 'whitelist', 'allowlist', 'вайтлист', '403', 'forbidden'],
    'credentials': ['credential', 'password', 'api key', 'apikey', 'кред', 'token', 'rotation'],
    'support address': ['email address', 'contact', 'адрес', 'maintenance', 'downtime'],
    'static': ['static', 'статик', 'content', 'контент', 'hotels', 'ftp', 'download', 'new hotels', 'giata'],
    'important_info': ['important', 'free text', 'remark'],
    'mapping': ['mapping', 'маппинг', 'мэппинг', 'room type', 'meal', 'категор', 'питани'],
    'taxes': ['tax', 'налог', 'fee'],
    'cancellation': ['cancellation', 'отмен', 'utc', 'timezone', 'deadline', 'penalt'],
    'restrictions': ['rooms', 'multiroom', 'мультирум', 'children', 'дет', 'age', 'возраст', 'occupancy'],
    'beds': ['bed', 'кроват', 'extra bed', 'доп'],
    'go live': ['go live', 'go-live', 'launch', 'запуск', 'certification', 'test booking', 'тестов'],
    'availability is low': ['availability', 'доступност', 'no rates', 'low'],
    'changing our api': ['migration', 'миграц', 'new version', 'api change', 'документац', 'endpoint'],
  };
  async function faqMatches(text) {
    const items = await loadFaq();
    const t = ' ' + text.toLowerCase() + ' ';
    const has = (hay, k) => (/^[\x00-\x7f]+$/.test(k) ? new RegExp('(^|[^a-z])' + k.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '([^a-z]|$)').test(hay) : hay.includes(k));
    const scored = items.map((it) => {
      const ql = it.q.toLowerCase();
      let s = 0;
      for (const [topic, kws] of Object.entries(KW)) if (has(ql, topic)) s += kws.filter((k) => has(t, k)).length;
      return { ...it, s };
    }).filter((x) => x.s > 0).sort((a, b) => b.s - a.s).slice(0, 3);
    state.faqText = scored.map((x) => `Q: ${x.q}\nTemplate: ${x.ans}\nNotes: ${x.notes}`).join('\n\n');
    if (!scored.length) return { html: 'No matching entries. <a href="' + CFG.docsBase + '/pages/viewpage.action?pageId=' + CFG.faqPageId + '" target="_blank">Open FAQ</a>' };
    return {
      html: scored.map((x) => `<details style="margin-bottom:6px"><summary>${esc(x.q)}</summary><div style="white-space:pre-wrap;background:#f4f5f7;padding:6px;border-radius:4px;margin-top:4px">${esc(x.ans)}</div><div style="white-space:pre-wrap;color:#6b778c;margin-top:4px">${esc(x.notes)}</div></details>`).join(''),
    };
  }

  // ---------- LLM (optional) ----------
  async function runLLM() {
    const out = $('#sa-llm');
    const key = GM_getValue('llmKey', '');
    if (!key) { out.innerHTML = '<p style="color:#6b778c">LLM is off. Set the key in the Tampermonkey menu → "Support Assist: set LLM API key". Enable only if your company policy allows it.</p>'; return; }
    if (!state.issue) { out.textContent = 'Click "Collect" first.'; return; }
    out.textContent = 'Thinking…';
    const f = state.issue.fields;
    const comments = (f.comment.comments || []).slice(-8).map((c) => `${c.author.displayName}: ${c.body.replace(/\s+/g, ' ').slice(0, 600)}`).join('\n');
    const prompt = `You are assisting an Integration Support Manager at a travel-tech company. Answer strictly in this format:
1) Likely cause (1–3 sentences, with a note on your confidence).
2) Check steps (numbered list, concrete: testtool, log viewer, Grafana, Tableau, CRM, hotel config).
3) Reply draft in the language of the conversation with the supplier/customer (no internal links, credentials or internal system names).
Do not invent facts that are not in the data; if data is missing, say so.

Ticket ${state.key}: ${f.summary}
Description: ${(f.description || '').slice(0, 3000)}
Latest comments:
${comments}

Grafana metrics:
${state.metricsText || 'none'}

Tableau (supplier SR, by week and by feed):
${state.tableauText || 'none'}

Similar resolved tickets:
${state.similarText || 'none'}

Matching FAQ entries:
${state.faqText || 'none'}`;
    try {
      const t = await gm('POST', 'https://api.anthropic.com/v1/messages', JSON.stringify({ model: GM_getValue('llmModel', CFG.llmModel), max_tokens: 1500, messages: [{ role: 'user', content: prompt }] }), {
        'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true',
      });
      const j = JSON.parse(t);
      state.llm = (j.content || []).map((c) => c.text || '').join('\n');
      out.innerHTML = `<div style="white-space:pre-wrap;background:#f4f5f7;padding:8px;border-radius:4px;margin-top:6px">${esc(state.llm)}</div>`;
    } catch (e) { out.textContent = 'LLM: ' + e.message; }
  }

  // ---------- internal comment (only on click) ----------
  async function postComment() {
    if (!state.key) { alert('Click "Collect" first.'); return; }
    const text = [
      `Support Assist — context (${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC)`,
      state.metricsText ? `Grafana, 24h:\n${state.metricsText}` : '',
      state.tableauText ? `Tableau (supplier SR):\n${state.tableauText}` : '',
      state.similarText ? `Similar resolved:\n${state.similarText}` : '',
      state.faqText ? `FAQ:\n${state.faqText.split('\n\n').map((b) => b.split('\n')[0]).join('\n')}` : '',
      state.llm ? `Suggested steps / draft:\n${state.llm}` : '',
    ].filter(Boolean).join('\n\n');
    if (!confirm('Add an INTERNAL comment (the customer won\'t see it)?\n\n' + text.slice(0, 800) + (text.length > 800 ? '…' : ''))) return;
    try {
      await jira(`/rest/servicedeskapi/request/${state.key}/comment`, { method: 'POST', body: JSON.stringify({ body: text, public: false }) });
      alert('Done: internal comment added.');
    } catch (e) { alert('Failed: ' + e.message); }
  }

  // ---------- start ----------
  const ensure = () => { if (issueKey()) panel(); };
  ensure();
  new MutationObserver(() => ensure()).observe(document.body, { childList: true, subtree: false });
})();
