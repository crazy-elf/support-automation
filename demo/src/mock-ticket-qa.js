/* Sample data for Ticket QA: a closed ticket with a fictional supplier and fictional people. */
(function () {
  'use strict';
  const D = window.DEMO;
  const KEY = 'SUP-1187';
  const agent = 'Alex Morgan';
  const req = 'Partner Support ABC';

  const issue = {
    key: KEY,
    fields: {
      summary: '[ABC] Booking failed with "room not available" right after prebook',
      description: 'Supplier: ABC\nSubType: Booking failed\n\nSeveral bookings failed with "room not available" although prebook was successful. Order IDs in the attachment.',
      status: { name: 'Resolved' },
      resolution: { name: 'Done' },
      created: D.daysAgo(12, 9, 15),
      resolutiondate: D.daysAgo(4, 16, 20),
      assignee: { displayName: agent },
      reporter: { displayName: req },
      labels: [],
      attachment: [{ filename: 'orders.csv' }],
      issuelinks: [],
      customfield_10001: ['ABC (CAT-101)'],
      customfield_10002: ['Bookings (CAT-202)'],
      customfield_10003: ['Booking failed (CAT-306)'],
      customfield_10004: ['Supplier email (CAT-402)'],
    },
  };

  const c = (who, at, pub, body) => ({ author: { displayName: who }, created: { iso8601: at }, public: pub, body });
  const comments = { values: [
    c(agent, D.daysAgo(12, 14, 5), true, 'Hi team, thank you for the report. We are checking the failed bookings and will get back to you.'),
    c(agent, D.daysAgo(11, 11, 30), false, 'Grafana: error spike on ABC.B2B_EU book step. Kibana: supplier returns "room not available" 2 to 5 s after a successful prebook.'),
    c(req, D.daysAgo(7, 10, 0), true, 'Hi, any update?'),
    c(agent, D.daysAgo(7, 15, 40), true, 'Hi team, the supplier confirmed an allotment sync delay on their side. They are deploying a fix.'),
    c(req, D.daysAgo(5, 9, 10), true, 'Thanks, we see that bookings work again.'),
    c(agent, D.daysAgo(4, 16, 15), true, 'Great, closing the ticket. Root cause: allotment sync delay on the supplier side, fixed by the supplier. No changes needed on our side.'),
  ] };

  const checklist = `
    <h3>Bookings</h3>
    <p>Categories: Booking failed, Booking status, Cancellation</p>
    <p><strong>Must check</strong></p>
    <ul><li>Order IDs and request/response for at least one failed booking</li><li>Error codes in the order log</li><li>Whether the problem is on our side or the supplier side</li></ul>
    <p><strong>Reply</strong></p>
    <ul><li>Root cause in plain words</li><li>What the requester should do next, if anything</li></ul>
    <h3>Feed issues</h3>
    <p>Categories: Low success rate, Prebook errors</p>
    <p><strong>Must check</strong></p>
    <ul><li>Grafana error types for 24 h and a week ago</li></ul>
    <h3>AltBook</h3>
    <p>Categories: AltBook, Category discrepancy</p>
    <p><strong>Must check</strong></p>
    <ul><li>Logs attached</li></ul>`;

  window.MOCK = {
    route(url) {
      const u = decodeURIComponent(url);
      if (u.includes('/rest/api/2/issue/' + KEY + '/worklog')) return { body: { worklogs: [] } };
      if (u.includes('/rest/api/2/issue/' + KEY)) return { body: issue };
      if (u.includes('/rest/servicedeskapi/request/' + KEY + '/comment')) return { body: comments };
      if (u.includes('wiki.example.com/rest/api/content/')) return { body: { body: { storage: { value: checklist } } } };
      return undefined;
    },
  };
})();
