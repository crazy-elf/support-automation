// ==UserScript==
// @name         Ticket QA — pre-assessment of a SUP ticket
// @namespace    example.support-tools
// @version      0.2.2
// @description  Panel in a SUP ticket: pre-assessment against the quality rubric, separately for L2, L3 and AltBook (weights as in the ticket assessment sheet), automatic checks, a per-request-type checklist from Confluence and a row for the sheet. Changes nothing in Jira.
// @match        https://jira.example.com/browse/SUP-*
// @match        https://jira.example.com/projects/SUP/queues/*
// @grant        GM_xmlhttpRequest
// @grant        GM_setClipboard
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @connect      wiki.example.com
// @connect      api.anthropic.com
// @run-at       document-idle
// ==/UserScript==

/*
 * 0.2.2: for L3, a long pause without a status update lowers communication (L3 has no speed criterion); a missing hand-off to the content team in AltBook is a "!" note.
 * 0.2.1: switching the scheme manually recalculates the checks for the selected level; the checklist is picked even without SubType — from the SubType in the Slack form in the description, or from Type.
 * 0.2.0
 * - Three assessment schemes: L2, L3, AltBook (alternative booking process). The level is detected automatically
 *   (SUP_L3 label, AltBook category or an assignee from the AltBook managers list) and can be switched in the panel.
 * - Weights and checkbox order match the sheet: L2 — 7 checkboxes + comment in column L,
 *   L3 and AltBook — 8 checkboxes + comment in column M.
 * - Wait time is counted only where the requester was waiting for us (after their message), not over the whole ticket:
 *   "Waiting for customer" no longer lowers the speed score.
 * - New checks: repeated pings from the requester, public final answer, closing summary, escalation to development
 *   (dev tracker keys), for AltBook — logs and hand-off to the content team.
 * - The checklist is picked by exact category match, for AltBook — the AltBook section; can be chosen manually.
 */

