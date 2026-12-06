/* Sample data for the Error-code assistant: a fictional order log and a small fictional list of error codes. */
(function () {
  'use strict';
  const codes = [
    [5101, 'provider', 'provider_book', 'ABC_NoLongerAvailableBook', 'book_error.+no longer available.+("ABC|"abc)', false],
    [5102, 'provider', 'provider_book', 'ABC_TimeoutBook', 'book_error.+timeout.+("ABC|"abc)', true],
    [5103, 'provider', 'provider_book', 'ABC_InvalidGuestNameBook', 'book_error.+guest name.+("ABC|"abc)', true],
    [5104, 'provider', 'provider_cancel', 'ABC_AlreadyCancelledCancel', 'cancel_error.+already cancelled.+("ABC|"abc)', true],
    [5105, 'provider', 'provider_book', 'DEF_SoldOutBook', 'book_error.+sold out.+("DEF|"def)', true],
  ];
  const listHtml = (rows) => `<table id="result_list"><thead><tr><th>ID</th><th>Service</th><th>Operation</th><th>Code</th><th>Reg exp</th><th>Is active</th></tr></thead><tbody>${rows.map(([id, s, o, c, re, a]) => `<tr><th><a href="/admin/monitoring/errorcode/${id}/change/">${id}</a></th><td>${s}</td><td>${o}</td><td>${c}</td><td>${re.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</td><td><img src="/static/admin/img/icon-${a ? 'yes' : 'no'}.svg" alt="${a ? 'True' : 'False'}"></td></tr>`).join('')}</tbody></table>`;
  window.MOCK = {
    route(url) {
      if (/\/errorcode\/\?p=0/.test(url)) return { type: 'text/html', body: '<html><body>' + listHtml(codes) + '</body></html>' };
      if (/\/errorcode\/\?p=\d+/.test(url)) return { type: 'text/html', body: '<html><body>' + listHtml([]) + '</body></html>' };
      return undefined;
    },
  };
})();
