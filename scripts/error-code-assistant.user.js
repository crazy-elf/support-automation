// ==UserScript==
// @name         Error-code assistant for unknown supplier errors
// @namespace    example.supply.unknown-errors
// @version      1.0.0
// @description  On an order log page, suggests an error code (name, regex, group, flags) following the team's rules, shows ACTIVE codes that already match, opens a pre-filled "add code" form and helps run the test. On an error code page, warns about a disabled code and copies a row for the tracking sheet.
// @match        https://admin.example.com/admin/monitoring/orderlogpartitioned/*/change/*
// @match        https://admin.example.com/admin/monitoring/errorcode/*
// @match        https://admin2.example.com/admin/monitoring/orderlogpartitioned/*/change/*
// @match        https://admin2.example.com/admin/monitoring/errorcode/*
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_setClipboard
// @grant        GM_addStyle
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  // ---------- shared settings ----------
  const GROUPS = { 1: 'Payment Error', 2: 'Supplier Error', 3: 'Suspected Fraud Error', 4: 'Other Error', 5: 'Non-blocking Error', 6: 'Soldout Error', 7: 'Internal Error' };
  const CACHE_KEY = 'ouh_codes_' + location.host;
  const CACHE_TTL_MS = 6 * 3600 * 1000; // the admin itself caches codes for 8 h
  const PENDING_KEY = 'ouh_pending_' + location.host;
  const BASE = location.origin + '/admin/monitoring';

  GM_addStyle(`
    #ouh{position:fixed;top:70px;right:12px;width:460px;max-height:85vh;overflow:auto;z-index:99999;
      background:#1e1f24;color:#e8e8e8;border:1px solid #444;border-radius:8px;padding:12px;font:12px/1.45 system-ui,sans-serif;box-shadow:0 6px 24px rgba(0,0,0,.4)}
    #ouh h3{margin:0 0 8px;font-size:14px;color:#fff}
    #ouh label{display:block;margin:6px 0 2px;color:#aaa}
    #ouh input,#ouh select,#ouh textarea{width:100%;box-sizing:border-box;background:#2a2c33;color:#fff;border:1px solid #555;border-radius:4px;padding:4px 6px;font:12px monospace}
    #ouh textarea{height:64px}
    #ouh .row{display:flex;gap:6px}#ouh .row>div{flex:1}
    #ouh button{margin:8px 6px 0 0;padding:5px 10px;border-radius:4px;border:0;background:#3b6fd6;color:#fff;cursor:pointer}
    #ouh button.sec{background:#555}
    #ouh .ok{color:#7bd88f}#ouh .bad{color:#ff7b7b}#ouh .warn{color:#ffcf66}
    #ouh .box{background:#2a2c33;border-radius:4px;padding:6px;margin-top:6px;word-break:break-all}
    #ouh .min{position:absolute;top:8px;right:10px;cursor:pointer;color:#aaa}
    .ouh-banner{padding:10px 14px;margin:10px 0;border-radius:6px;font-weight:600}
    .ouh-banner.bad{background:#5a1f1f;color:#ffd6d6}.ouh-banner.ok{background:#1f4a2a;color:#d6ffe0}
  `);

  // ---------- utilities ----------
  const $ = (s, r = document) => r.querySelector(s);
  const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const fieldText = (d, name) => {
    const el = d.querySelector('.field-' + name + ' .readonly') || d.querySelector('.field-' + name + ' textarea') || d.querySelector('.field-' + name);
    return el ? el.textContent.trim() : '';
  };
  const compact = resp => { try { return JSON.stringify(JSON.parse(resp)); } catch (e) { return (resp || '').replace(/\r?\n/g, ' '); } };
  const safeRe = s => { try { return new RegExp(s); } catch (e) { return null; } };

  // ---------- code cache (including is_active!) ----------
  async function loadCodes(force) {
    const c = GM_getValue(CACHE_KEY);
    if (!force && c && Date.now() - c.ts < CACHE_TTL_MS) return c.codes;
    const codes = []; const seen = new Set();
    for (let p = 0; p < 30; p++) {
      const html = await (await fetch(BASE + '/errorcode/?p=' + p, { credentials: 'include' })).text();
      const d = new DOMParser().parseFromString(html, 'text/html');
      const ths = [...d.querySelectorAll('#result_list thead th')].map(t => t.textContent.trim());
      const iSvc = ths.findIndex(t => /^Service/i.test(t)), iOp = ths.findIndex(t => /^Operation/i.test(t));
      const iCode = ths.findIndex(t => /^Code$/i.test(t)), iRe = ths.findIndex(t => /Reg exp/i.test(t)), iAct = ths.findIndex(t => /Is active/i.test(t));
      const rows = [...d.querySelectorAll('#result_list tbody tr')];
      let added = 0;
      rows.forEach(tr => {
        const cells = [...tr.querySelectorAll('th,td')];
        const a = tr.querySelector('a[href*="/change/"]'); const id = a && (a.getAttribute('href').match(/\/(\d+)\/change/) || [])[1];
        if (!id || seen.has(id)) return; seen.add(id); added++;
        const img = cells[iAct] && cells[iAct].querySelector('img');
        codes.push({ id, svc: cells[iSvc]?.textContent.trim(), op: cells[iOp]?.textContent.trim(), code: cells[iCode]?.textContent.trim(), re: cells[iRe]?.textContent.trim(), act: img ? /true|yes/i.test(img.alt || img.src) : null });
      });
      if (!added) break;
    }
    GM_setValue(CACHE_KEY, { ts: Date.now(), codes });
    return codes;
  }

  // ---------- parsing the order log response ----------
  function parseOrderlog(svc, op, resp) {
    const info = { svc, op, field: null, err: '', status: null, supplier: null, provider: null, slug: null, has404: false, truncated: false, prefix: null };
    let j = null; try { j = JSON.parse(resp); } catch (e) { }
    if (svc === 'core') {
      if (j && j.data) {
        // body is a JSON string like {"error":"..."}; take the inner error text
        let inner = '';
        try { const b = JSON.parse(j.data.body || ''); inner = b.error || ''; } catch (e) { inner = ((j.data.body || '').match(/"error"\s*:\s*"([^]*?)"\s*[,}]/) || [])[1] || ''; }
        info.err = (inner || j.data.error || '').trim();
        info.has404 = /404 Not Found/.test(j.data.http_status || '');
        info.slug = ((j.data.req || '').match(/provider_slug\\?":\\?"(\w+)/) || [])[1] || null;
      } else info.err = resp.slice(0, 500);
      return info;
    }
    if (j && j.status_info) {
      const si = j.status_info; info.status = j.status || si.status;
      info.field = si.book_error ? 'book_error' : si.cancel_error ? 'cancel_error' : si.status_error ? 'status_error' : null;
      // for provider_status/cancel, status_error is often more useful when there is no book_error
      if (op === 'provider_cancel' && si.cancel_error) info.field = 'cancel_error';
      info.err = info.field ? si[info.field] : '';
      info.supplier = si.supplier_id || null; info.provider = si.provider_id || null;
    } else {
      // truncated / invalid JSON
      const m = resp.match(/"(book_error|status_error|cancel_error)":\s*"([^]*?)(?:",\s*"|$)/);
      if (m) { info.field = m[1]; info.err = m[2]; }
      info.status = (resp.match(/"status":\s*"(\w+)"/) || [])[1] || null;
      info.supplier = (resp.match(/"supplier_id":\s*"(\w+)"/) || [])[1] || null;
      info.provider = (resp.match(/"provider_id":\s*"(\w+)"/) || [])[1] || null;
      info.truncated = !info.supplier;
    }
    const pm = (info.err || '').match(/^([A-Z0-9]{3}(?::[A-Z0-9]{3})?): (Book|Status|Cancel)/);
    info.prefix = pm ? pm[0] : null;
    return info;
  }

  // abbreviation: the platform (provider_id) if it differs from the supplier
  function abbrOf(info) {
    if (info.svc === 'core') return (info.slug || 'XXX').toUpperCase();
    const p = (info.provider || '').toUpperCase(), s = (info.supplier || '').toUpperCase();
    if (p && s && p !== s) return p;
    return s || p || (info.prefix ? info.prefix.slice(0, 3) : 'XXX');
  }

  // key error text -> regex fragment
  function keyRegex(err) {
    let t = (err || '').replace(/^[A-Z0-9]{3}(?::[A-Z0-9]{3})?: (Book|Status|Cancel)[^:]*:\s*/, '');
    // line breaks (real and escaped) break "." — split on them
    t = t.replace(/\\[rnt]|[\r\n\t]/g, '\u0000').replace(/ {2,}/g, ' ').trim();
    // variable parts -> placeholder
    t = t.replace(/https?:\/\/\S+/g, '\u0000')
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f-]{8,}/gi, '\u0000')
      .replace(/\b[0-9a-f]{16,}\b/gi, '\u0000')
      .replace(/\d+([.,]\d+)?/g, m => (m.length >= 3 || /[.,]/.test(m) ? '\u0000' : m));
    const parts = t.split('\u0000').map(s => s.trim()).filter(s => s.length >= 3);
    // take the most informative parts, up to ~90 characters in total
    let out = [], len = 0;
    for (const p of parts) { if (len > 90) break; const piece = p.slice(0, 90 - len); out.push(esc(piece.trim())); len += piece.length; }
    return out.join('.+') || esc(t.slice(0, 60));
  }

  function nameSuffix(info) {
    const m = { provider_book: 'Book', provider_cancel: 'Cancel', core_prebook: 'Prebook', core_reprice_altbook: 'RepriceAltbook', core_rebook: 'Rebook', core_reprice: 'Reprice' };
    if (info.op === 'provider_status') return info.field === 'book_error' ? 'BookStatus' : 'Status';
    return m[info.op] || info.op.replace(/(^|_)(\w)/g, (a, b, c) => c.toUpperCase());
  }

  function suggestName(info) {
    const txt = (info.err || '').replace(/^[A-Z0-9]{3}(?::[A-Z0-9]{3})?: (Book|Status|Cancel)[^:]*:\s*/, '');
    const http = txt.match(/\b(4\d\d|5\d\d)\b/);
    const words = txt.replace(/https?:\/\/\S+/g, ' ').replace(/[^A-Za-z ]/g, ' ').split(/\s+/)
      .filter(w => w.length > 2 && !/^(call|book|status|cancel|error|application|http|code|the|and|for|with|request|supplier|provider|err|transport|type|message)$/i.test(w)).slice(0, 3);
    const core = (http && !words.length ? http[1] : '') + words.map(w => w[0].toUpperCase() + w.slice(1).toLowerCase()).join('') || 'Error';
    const prefix = info.svc === 'core' && !info.slug ? 'Core' : abbrOf(info);
    return prefix + '_' + core + nameSuffix(info);
  }

  function suggestFlags(info) {
    const t = (info.err || '');
    const auth = /\b(401|403)\b|unauthori|forbidden|credential|invalid_client/i.test(t);
    if (info.svc === 'core') {
      if (['core_reprice', 'core_rebook', 'core_reprice_altbook'].includes(info.op)) return { group: 5, inc: 'false' };
      // includes Chinese "sold out" / "not obtained" phrases returned by some suppliers
      return { group: /sold|availab|allotment|price|not exist|not found|no longer|cancel polic|售罄|未获取/i.test(t) ? 6 : 2, inc: 'false' };
    }
    if (info.op === 'provider_status') return { group: 5, inc: 'false' };
    if (info.op === 'provider_cancel') return { group: 5, inc: 'true', autoCancel: auth ? 'false' : 'true' };
    // provider_book
    if (/card|vcc|payment could not/i.test(t)) return { group: 1, inc: 'false' };
    if (/dial tcp: lookup|no such host|server misbehaving|BadRequest|INVALID_PARAM|required|guest name|session has expired|credit limit|amount exceeds|NoMoneyNoHoney|not enough funds|past date|Parameters error/i.test(t)) return { group: 4, inc: 'false' };
    if (auth) return { group: 2, inc: 'false' };
    if (/availab|allotment|sold ?out|closed out|stop sales|price|no longer|not exist in the system|not found in quote|minimum stay|rates do not exist/i.test(t)) return { group: 6, inc: 'false' };
    return { group: 2, inc: /\b5\d\d\b|time-?out|deadline|EOF|connection|reset by peer|unexpected|duplicate|internal|unavailable/i.test(t) ? 'true' : 'false' };
  }

  function buildRegex(info) {
    const key = keyRegex(info.err);
    if (info.svc === 'core') {
      if (!info.slug) return 'error.+' + key;
      const s = info.slug.toLowerCase();
      return 'error.+' + key + '.+("' + s + '|"' + s.toUpperCase() + ')' + (info.has404 ? '.+404 Not Found' : '');
    }
    const head = (info.status === 'failed' ? 'failed.+' : '') + (info.field || 'error') + '.+';
    if (info.truncated && info.prefix) return head + '"' + esc(info.prefix) + '.+' + key;
    const a = abbrOf(info);
    return head + key + '.+("' + a + '|"' + a.toLowerCase() + ')';
  }

  // ---------- order log page ----------
  async function orderlogPage() {
    const olid = (location.pathname.match(/orderlogpartitioned\/(\d+)\/change/) || [])[1];
    const svc = fieldText(document, 'service'), op = fieldText(document, 'operation');
    const resp = fieldText(document, 'response_decompressed');
    const errCode = fieldText(document, 'error_code_url');
    if (!olid || !resp || resp === '-') { panel(`<h3>Unknown-error assistant</h3><div class="warn">Empty response — mark it as "no body" in the sheet.</div>`); return; }

    const info = parseOrderlog(svc, op, resp);
    const flags = suggestFlags(info);
    let raw = null;
    const v = $('.field-orderlog_response_view_url a');
    if (v) { try { raw = await (await fetch(v.href, { credentials: 'include' })).text(); } catch (e) { } }

    const p = panel(`
      <span class="min" id="ouh-x">✕</span>
      <h3>Unknown-error assistant · ${svc}/${op}</h3>
      <div>Current code: <b>${errCode || '-'}</b> · status: ${info.status || '-'} · field: ${info.field || '-'} · ${info.supplier || ''}${info.provider ? ' / ' + info.provider : ''}${info.truncated ? ' · <span class="warn">response truncated</span>' : ''}</div>
      <div class="box" id="ouh-err"></div>
      <label>Code</label><input id="ouh-code">
      <label>Reg exp</label><textarea id="ouh-re"></textarea>
      <div id="ouh-check"></div>
      <div class="row">
        <div><label>Group</label><select id="ouh-grp">${Object.entries(GROUPS).map(([k, n]) => `<option value="${k}">${n}</option>`).join('')}</select></div>
        <div><label>Inconsistence</label><select id="ouh-inc"><option value="false">No</option><option value="true">Yes</option></select></div>
      </div>
      <div class="row">
        <div><label>Can ignore in book</label><select id="ouh-ign"><option value="true">Yes</option><option value="false">No</option></select></div>
        <div><label>Auto cancel (cancel)</label><select id="ouh-ac"><option value="unknown">Unknown</option><option value="true">Yes</option><option value="false">No</option></select></div>
      </div>
      <div><b>Codes that already match</b> <span id="ouh-cache"></span></div>
      <div class="box" id="ouh-match">loading…</div>
      <button id="ouh-open">Open pre-filled form</button>
      <button class="sec" id="ouh-refresh">Refresh code cache</button>
      <div class="warn" style="margin-top:8px">Save the code only after validation. The admin "test" button does NOT take is_active into account.</div>
    `);
    $('#ouh-err', p).textContent = info.err || '(error text not found)';
    $('#ouh-code', p).value = suggestName(info);
    $('#ouh-re', p).value = buildRegex(info);
    $('#ouh-grp', p).value = String(flags.group);
    $('#ouh-inc', p).value = flags.inc;
    if (op === 'provider_cancel') $('#ouh-ac', p).value = flags.autoCancel || 'true';
    $('#ouh-x', p).onclick = () => p.remove();

    let codes = [];
    const check = () => {
      const reS = $('#ouh-re', p).value, re = safeRe(reS), code = $('#ouh-code', p).value.trim();
      const tgt = [compact(resp), raw].filter(Boolean);
      const selfOk = re && tgt.some(t => re.test(t));
      const dup = codes.find(c => c.code === code && c.svc === svc);
      $('#ouh-check', p).innerHTML =
        (re ? (selfOk ? '<span class="ok">✓ regex matches this order log</span>' : '<span class="bad">✗ regex does NOT match this order log</span>') : '<span class="bad">✗ invalid regex</span>') +
        (/\("?[A-Za-z0-9]{3}\|/.test(reS) && !/\("[A-Za-z0-9]{3}\|"/.test(reS) ? '<br><span class="warn">⚠ put " before the abbreviation: ("XXX|"xxx)</span>' : '') +
        (dup ? `<br><span class="bad">✗ name already taken: <a href="${BASE}/errorcode/${dup.id}/change/" target="_blank">${dup.id}</a></span>` : '');
    };
    ['#ouh-re', '#ouh-code'].forEach(s => $(s, p).addEventListener('input', check));

    const renderMatches = () => {
      const tgt = [compact(resp), raw].filter(Boolean);
      const m = codes.filter(c => c.svc === svc && c.op === op && !/^Booker_/.test(c.code)).filter(c => { const r = safeRe(c.re); return r && tgt.some(t => r.test(t)); });
      $('#ouh-match', p).innerHTML = m.length ? m.map(c => `<div>${c.act ? '<span class="ok">● active</span>' : '<span class="bad">● DISABLED</span>'} <a href="${BASE}/errorcode/${c.id}/change/" target="_blank">${c.id}</a> ${c.code}</div>`).join('') +
        (m.some(c => c.act) ? '<div class="ok" style="margin-top:4px">An active code exists → mark "already exists" in the sheet (verify with test).</div>' : '<div class="warn" style="margin-top:4px">No active matches → a new code is needed.</div>')
        : '<span class="warn">No matches → a new code is needed.</span>';
      const ts = (GM_getValue(CACHE_KEY) || {}).ts; $('#ouh-cache', p).textContent = ts ? '(cache ' + new Date(ts).toLocaleTimeString() + ', ' + codes.length + ' codes)' : '';
      check();
    };
    codes = await loadCodes(false); renderMatches();
    $('#ouh-refresh', p).onclick = async () => { $('#ouh-match', p).textContent = 'loading…'; codes = await loadCodes(true); renderMatches(); };

    $('#ouh-open', p).onclick = () => {
      const q = new URLSearchParams({
        service: svc, operation: op, code: $('#ouh-code', p).value.trim(), reg_exp: $('#ouh-re', p).value,
        error_code_group: $('#ouh-grp', p).value, is_can_ignore_in_provider_book: $('#ouh-ign', p).value,
        create_order_status_inconsistence: $('#ouh-inc', p).value, need_action: 'unknown', is_active: 'on',
        is_auto_cancel_allowed: op === 'provider_cancel' ? $('#ouh-ac', p).value : 'unknown'
      });
      GM_setValue(PENDING_KEY, { olid, code: $('#ouh-code', p).value.trim(), ts: Date.now() });
      window.open(BASE + '/errorcode/add/?' + q.toString(), '_blank');
    };
  }

  // ---------- error code page ----------
  function errorcodePage() {
    const form = [...document.querySelectorAll('form')].find(f => f.querySelector('[name=code]'));
    if (!form) return;
    const isAdd = /\/errorcode\/add\//.test(location.pathname);
    const id = (location.pathname.match(/errorcode\/(\d+)\/change/) || [])[1];
    const g = n => { const e = form.querySelector('[name=' + n + ']'); if (!e) return ''; if (e.type === 'checkbox') return e.checked; if (e.tagName === 'SELECT') return (e.options[e.selectedIndex] || {}).text || ''; return e.value; };
    const content = $('#content') || document.body;

    if (isAdd) {
      const b = document.createElement('div'); b.className = 'ouh-banner ok';
      b.textContent = 'Form pre-filled by the assistant. Check the fields and click "Save and continue editing" — after saving, the assistant will put the order log into the test field.';
      content.prepend(b); return;
    }

    // disabled code warning
    const active = g('is_active');
    const ban = document.createElement('div');
    ban.className = 'ouh-banner ' + (active ? 'ok' : 'bad');
    ban.textContent = active ? 'Code is active.' : '⚠ Code is DISABLED (is_active = false). The test button will still show "matches", but the system will not assign this code.';
    content.prepend(ban);

    // put the order log into the test field after creation
    const pend = GM_getValue(PENDING_KEY);
    const inp = $('#id_order_log_id');
    if (pend && inp && pend.code === g('code') && Date.now() - pend.ts < 30 * 60 * 1000) {
      inp.value = pend.olid;
      const hint = document.createElement('div'); hint.className = 'ouh-banner ok';
      hint.textContent = 'Order log ' + pend.olid + ' is in the test field — click "test".';
      inp.closest('form').prepend(hint);
    }
    const msg = [...document.querySelectorAll('.messagelist li')].map(li => li.textContent).join(' ');
    if (/matches for this OrderLog/.test(msg) && /success/.test(($('.messagelist li') || {}).className || '')) GM_setValue(PENDING_KEY, null);

    // row for the tracking sheet
    const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'button';
    btn.style.margin = '6px 0'; btn.textContent = 'Copy row for the sheet (G–M)';
    btn.onclick = () => {
      const row = [location.origin + '/admin/monitoring/errorcode/' + id + '/change/', g('code'), g('reg_exp'), g('error_code_group'),
        g('is_can_ignore_in_provider_book'), g('create_order_status_inconsistence'),
        g('operation') === 'provider_cancel' ? 'auto_cancel ' + g('is_auto_cancel_allowed') : ''].map(x => String(x).replace(/[\t\n]/g, ' ')).join('\t');
      GM_setClipboard(row); btn.textContent = 'Copied ✓';
    };
    ban.after(btn);
  }

  function panel(html) {
    const old = $('#ouh'); if (old) old.remove();
    const d = document.createElement('div'); d.id = 'ouh'; d.innerHTML = html; document.body.appendChild(d); return d;
  }

  if (/orderlogpartitioned\/\d+\/change/.test(location.pathname)) orderlogPage();
  else if (/\/errorcode\/(add|\d+\/change)\//.test(location.pathname)) errorcodePage();
})();
