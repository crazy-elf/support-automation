/* Sample data for Support Assist. Supplier "ABC", feeds ABC.*, all names and numbers are invented. */
(function () {
  'use strict';
  const D = window.DEMO;
  const KEY = 'SUP-1234';
  const qs = (url) => new URL(url, 'https://jira.example.com').searchParams;

  const issue = {
    key: KEY,
    fields: {
      summary: '[ABC] Success rate dropped on ABC.B2B_EU after the new API version',
      description: 'Description from Slack\nSupplier: ABC\nSubType: Low success rate\n\nHi team, since Monday we see more failed bookings on feed ABC.B2B_EU. The supplier switched to a new API version and changed the prebook endpoint. Could you please check the errors and the success rate?',
      status: { name: 'In Progress' },
      customfield_10001: ['ABC (CAT-101)'],
      customfield_10002: [],
      customfield_10003: [],
      customfield_10004: [],
      customfield_10005: 'https://example.slack.com/archives/C000/p0001',
      labels: [],
      created: D.daysAgo(1, 9, 40),
      comment: { comments: [
        { author: { displayName: 'Account Manager (demo)' }, body: 'Partner says nothing changed on their side except the new API version.' },
      ] },
    },
  };

  const hist = [];
  const add = (n, s, t, st, src, ln) => hist.push({ key: 'SUP-' + n, fields: { summary: s, customfield_10002: [t], customfield_10003: [st], customfield_10004: [src], customfield_10005: ln } });
  const slack = 'https://example.slack.com/archives/C000/p1', mail = 'https://mail.google.com/mail/u/0/#inbox/x';
  add(1201, '[DEF] Low success rate on DEF.B2C_MAIN', 'Feed issues (CAT-201)', 'Low success rate (CAT-301)', 'Slack (CAT-401)', slack);
  add(1188, '[ABC] Success rate dropped after supplier release', 'Feed issues (CAT-201)', 'Low success rate (CAT-301)', 'Slack (CAT-401)', slack);
  add(1179, '[GHJ] Many soldout errors on prebook', 'Feed issues (CAT-201)', 'Prebook errors (CAT-302)', 'Slack (CAT-401)', slack);
  add(1166, '[ABC] New API version, endpoint changed', 'Integration changes (CAT-203)', 'API migration (CAT-303)', 'Supplier email (CAT-402)', mail);
  add(1150, '[KLM] Request logs for a disputed booking', 'Logs (CAT-204)', 'Logs unloading (CAT-304)', 'Supplier email (CAT-402)', mail);
  add(1141, '[DEF] Success rate is low on DEF.B2B_ASIA', 'Feed issues (CAT-201)', 'Low success rate (CAT-301)', 'Slack (CAT-401)', slack);
  add(1132, '[NOP] Credentials rotation', 'Access (CAT-205)', 'Update credentials (CAT-305)', 'Supplier email (CAT-402)', mail);
  add(1120, '[ABC] Price on prebook higher than in search', 'Feed issues (CAT-201)', 'Prebook errors (CAT-302)', 'Slack (CAT-401)', slack);

  const similar = [
    { key: 'SUP-1188', fields: { summary: '[ABC] Success rate dropped after supplier release', resolutiondate: D.daysAgo(40), comment: { comments: [{ body: 'Root cause: the supplier started returning a new error format on prebook, our parser treated it as a generic failure. Mapping updated, SR back to normal within a day.' }] } } },
    { key: 'SUP-1166', fields: { summary: '[ABC] New API version, endpoint changed', resolutiondate: D.daysAgo(75), comment: { comments: [{ body: 'Endpoint switched in the feed config after a test booking on the staging feed. Supplier confirmed the old version is retired at the end of the month.' }] } } },
    { key: 'SUP-1151', fields: { summary: '[XYZ] ABC-like timeout errors', resolutiondate: D.daysAgo(80), comment: { comments: [{ body: 'Not related.' }] } } },
    { key: 'SUP-1120', fields: { summary: '[ABC] Price on prebook higher than in search', resolutiondate: D.daysAgo(120), comment: { comments: [{ body: 'Explained the rate update logic to the partner, no action needed on our side.' }] } } },
  ];

  // ---- Grafana / Prometheus ----
  const prom = (q) => {
    const prev = /offset 7d/.test(q);
    const rows = [];
    const put = (feed, et, v) => rows.push({ metric: { feed, error_type: et }, value: [Date.now() / 1000, String(v)] });
    if (prev) {
      put('ABC.B2B_EU', 'ok', 18240); put('ABC.B2B_EU', 'timeout', 61); put('ABC.B2B_EU', 'http_5xx', 22);
      put('ABC.B2B_ASIA', 'ok', 9120); put('ABC.B2B_ASIA', 'timeout', 31);
      put('ABC.B2C_MAIN', 'ok', 4410); put('ABC.B2C_MAIN', 'http_5xx', 9);
    } else {
      put('ABC.B2B_EU', 'ok', 16980); put('ABC.B2B_EU', 'parse_error', 1184); put('ABC.B2B_EU', 'timeout', 74); put('ABC.B2B_EU', 'http_5xx', 19);
      put('ABC.B2B_ASIA', 'ok', 9302); put('ABC.B2B_ASIA', 'timeout', 28);
      put('ABC.B2C_MAIN', 'ok', 4388); put('ABC.B2C_MAIN', 'http_5xx', 11);
    }
    return { status: 'success', data: { resultType: 'vector', result: rows } };
  };

  // ---- Tableau CSV ----
  const csvRow = (a) => a.map((x) => (/[",\n]/.test(String(x)) ? '"' + String(x).replace(/"/g, '""') + '"' : x)).join(',');
  const monday = (weeksBack) => { const d = new Date(); const day = (d.getDay() + 6) % 7; d.setDate(d.getDate() - day - 7 * weeksBack); return d; };
  const weekRows = (spec) => {
    // spec: [[weeksBack, total, sr, {outcome: share}]]
    const out = [['Period', 'Supplier booking outcome', 'Booking attempts', '% of Total errors_cnt']];
    spec.forEach(([wb, total, sr, errs]) => {
      const p = D.ddmmyyyy(monday(wb));
      out.push([p, 'OK', Math.round(total * sr), '']);
      Object.entries(errs).forEach(([o, sh]) => out.push([p, o, Math.round(total * sh), '']));
    });
    return out.map(csvRow).join('\n');
  };
  const supplierWeeks = () => weekRows([
    [4, 3120, 0.93, { Core_SoldOut: 0.04, Core_PriceChanged: 0.02, Core_SupplierError: 0.01 }],
    [3, 3260, 0.94, { Core_SoldOut: 0.035, Core_PriceChanged: 0.02, Core_SupplierError: 0.005 }],
    [2, 3190, 0.93, { Core_SoldOut: 0.04, Core_PriceChanged: 0.02, Core_SupplierError: 0.01 }],
    [1, 3305, 0.92, { Core_SoldOut: 0.04, Core_PriceChanged: 0.025, Core_SupplierError: 0.015 }],
    [0, 1840, 0.81, { Core_SoldOut: 0.04, Core_PriceChanged: 0.02, Core_SupplierError: 0.13 }],
  ]);
  const supplierDays = () => {
    const out = [['Period', 'Supplier booking outcome', 'Booking attempts', '']];
    for (let i = 6; i >= 1; i--) { const d = new Date(); d.setDate(d.getDate() - i); out.push([D.ddmmyyyy(d), 'OK', 400 + i * 7, '']); }
    return out.map(csvRow).join('\n');
  };
  const feedWeeks = (feed) => {
    const m = { 'ABC.B2B_EU': [[1, 2010, 0.92], [0, 1130, 0.74]], 'ABC.B2B_ASIA': [[1, 860, 0.93], [0, 470, 0.92]], 'ABC.B2C_MAIN': [[1, 435, 0.9], [0, 240, 0.91]] }[feed];
    if (!m) return weekRows([]);
    return weekRows(m.map(([wb, t, sr]) => [wb, t, sr, { Core_SupplierError: 1 - sr }]));
  };
  const perf = (thu) => [['Feed', 'Measure', 'Value'], ['ABC.B2B_EU', 'Success rate', thu ? '0,74' : '0,79'], ['ABC.B2B_EU', 'OK', thu ? '812' : '904'], ['ABC.B2B_EU', 'Error Summary', thu ? '286' : '240'], ['DEF.B2C_MAIN', 'Success rate', '0,7']].map(csvRow).join('\n');

  // ---- Confluence FAQ ----
  const faqHtml = `
    <h3>Success rate dropped: what to check first</h3>
    <blockquote>Hi team, thank you for the report. We see an increase in failed bookings on the mentioned feed and are checking the supplier responses. We will come back with the details shortly.</blockquote>
    <ul><li>Compare the error types for the last 24 h and a week ago.</li><li>Check whether the supplier released anything recently.</li></ul>
    <h3>Supplier is changing our API version or endpoint</h3>
    <blockquote>Hi team, thanks for letting us know about the new API version. Please share the updated documentation and the switch date so we can test it on our side first.</blockquote>
    <ul><li>Ask for the documentation and a test environment.</li><li>Make a test booking before switching the production feed.</li></ul>
    <h3>Price on prebook is higher than in search</h3>
    <blockquote>Hi team, the price is confirmed by the supplier at the prebook step and can differ from search.</blockquote>
    <ul><li>Check the rate update logs.</li></ul>
    <h3>Whitelist our IP addresses</h3>
    <blockquote>Hi team, please find our IP addresses below.</blockquote>
    <ul><li>Never send the list to a non-verified contact.</li></ul>`;

  const llm = `1) Likely cause: after the new API version the supplier returns a different error format on prebook. "parse_error" appeared only on ABC.B2B_EU in the last 24 h (about 6.5% of calls) and was absent a week ago. Confidence: medium, needs a check in the logs.
2) Check steps:
   1. Open 2 to 3 failed prebook requests on ABC.B2B_EU in the log viewer and compare the response with the documentation.
   2. Compare with ABC.B2B_ASIA, where the error rate did not change.
   3. Check the similar case SUP-1188: the parser mapping was updated then.
3) Reply draft:
Hi team, thank you for the report. Since the switch to the new API version we see a new response format on prebook for the EU feed, which our side cannot process yet. We are checking it now and will update you today.`;

  window.MOCK = {
    route(url, o) {
      const u = decodeURIComponent(url);
      if (u.includes('/rest/api/2/issue/' + KEY)) return { body: issue };
      if (u.includes('/rest/api/2/search')) {
        const jql = qs(url).get('jql') || '';
        if (/cf\[10003\] is not EMPTY/.test(jql)) return { body: { startAt: 0, total: hist.length, issues: hist } };
        return { body: { issues: similar } };
      }
      if (u.includes('grafana.example.com')) return { body: prom(qs(url).get('query') || '') };
      if (u.includes('tableau.example.com')) {
        const p = qs(url);
        if (u.includes('SupplierSR')) {
          if (p.get('booking_supplier_feed')) return { body: feedWeeks(p.get('booking_supplier_feed')) };
          if (p.get('Period 1') === 'day') return { body: supplierDays() };
          return { body: supplierWeeks() };
        }
        if (u.includes('THURSDAY')) return { body: perf(true) };
        if (u.includes('MONDAY')) return { body: perf(false) };
        return { body: '' };
      }
      if (u.includes('wiki.example.com/rest/api/content/')) return { body: { body: { storage: { value: faqHtml } } } };
      if (u.includes('api.anthropic.com')) return { body: { content: [{ type: 'text', text: llm }] } };
      if (u.includes('/rest/servicedeskapi/request/')) return { status: 204, body: '' };
      return undefined;
    },
  };
  if (new URLSearchParams(location.search).get('llm') === '1') window.GM_setValue('llmKey', 'demo');
})();
