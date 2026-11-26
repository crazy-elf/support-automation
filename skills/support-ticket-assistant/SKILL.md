---
name: support-ticket-assistant
description: "Investigation of an integration support ticket in Jira for a hotel supplier: gather context from Jira, Grafana, CRM, request logs, a test client, email and the partner FAQ, suggest the likely cause, check steps and a reply draft. Use for \"investigate ticket SUP-…\", \"what's wrong with supplier X\", \"draft a reply for this ticket\"."
---

# Support ticket assistant

Helps an Integration Support Manager investigate a Jira ticket: gather supplier context, find the likely cause, suggest check steps and a reply draft. Works through Claude in Chrome in the user's browser (VPN and sign-in to Jira, Grafana, CRM, the log viewer, the test client, the wiki and email are required).

## Configuration

| Placeholder | Meaning |
|---|---|
| `JIRA_URL`, `PROJECT` | Jira instance and project key |
| `FIELDS` | Custom field IDs: Suppliers, Types, SubTypes, Source, link to the original message |
| `FAQ_PAGE` | Wiki page with partner FAQ: `h3` question, `blockquote` reply template, `ul` team notes |
| `PROM_PROXY` | Grafana Prometheus datasource proxy URL |
| `METRIC` | Supplier HTTP call counter, labelled by `feed`, `error_type`, `step`, `container_name`, `host_name` |
| `CRM_API` | CRM endpoint for filtering booking items |
| `LOG_VIEWER` | Raw request / response log viewer (prod and dev) |
| `TEST_CLIENT` | Supplier gateway test client (prod and dev) |
| `CHANNELS` | Team chat channels worth searching |
| `TRANSITIONS` | Jira transition IDs: Open, Waiting for customer, Resolved |

## Safety rules (always)

- Read-only by default. Write only what the user explicitly allowed in this conversation (e.g. "you may post internal comments and set statuses").
- Never send emails to suppliers or post public comments without an explicit "yes" to the specific text. The user usually sends emails themselves — provide the text only.
- Never change hotel configuration, bans, feeds or production settings. Suggest changes as text.
- Never output credentials, keys or passwords from emails or feed URLs in replies, comments or documents.
- Reply to the user in their language; Jira comments and supplier emails in English (unless told otherwise); a supplier thread — in the language of that thread.

## Workflow

1. **Ticket.** `GET /rest/api/2/issue/{KEY}` (fetch from the Jira tab). Read the custom fields from `FIELDS` (the Suppliers value looks like `ABC (CAT-123456)`), labels, description and the whole comment thread.
2. **Similar resolved tickets.** JQL: `project = PROJECT AND "Suppliers" in ("CAT-xxxxx") AND resolution is not EMPTY ORDER BY resolutiondate DESC` (searching by the option key works, by the display name may not). Take the last 3–5 and read their final comments.
3. **Partner FAQ.** `GET <wiki>/rest/api/content/<FAQ_PAGE>?expand=body.storage`, pick the matching entries.
4. **Grafana metrics** via `PROM_PROXY`. Useful queries:
    - calls and errors per feed for 24 h: `sum by (feed,error_type)(increase(METRIC{feed=~"XXX\\..*"}[24h]))`, and the same with `offset 7d` for comparison;
    - breakdown by step: `sum by (step,error_type)(...)`; by container: `container_name` (prod vs. dev / test client);
    - load (concurrency): `sum by (host_name)(rate(<duration_sum>{...}[1m]))`.
    If errors appear only in the dev container, the problem is in the test environment, not in production.
5. **Bookings** (if the ticket is about bookings). `CRM_API` (POST, `credentials: include`, `X-CSRFToken` header from the `csrftoken` cookie) with a filter by supplier. Useful fields: supplier hotel ID, feed, booking request ID (the client reference for the supplier), external ID, status, error codes.
6. **Raw requests.** `LOG_VIEWER` — search by session ID; raw object links contain the request / response bodies. Send suppliers the raw RQ/RS with URL and time in UTC.
7. **Test client.** `TEST_CLIENT` (prod or dev). Select the feed after the page loads (the URL and provider are filled in from the connection list — wait for it to load), then run search / rate details / prebook steps from the page's own functions. Limits (max rooms, etc.) may be raised only in a test request, never in the config. Note: the test client may use a different outbound proxy than production — a 403 there can be an IP whitelist issue, not a supplier issue; compare with the production route.
8. **Email.** Search by supplier code, domain or subject; read the actual conversation and ignore automated alerts, policy notifications, Jira notifications and helpdesk auto-replies. Look for facts: API limits, whitelist, seasonality, minimum stay, excluded nationalities, agreements on the specification.
9. **Chat and wiki** — if needed: search `CHANNELS` and integration documentation pages (API spec, reply templates, error logging, reprice and rate update).

## Output for the user

Briefly, without retelling every step:

1. **Context** — supplier, feeds, 24 h metrics vs. a week ago, similar tickets (key + one-line outcome), supplier specifics found.
2. **Likely cause** — 1–3 sentences and a confidence level; what's missing for certainty.
3. **Steps** — a numbered list of concrete checks (what, where, with which parameters).
4. **Reply draft** — ready text (to the customer in Jira or an email to the supplier), based on an FAQ template, without internal links or credentials.
5. **What to do in Jira** — a suggested status / comment; executed only with permission.

## Common forks

- A request about room category display, photos or hotel matching on the site → it belongs to the content team; suggest a reply about incorrect escalation and the matching label.
- Multi-room: check that search returns the total for all rooms and that rate details accepts the room layout (the rate ID must contain it).
- Cancellation policy: times are in UTC; compare the supplier's raw response with how our gateway shows it at every step.
- The supplier says "no logs on our side" → the request probably never reached them: check the feed URL, proxy and whitelist.
- An alert with wrong numbers → cross-check with the BI dashboard before replying.

## Jira time and transitions

If asked to log time: `POST /rest/api/2/issue/{KEY}/worklog` with `timeSpent` and a short comment. Transitions — see `TRANSITIONS` (moving to "Waiting for customer" requires a public comment in `update.comment` with the `sd.public.comment` property `internal:false`). Internal comment: `POST /rest/servicedeskapi/request/{KEY}/comment` with `public:false`.