(function () {
  'use strict';

  // ---------- settings ----------
  const CFG = {
    checklistPageId: 'CHECKLIST_PAGE_ID', // Ticket QA: checklist by request type (Confluence)
    docsBase: 'https://wiki.example.com',
    f: { suppliers: 'customfield_10001', types: 'customfield_10002', subtypes: 'customfield_10003', source: 'customfield_10004' },
    firstResponseHoursWarn: 24,      // slower first response — a "for the future" note
    firstResponseHoursCritical: 72,  // slower — lower speed / deadline score
    waitDaysWarn: 3,                 // requester waited for our reply longer — a note
    waitDaysCritical: 7,             // longer — lower the score (long pause without a status update)
    pingsCritical: 3,                // this many "any update?" from the requester — lower communication
    shortFinalChars: 25,
    botNames: /automation|robot|jira|help center|system|bot/i,
    // English and Russian phrasings: tickets come in both languages
    pingRe: /(any\s+update|update\s*\?|kind(ly)?\s+reminder|just a reminder|^\s*reminder|guys\s*\?|please update|напомина|есть новости|апдейт\s*\?|^\s*(guys|team|hi)?\s*\?+\s*$)/i,
    escalationRe: /\b(ISS|SI|HOT|RD|DEV)-\d+\b|tracker\.example\.com|issues\.example\.com/i,
    toolsRe: /grafana|kibana|logviewer|testtool|crm\.example|hotelconfig|tableau|sqleditor|postman|amplitude|\bcore\b/i,
    logsRe: /logviewer|rawobject|\.zip|\.json|\[\^|RQ|RS\b|request|response|bookingcode|occupancy|paxes/i,
    contentRe: /content|контент|content-edit|contentsupport|bug report|баг.?репорт/i,
    // AltBook categories (SubType / Type). The AltBook managers list is set in the Tampermonkey menu.
    altbookCatsRe: /altbook|alt book|category discrepancy|meal|bed\b|beds\b|taxes|surcharge|mismatch|nationality|room\/hotel service|hotel service|payment discrepancy/i,
  };

  // Assessment schemes: key, title, weight. Order = checkbox order in the sheet (from column E).
  const SCHEMES = {
    L2: {
      title: 'L2', commentCol: 'L',
      crit: [
        ['speed', 'Processing speed', 1],
        ['class', 'Classification / escalation quality', 0.5],
        ['tools', 'Tools', 0.5],
        ['comm1', 'Communication (1)', 0.5],
        ['comm2', 'Communication (2)', 0.5],
        ['tech1', 'Technical accuracy (1)', 1],
        ['tech2', 'Technical accuracy (2)', 1],
      ],
    },
    L3: {
      title: 'L3', commentCol: 'M',
      crit: [
        ['fill', 'Ticket fields', 0.5],
        ['esc', 'Escalation to development', 0.5],
        ['doc', 'Solution documented', 0.5],
        ['tools', 'Tools', 0.5],
        ['comm1', 'Communication (1)', 0.5],
        ['comm2', 'Communication (2)', 0.5],
        ['tech1', 'Technical accuracy (1)', 1],
        ['tech2', 'Technical accuracy (2)', 1],
      ],
    },
    ALT: {
      title: 'AltBook', commentCol: 'M',
      crit: [
        ['deadline', 'Resolution deadlines met', 0.5],
        ['doc', 'Solution documented', 0.5],
        ['process', 'Follows the AltBook process', 0.5],
        ['tools', 'Tools', 0.5],
        ['comm1', 'Communication (1)', 0.5],
        ['comm2', 'Communication (2)', 0.5],
        ['tech1', 'Technical accuracy (1)', 1],
        ['tech2', 'Technical accuracy (2)', 1],
      ],
    },
  };

  GM_registerMenuCommand('Ticket QA: AltBook managers (comma-separated)', () => {
    const v = prompt('AltBook assignee names as shown in Jira, comma-separated:', GM_getValue('altbookManagers', ''));
    if (v !== null) GM_setValue('altbookManagers', v.trim());
  });
  GM_registerMenuCommand('Ticket QA: set LLM API key (optional)', () => {
    const k = prompt('API key for a draft review of the technical part. Empty — turn off.\nEnable only if your company policy allows it.', GM_getValue('llmKey', ''));
    if (k !== null) GM_setValue('llmKey', k.trim());
  });

  // ---------- utilities ----------
  const $ = (s, r = document) => r.querySelector(s);
  const esc = (t) => String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const strip = (s) => String(s || '').replace(/ \(CAT-\d+\)/, '');
  const key = () => (location.pathname.match(/(SUP-\d+)/) || [])[1];
  const jira = async (p) => { const r = await fetch(p, { credentials: 'same-origin' }); if (!r.ok) throw new Error(p + ' ' + r.status); return r.json(); };
  const gm = (method, url, data, headers = {}) => new Promise((res, rej) => GM_xmlhttpRequest({ method, url, data, headers, anonymous: false, timeout: 30000, onload: (r) => (r.status < 300 ? res(r.responseText) : rej(new Error(url + ' ' + r.status))), onerror: () => rej(new Error('network')), ontimeout: () => rej(new Error('timeout')) }));
  const hours = (a, b) => (Date.parse(b) - Date.parse(a)) / 36e5;
  const num = (x) => String(x);
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

  // ---------- checklist from Confluence ----------
  // Expected page structure: h3 = section; a paragraph "Categories: A, B, C"; bold paragraph = list label; ul = items.
  let cl = null;
  async function checklists() {
    if (cl) return cl;
    const html = JSON.parse(await gm('GET', `${CFG.docsBase}/rest/api/content/${CFG.checklistPageId}?expand=body.storage`)).body.storage.value;
    const d = document.createElement('div'); d.innerHTML = html;
    cl = [];
    d.querySelectorAll('h3').forEach((h) => {
      const sec = { title: h.textContent.trim(), cats: '', catList: [], parts: {} };
      let n = h.nextElementSibling, label = '';
      while (n && !/^H[23]$/.test(n.tagName)) {
        const t = n.textContent.trim();
        if (n.tagName === 'P' && /^Categories/i.test(t)) {
          sec.cats = t.replace(/^Categories[^:]*:\s*/i, '');
          sec.catList = sec.cats.replace(/\(.*?\)/g, '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
        } else if (n.tagName === 'P' && n.querySelector('strong')) label = t;
        else if (n.tagName === 'UL') sec.parts[label] = [...n.querySelectorAll('li')].map((li) => li.textContent.trim());
        n = n.nextElementSibling;
      }
      if (Object.keys(sec.parts).length) cl.push(sec);
    });
    return cl;
  }
  function pickChecklist(list, level, types, subtypes, summary) {
    if (level === 'ALT') { const s = list.find((x) => /altbook/i.test(x.title)); if (s) return s; }
    const cats = subtypes.concat(types).map((x) => x.toLowerCase().trim());
    // 1) exact category match
    for (const c of cats) { const s = list.find((x) => x.catList.includes(c)); if (s) return s; }
    // 1b) by Type if SubType is empty (Jira Types are broader than the sheet categories)
    const TYPE_MAP = [[/consult|question|agreement|call/i, /consultation/i], [/log|dispute/i, /logs/i], [/feed/i, /feed issues/i], [/booking|cancel/i, /bookings/i], [/content|static/i, /content/i], [/email/i, /email/i], [/internal|doc|unknown/i, /internal/i], [/ban|stop/i, /bans/i], [/splitter|ttl|cache/i, /splitter/i], [/credential/i, /credentials/i]];
    for (const c of cats) for (const [re, sec] of TYPE_MAP) if (re.test(c)) { const s = list.find((x) => sec.test(x.title)); if (s) return s; }
    // 2) partial match by words from categories, title and summary
    const hay = (cats.join(' ') + ' ' + summary).toLowerCase();
    let best = null, bestScore = 0;
    for (const s of list) {
      const words = (s.cats + ' ' + s.title).toLowerCase().split(/[,/()\s]+/).map((w) => w.trim()).filter((w) => w.length > 3);
      const score = words.filter((w) => hay.includes(w)).length;
      if (score > bestScore) { best = s; bestScore = score; }
    }
    return bestScore >= 2 ? best : null;
  }

  // ---------- level ----------
  function detectLevel(f, types, subtypes) {
    const assignee = (f.assignee || {}).displayName || '';
    const alt = GM_getValue('altbookManagers', '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
    if (alt.length && alt.includes(assignee.toLowerCase())) return { level: 'ALT', why: 'assignee is an AltBook manager' };
    if (subtypes.concat(types).some((x) => CFG.altbookCatsRe.test(x))) return { level: 'ALT', why: 'AltBook category' };
    if ((f.labels || []).some((l) => /SUP_L3/i.test(l))) return { level: 'L3', why: 'SUP_L3 label' };
    return { level: 'L2', why: 'no SUP_L3 label' };
  }

  // ---------- checks ----------
  async function analyze(levelOverride) {
    const k = key();
    const is = await jira(`/rest/api/2/issue/${k}?fields=summary,description,status,resolution,created,resolutiondate,assignee,reporter,labels,attachment,issuelinks,${Object.values(CFG.f).join(',')}`);
    const f = is.fields;
    const [sd, wl] = await Promise.all([
      jira(`/rest/servicedeskapi/request/${k}/comment?limit=200`).catch(() => ({ values: [] })),
      jira(`/rest/api/2/issue/${k}/worklog`).catch(() => ({ worklogs: [] })),
    ]);
    const assignee = (f.assignee || {}).displayName || '';
    const reporter = (f.reporter || {}).displayName || '';
    const comments = (sd.values || []).map((c) => ({ author: (c.author || {}).displayName || '', at: (c.created || {}).iso8601 || c.created, pub: c.public, body: c.body || '' }))
      .filter((c) => c.author);
    const isBot = (c) => CFG.botNames.test(c.author);
    // Requester comment: the author is the reporter (and not the assignee).
    const isReq = (c) => c.author === reporter && c.author !== assignee;
    const isAgent = (c) => !isBot(c) && !isReq(c);
    const agentC = comments.filter(isAgent);
    const reqC = comments.filter(isReq);

    const types = (f[CFG.f.types] || []).map(strip), subtypes = (f[CFG.f.subtypes] || []).map(strip), source = (f[CFG.f.source] || []).map(strip), sup = (f[CFG.f.suppliers] || []).map(strip);
    const formSub = ((f.description || '').match(/SubType:\s*([^\n\r]+)/i) || [])[1];
    const subtypesForPick = subtypes.length ? subtypes : formSub && !/^other$/i.test(formSub.trim()) ? [formSub.trim()] : [];
    const auto = detectLevel(f, types, subtypesForPick);
    const lv = levelOverride ? { level: levelOverride, why: 'selected manually', auto } : { ...auto, auto };

    // first response — the assignee's first PUBLIC reply (visible to the requester); if there are none — any reply
    const first = agentC.find((c) => c.pub) || agentC[0];
    const firstH = first ? hours(f.created, first.at) : null;

    // longest wait for our reply: from creation / a requester message to the next PUBLIC agent reply
    // (the requester doesn't see internal comments, so they don't end the wait); if there was no reply — until closing / now
    let maxWait = 0, waitFrom = null;
    const events = [{ at: f.created, who: 'req' }].concat(comments.filter((c) => !isBot(c) && (!isAgent(c) || c.pub)).map((c) => ({ at: c.at, who: isAgent(c) ? 'agent' : 'req' })));
    let open = null;
    for (const e of events) {
      if (e.who === 'req' && open === null) open = e.at;
      if (e.who === 'agent' && open !== null) { const w = hours(open, e.at); if (w > maxWait) { maxWait = w; waitFrom = open; } open = null; }
    }
    if (open !== null) { const end = f.resolutiondate || new Date().toISOString(); const w = hours(open, end); if (w > maxWait) { maxWait = w; waitFrom = open; } }

    const pings = reqC.filter((c) => CFG.pingRe.test(c.body.trim().slice(0, 120))).length;
    const lastAgent = agentC[agentC.length - 1];
    const lastPublicAgent = [...agentC].reverse().find((c) => c.pub);
    const closed = !!f.resolution;
    const lastAny = comments[comments.length - 1];
    const closedByBot = closed && lastAny && isBot(lastAny) && /resolved|state|2 weeks|reminder/i.test(lastAny.body);
    const timeLogged = (wl.worklogs || []).reduce((s, w) => s + (w.timeSpentSeconds || 0), 0) / 60;
    const allAgentText = agentC.map((c) => c.body).join('\n');
    const shortFinal = lastAgent ? lastAgent.body.replace(/\s+/g, ' ').trim().length < CFG.shortFinalChars : false;
    const escalated = CFG.escalationRe.test(allAgentText) || (f.issuelinks || []).length > 0;
    const toolsUsed = (allAgentText.match(new RegExp(CFG.toolsRe.source, 'gi')) || []).map((x) => x.toLowerCase());
    const hasLogs = (f.attachment || []).length > 0 || CFG.logsRe.test(allAgentText);
    const toContent = CFG.contentRe.test(allAgentText);

    // ---- flags: crit — the scheme criterion key (or null), critical — whether the score is lowered ----
    const flags = [];
    const add = (ok, crit, text, critical = false) => flags.push({ ok: !!ok, crit, text, critical: !ok && critical });
    const L = lv.level;
    const fillCrit = L === 'L3' ? 'fill' : L === 'L2' ? 'class' : null;
    const speedCrit = L === 'L2' ? 'speed' : L === 'ALT' ? 'deadline' : 'comm1'; // L3 has no speed criterion — a long pause without a status update lowers communication

    // fields — always "for the future"
    add(types.length && subtypes.length, fillCrit, types.length && subtypes.length ? `Types/SubTypes: ${types.join(', ')} / ${subtypes.join(', ')}` : 'Types/SubTypes are empty');
    add(source.length > 0, fillCrit, source.length ? `Source: ${source.join(', ')}` : 'Source is empty');
    add(sup.length > 0, fillCrit, sup.length ? `Supplier: ${sup.join(', ')}` : 'Supplier is not set');
    add(timeLogged > 0, null, timeLogged > 0 ? `Time logged: ${Math.round(timeLogged)} min` : 'No time logged');

    // speed / deadlines
    if (firstH !== null) add(firstH <= CFG.firstResponseHoursWarn, speedCrit, `First response after ${firstH.toFixed(1)} h`, firstH > CFG.firstResponseHoursCritical);
    else add(false, speedCrit, 'No reply from the assignee', true);
    add(maxWait / 24 <= CFG.waitDaysWarn, speedCrit, `Longest wait for our reply: ${(maxWait / 24).toFixed(1)} days${waitFrom ? ' (from ' + waitFrom.slice(0, 10) + ')' : ''}`, maxWait / 24 > CFG.waitDaysCritical);

    // communication
    add(pings < 2, 'comm1', pings ? `Requester asked for an update ${pings} time(s)` : 'No repeated pings from the requester', pings >= CFG.pingsCritical);
    if (closed) {
      add(!!lastPublicAgent, 'comm2', lastPublicAgent ? 'There is a public reply to the requester' : 'The outcome is only in internal comments — the requester cannot see it', true);
    }

    // documentation / outcome
    const docCrit = L === 'L2' ? null : 'doc';
    if (closed) {
      add(!closedByBot, docCrit, closedByBot ? 'Closed by the robot on timeout — check that the outcome is written down' : 'Closed by the assignee', L !== 'L2' && closedByBot && shortFinal);
      add(!shortFinal, docCrit, shortFinal ? `Final comment is too short: "${lastAgent.body.trim().slice(0, 40)}"` : 'Outcome is described', L !== 'L2' && shortFinal && !lastPublicAgent);
    }

    // tools — only a hint for the reviewer
    add(toolsUsed.length > 0, 'tools', toolsUsed.length ? `Tools mentioned: ${[...new Set(toolsUsed)].join(', ')}` : 'No tools visible in comments (Grafana, log viewer, testtool, CRM…) — check manually');

    // L3: escalation to development
    if (L === 'L3') add(true, 'esc', escalated ? 'Linked to a development task' : 'No escalation to development — if it was not needed, 0.5 by default');

    // AltBook: process
    if (L === 'ALT') {
      add(hasLogs, 'process', hasLogs ? 'Logs / request body attached or mentioned' : 'No logs visible (occupancy, BookingCode, request body) — check the explanation for the partner');
      add(toContent, 'process', toContent ? 'Hand-off to the content team is mentioned' : 'No hand-off to the content team visible — needed if the error is in our content');
    }

    return { k, f, level: L, autoLevel: lv.auto.level, levelWhy: lv.why, types, subtypes, subtypesForPick, comments, agentC, flags, timeLogged };
  }

  // ---------- draft score ----------
  function draftScore(a, level) {
    const scheme = SCHEMES[level];
    const pass = Object.fromEntries(scheme.crit.map(([k]) => [k, true]));
    const critical = a.flags.filter((x) => x.critical && x.crit && pass[x.crit] !== undefined);
    for (const x of critical) pass[x.crit] = false;
    const score = scheme.crit.reduce((s, [k, , w]) => s + (pass[k] ? w : 0), 0);
    const bad = critical.map((x) => x.text);
    const future = a.flags.filter((x) => !x.ok && !x.critical).map((x) => x.text);
    const comment = [
      bad.length ? bad.join('. ') + '.' : '',
      future.length ? 'Not deducted, but for the future: ' + future.map((s) => s.charAt(0).toLowerCase() + s.slice(1)).join('; ') + '.' : '',
      !bad.length && !future.length ? 'Good job: fast reply, the outcome is visible to the requester.' : '',
    ].filter(Boolean).join(' ');
    return { scheme, pass, score, comment };
  }

  // ---------- UI ----------
  const state = {};
  function panel() {
    if ($('#tqa')) return;
    const p = document.createElement('div');
    p.id = 'tqa';
    p.style.cssText = 'position:fixed;left:12px;bottom:12px;width:450px;max-height:75vh;overflow:auto;z-index:9999;background:#fff;border:1px solid #c1c7d0;border-radius:8px;box-shadow:0 4px 16px rgba(0,0,0,.15);font:13px/1.45 -apple-system,Segoe UI,Arial;color:#172b4d';
    p.innerHTML = '<div style="display:flex;justify-content:space-between;align-items:center;padding:8px 12px;border-bottom:1px solid #ebecf0;position:sticky;top:0;background:#fff"><b>Ticket QA</b><span><button data-a="run">Pre-assess</button> <button data-a="hide">×</button></span></div><div id="tqa-body" style="padding:8px 12px">Click "Pre-assess".</div>';
    document.body.appendChild(p);
    p.addEventListener('click', async (e) => {
      const a = e.target.dataset.a;
      if (a === 'hide') p.remove();
      if (a === 'run') run();
      if (a === 'copy') { GM_setClipboard(state.tsv, 'text'); e.target.textContent = 'Copied'; }
      if (a === 'llm') llm();
    });
    p.addEventListener('change', (e) => {
      if (e.target.dataset.a === 'level') run(e.target.value);
      if (e.target.dataset.a === 'sec') { state.sec = state.list[+e.target.value] || null; render(); }
    });
  }

  async function run(levelOverride) {
    const b = $('#tqa-body');
    b.textContent = 'Checking…';
    try {
      state.a = await analyze(levelOverride);
      state.level = state.a.level;
      state.list = await checklists().catch(() => []);
      state.sec = pickChecklist(state.list, state.level, state.a.types, state.a.subtypesForPick, state.a.f.summary);
      render();
    } catch (e) { b.textContent = 'Error: ' + e.message; }
  }

  function render() {
    const b = $('#tqa-body');
    const a = state.a; if (!a) return;
    if (state.level === 'ALT' && !(state.sec && /altbook/i.test(state.sec.title))) state.sec = state.list.find((x) => /altbook/i.test(x.title)) || state.sec;
    const d = draftScore(a, state.level);
    state.d = d;
    const month = MONTHS[new Date(a.f.resolutiondate || a.f.created).getMonth()];
    const cat = a.subtypes[0] || a.types[0] || '';
    const marks = d.scheme.crit.map(([k]) => (d.pass[k] ? 'TRUE' : 'FALSE'));
    // A:C + empty D (score formula) + checkboxes from E + comment (L for L2, M for L3/AltBook)
    state.tsv = [`${location.origin}/browse/${a.k}`, month, cat, '', ...marks, d.comment].join('\t');

    const names = Object.fromEntries(d.scheme.crit.map(([k, n]) => [k, n]));
    const fl = a.flags.map((x) => `<li style="color:${x.ok ? '#006644' : x.critical ? '#bf2600' : '#974f0c'}">${x.ok ? '✓' : x.critical ? '✗' : '!'} <b>${esc(names[x.crit] || (x.crit ? x.crit : 'Info'))}</b>: ${esc(x.text)}</li>`).join('');
    const table = d.scheme.crit.map(([k, n, w]) => `<tr><td>${esc(n)}</td><td style="text-align:right">${num(w)}</td><td style="text-align:center">${d.pass[k] ? '✓' : '<span style="color:#bf2600">✗</span>'}</td></tr>`).join('');
    const secOpts = state.list.map((s, i) => `<option value="${i}" ${state.sec === s ? 'selected' : ''}>${esc(s.title)}</option>`).join('');
    const chk = state.sec ? `<details open><summary><b>Checklist: ${esc(state.sec.title)}</b></summary>${Object.entries(state.sec.parts).map(([k, v]) => `<div style="margin-top:4px"><i>${esc(k)}</i><ul style="margin:2px 0 0 16px;padding:0">${v.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>`).join('')}</details>` : '<i>No checklist found for this type — pick a section manually.</i>';

    b.innerHTML = `<div>${esc(a.k)} · ${esc(cat || 'type not set')}</div>
      <div style="margin:4px 0">Scheme: <select data-a="level">${Object.entries(SCHEMES).map(([k, s]) => `<option value="${k}" ${k === state.level ? 'selected' : ''}>${s.title}</option>`).join('')}</select>
      <span style="color:#6b778c">${esc(a.levelWhy)}${a.autoLevel !== a.level ? ' (auto: ' + SCHEMES[a.autoLevel].title + ')' : ''}</span></div>
      <ul style="margin:6px 0 6px 16px;padding:0">${fl}</ul>
      <table style="width:100%;border-collapse:collapse;font-size:12px;margin:4px 0"><tr style="color:#6b778c;text-align:left"><th>Criterion (${d.scheme.title})</th><th>weight</th><th>score</th></tr>${table}</table>
      <div style="background:#f4f5f7;border-radius:4px;padding:6px;margin:6px 0">Draft score: <b>${num(d.score)}</b> of 5<br>
      <span style="color:#6b778c">Tools and technical accuracy are checked by the reviewer — they are marked as passed by default. The comment goes to column ${d.scheme.commentCol}.</span><br>Comment: ${esc(d.comment || '—')}</div>
      <div style="margin:6px 0">Checklist section: <select data-a="sec"><option value="-1">—</option>${secOpts}</select></div>
      ${chk}
      <div style="margin-top:8px"><button data-a="copy">Row for the sheet</button> <button data-a="llm">Review technical part (LLM)</button></div><div id="tqa-llm"></div>`;
  }

  async function llm() {
    const out = $('#tqa-llm');
    const k = GM_getValue('llmKey', '');
    if (!k) { out.innerHTML = '<p style="color:#6b778c">LLM is off (Tampermonkey menu → set API key). Enable only if your company policy allows it.</p>'; return; }
    const a = state.a; if (!a) return;
    const scheme = SCHEMES[state.level];
    out.textContent = 'Reviewing…';
    const thread = a.comments.slice(0, 40).map((c) => `[${c.pub ? 'public' : 'internal'}] ${c.author} ${c.at}: ${c.body.replace(/\s+/g, ' ').slice(0, 700)}`).join('\n');
    const sec = state.sec ? JSON.stringify(state.sec.parts) : 'none';
    const toJudge = state.level === 'L3' ? '"Tools", "Escalation to development" and "Technical accuracy and solution quality"'
      : state.level === 'ALT' ? '"Tools", "Solution follows the AltBook process" and "Technical accuracy and solution quality"'
      : '"Tools", "Classification / escalation quality" and "Technical accuracy and solution quality"';
    const prompt = `You are a quality reviewer of Integration Support tickets. Assessment scheme ${scheme.title}: ${scheme.crit.map(([, n, w]) => `${n} ${w}`).join('; ')} (total 5).
Assess ONLY ${toJudge} using the checklist. Rules: deduct only for critical issues (wrong or unfinished solution, misconfiguration, the requester was not answered, for AltBook — no evidence in logs or a content error not handed off to the content team); minor things go to "for the future".
Answer: for each criterion "ok" or "deduct X" with a one-line reason, then a comment for the sheet (1–3 sentences, in English, businesslike and friendly; if everything is fine — briefly note a strength).

Ticket ${a.k} (${scheme.title}): ${a.f.summary}
Type: ${a.types.join(', ')} / ${a.subtypes.join(', ')}
Automatic checks: ${a.flags.map((x) => (x.ok ? 'ok: ' : 'no: ') + x.text).join('; ')}
Checklist for the type: ${sec}
Thread:
${thread}`;
    try {
      const t = await gm('POST', 'https://api.anthropic.com/v1/messages', JSON.stringify({ model: GM_getValue('llmModel', 'claude-sonnet-4-5'), max_tokens: 900, messages: [{ role: 'user', content: prompt }] }), { 'content-type': 'application/json', 'x-api-key': k, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' });
      const txt = (JSON.parse(t).content || []).map((c) => c.text || '').join('\n');
      out.innerHTML = `<div style="white-space:pre-wrap;background:#f4f5f7;padding:6px;border-radius:4px;margin-top:6px">${esc(txt)}</div>`;
    } catch (e) { out.textContent = 'LLM: ' + e.message; }
  }

  const ensure = () => { if (key()) panel(); };
  ensure();
  new MutationObserver(ensure).observe(document.body, { childList: true });
})();
