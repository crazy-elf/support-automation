#!/usr/bin/env python3
"""Builds self-contained demo pages for the userscripts.

Usage:  python3 build.py [path/to/scripts]
Default scripts folder: ../scripts (the repository's scripts folder).
Output: demo/out/*.html, open them in Chrome by double-click. No server, no Tampermonkey, no network.
"""
import json
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent
SRC = ROOT / "src"
OUT = ROOT / "out"
SCRIPTS = pathlib.Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else (ROOT.parent / "scripts")

CSS = """
*{box-sizing:border-box}body{margin:0;font:14px/1.5 -apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#172b4d;background:#f7f8f9}
.demo-bar{background:#253858;color:#fff;font:12px/1 monospace;letter-spacing:.06em;padding:8px 16px}
.top{background:#fff;border-bottom:1px solid #dfe1e6;padding:12px 24px;font-weight:600}
.wrap{max-width:1180px;padding:24px}
.key{color:#5e6c84;font-size:13px}h1{font-size:22px;margin:6px 0 16px;font-weight:600}
.grid{display:grid;grid-template-columns:1fr 300px;gap:24px}
.card{background:#fff;border:1px solid #dfe1e6;border-radius:6px;padding:16px;margin-bottom:16px}
.card h4{margin:0 0 8px;font-size:12px;text-transform:uppercase;color:#5e6c84;letter-spacing:.04em}
.desc{white-space:pre-wrap}.meta div{display:flex;justify-content:space-between;padding:4px 0;border-bottom:1px solid #f4f5f7}
.meta span:first-child{color:#5e6c84}.cmt{border-top:1px solid #f4f5f7;padding:10px 0}.cmt b{font-size:13px}
.adm h1{font-weight:400;color:#666}.adm .form-row{display:flex;gap:16px;padding:10px 0;border-bottom:1px solid #eee}
.adm label{width:200px;color:#333;font-weight:600}.adm .readonly{flex:1;font-family:monospace;white-space:pre-wrap;word-break:break-all}
.admin-top{background:#417690;color:#ffc;padding:12px 24px;font-size:18px}
"""


def page(title, body, mock, script, fake_url, after=""):
    code = (SCRIPTS / script).read_text(encoding="utf-8")
    return f"""<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>{title}</title><style>{CSS}</style></head>
<body>
<div class="demo-bar">DEMO ENVIRONMENT &middot; SAMPLE DATA &middot; {fake_url}</div>
{body}
<script>{(SRC / 'harness.js').read_text(encoding='utf-8')}</script>
<script>{(SRC / mock).read_text(encoding='utf-8')}</script>
<script>
const USERSCRIPT = {json.dumps(code).replace('</', '<\\/')};
runUserscript(USERSCRIPT, {json.dumps(fake_url)});
{after}
</script>
</body></html>"""


def ticket_body(key, summary, desc, meta, comments):
    meta_html = "".join(f"<div><span>{k}</span><span>{v}</span></div>" for k, v in meta)
    cm = "".join(f'<div class="cmt"><b>{a}</b><div>{t}</div></div>' for a, t in comments)
    return f"""<div class="top">Service desk (demo)</div>
<div class="wrap"><div class="key">Support / {key}</div><h1>{summary}</h1>
<div class="grid"><div><div class="card"><h4>Description</h4><div class="desc">{desc}</div></div>
<div class="card"><h4>Activity</h4>{cm}</div></div>
<div><div class="card meta"><h4>Details</h4>{meta_html}</div></div></div></div>"""


def main():
    OUT.mkdir(exist_ok=True)

    sa = ticket_body(
        "SUP-1234", "[ABC] Success rate dropped on ABC.B2B_EU after the new API version",
        "Hi team, since Monday we see more failed bookings on feed ABC.B2B_EU. The supplier switched to a new API version and changed the prebook endpoint. Could you please check the errors and the success rate?",
        [("Status", "In Progress"), ("Supplier", "ABC"), ("Type", "None"), ("SubType", "None"), ("Source", "None")],
        [("Account Manager (demo)", "Partner says nothing changed on their side except the new API version.")],
    )
    (OUT / "support-assist.html").write_text(page(
        "Support Assist demo", sa, "mock-support-assist.js", "support-assist.user.js",
        "https://jira.example.com/browse/SUP-1234",
        after="DEMO.autoClick('#sa-assist [data-a=run]');"
              "if (new URLSearchParams(location.search).get('llm')==='1') DEMO.autoClick('#sa-assist [data-a=llm]', 3500);",
    ), encoding="utf-8")

    qa = ticket_body(
        "SUP-1187", "[ABC] Booking failed with \"room not available\" right after prebook",
        "Several bookings failed with \"room not available\" although prebook was successful. Order IDs in the attachment.",
        [("Status", "Resolved"), ("Assignee", "Alex Morgan"), ("Reporter", "Partner Support ABC"), ("Type", "Bookings"), ("SubType", "Booking failed")],
        [("Alex Morgan", "Hi team, thank you for the report. We are checking the failed bookings and will get back to you."),
         ("Partner Support ABC", "Hi, any update?"),
         ("Alex Morgan", "Great, closing the ticket. Root cause: allotment sync delay on the supplier side, fixed by the supplier.")],
    )
    (OUT / "ticket-qa.html").write_text(page(
        "Ticket QA demo", qa, "mock-ticket-qa.js", "ticket-qa.user.js",
        "https://jira.example.com/browse/SUP-1187",
        after="DEMO.autoClick('#tqa [data-a=run]');",
    ), encoding="utf-8")

    resp = {
        "status": "failed",
        "status_info": {
            "status": "failed",
            "book_error": "ABC: Book error: room is no longer available for the selected dates, request 8f3a2c1e-4b7d-4e21-9c55-0d2f6a9b1e77",
            "supplier_id": "abc",
            "provider_id": "abc",
        },
        "order_id": "DEMO-100245",
    }
    rows = [("Service", "service", "provider"), ("Operation", "operation", "provider_book"),
            ("Error code", "error_code_url", "-"),
            ("Response decompressed", "response_decompressed", json.dumps(resp, indent=2).replace("<", "&lt;"))]
    ec = '<div class="admin-top">Administration (demo)</div><div class="wrap adm" id="content"><h1>Change order log</h1>' + "".join(
        f'<div class="form-row field-{f}"><label>{l}:</label><div class="readonly">{v}</div></div>' for l, f, v in rows) + "</div>"
    (OUT / "error-code-assistant.html").write_text(page(
        "Error-code assistant demo", ec, "mock-error-code.js", "error-code-assistant.user.js",
        "https://admin.example.com/admin/monitoring/orderlogpartitioned/987654/change/",
    ), encoding="utf-8")

    print("Built:", ", ".join(p.name for p in sorted(OUT.glob("*.html"))))


if __name__ == "__main__":
    main()
