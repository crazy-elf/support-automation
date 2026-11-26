# Support automation: userscripts and AI-agent skills

Tampermonkey userscripts and Claude agent skills I built to speed up day-to-day work of an Integration Support team at a travel-tech company (hotel suppliers, booking APIs, Jira Service Management).

**Author:** Maria Seturidze ([GitHub](https://github.com/crazy-elf) · [LinkedIn](https://www.linkedin.com/in/mariaseturidze)). Designed and built on my own initiative for my team.

> **Sanitized public version.** Hostnames, Jira field IDs, Confluence page IDs, supplier codes and internal system names are replaced with placeholders (`*.example.com`, `CHECKLIST_PAGE_ID`, `ABC`, …). The logic is the same as in production.

## Scripts

### 1. Support Assist — supplier context inside a Jira ticket
[`scripts/support-assist.user.js`](scripts/support-assist.user.js) · v0.4.1

A side panel in a service-desk ticket that gathers everything an engineer usually opens in 5–6 tabs:

- **Field hints** — suggests Type / SubType / Source from the Slack form, keyword rules and the last 180 days of similar tickets (weighted voting).
- **Grafana / Prometheus** — per-feed request volume and error rate for the last 24 h vs. a week ago, error types breakdown, deep link to Explore.
- **Tableau** — weekly supplier success rate and error structure via CSV export of a view, SR per feed, data-freshness warning.
- **Similar resolved tickets** — JQL by supplier with a fallback to full-text search; filters out tickets tagged with another supplier's code.
- **FAQ matching** — parses a Confluence page and ranks answer templates by topic keywords (EN/RU).
- **Optional LLM draft** — likely cause, check steps and a reply draft, built from all the data above. Off by default.
- **Internal comment** — posts the collected context to the ticket (only on click, with confirmation).

### 2. Ticket QA — pre-assessment of a closed ticket
[`scripts/ticket-qa.user.js`](scripts/ticket-qa.user.js) · v0.2.2

Helps a reviewer score tickets against the team's quality rubric:

- Three weighted schemes (L2, L3, AltBook — alternative booking process); level is detected from labels, category or assignee and can be switched manually.
- Automatic checks: first response time, **longest wait for our reply** (only after the requester's message, so "waiting for customer" isn't penalized), repeated "any update?" pings, public final answer, closed by robot, escalation to development, logs attached, hand-off to content team.
- Critical vs. "for the future" findings → draft score and draft reviewer comment.
- Checklist per request type, parsed from Confluence.
- One-click TSV row for the assessment spreadsheet; optional LLM review of the technical part.

### 3. Error-code assistant — classifying unknown supplier errors
[`scripts/error-code-assistant.user.js`](scripts/error-code-assistant.user.js) · v1.0.0

Runs in a Django admin with booking order logs:

- Parses the supplier response (including truncated JSON) and suggests an error-code **name, regex, group and flags** following the team's naming rules.
- Generalizes the regex: strips URLs, UUIDs, hashes and numbers, keeps the informative parts.
- Checks the regex against the current order log live, warns about duplicate names.
- Finds existing codes that already match — and flags **disabled** ones (the admin "test" button ignores `is_active`, which caused real mistakes).
- Opens a pre-filled "add code" form and substitutes the order log into the test field after saving; copies a row for the tracking sheet.


## AI-agent skills

Claude skills (`skills/*/SKILL.md`) that run the same workflows end-to-end through Claude in Chrome. Each skill starts with a **Configuration** table of placeholders to fill in for your environment.

| Skill | What it does |
|---|---|
| [`support-ticket-assistant`](skills/support-ticket-assistant/SKILL.md) | Investigates a supplier ticket: Jira, Grafana, CRM, raw logs, test client, email, FAQ → likely cause, check steps, reply draft |
| [`ticket-qa`](skills/ticket-qa/SKILL.md) | Monthly ticket quality review: sampling, pre-assessment against the rubric, filling in the assessment sheet |
| [`unknown-errors-triage`](skills/unknown-errors-triage/SKILL.md) | Duty workflow for unknown supplier errors: export, clustering, error codes with regexes, validation, sheet, Jira |

Design principles shared by all skills:

- **Human in the loop** — read-only by default; saving codes, posting comments, clearing queues and filling sheets happen only after explicit approval.
- **Verify, don't trust** — every proposed regex is tested against the real order log; disabled codes are never counted as coverage.
- **No secrets in output** — credentials from emails and feed URLs are never repeated.

## Tech notes

- Plain JavaScript, no build step; Tampermonkey APIs (`GM_xmlhttpRequest`, `GM_getValue`, `GM_setClipboard`, menu commands).
- Cross-origin data (Grafana, Tableau, Confluence) is fetched with the user's own browser session — no service accounts or stored credentials.
- Read-only by default: nothing is written to Jira or the admin without an explicit button press.
- API keys (optional LLM) live in Tampermonkey storage, never in the code.
- Bilingual matching: keyword rules, FAQ topics and "any update?" detection understand both English and Russian tickets (the only non-English strings in the code).

## Using it

1. Install [Tampermonkey](https://www.tampermonkey.net/), open a script's **Raw** view and confirm installation.
2. Replace placeholders with your values: `@match` / `@connect` hosts, `CFG` block at the top of each script (field IDs, page IDs, datasource UID, dashboard view names).
   Ticket QA expects a Confluence checklist page where each `h3` is a section, followed by a `Categories: A, B, C` paragraph, bold labels and bullet lists.
3. Optional settings are in the Tampermonkey menu.

## Copyright

© 2026 Maria Seturidze. All rights reserved.

This repository is published as a portfolio showcase. No license is granted: you may view the code, but copying, modifying or redistributing it requires the author's written permission.
