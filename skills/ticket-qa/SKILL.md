---
name: ticket-qa
description: "Monthly quality assessment of support tickets in Jira: sampling by schedule, pre-assessment against L2/L3/AltBook criteria and a per-request-type checklist, filling in the assessment spreadsheet. Use for \"assess tickets\", \"monthly quality review\", \"pre-assess SUP-…\"."
---

# Ticket QA

Helps a support team reviewer run the monthly ticket quality assessment: pick tickets, suggest scores and comments, fill in the spreadsheet. Works through Claude in Chrome in the user's browser (Jira, Confluence, Google Sheets).

## Configuration

| Placeholder | Meaning |
|---|---|
| `JIRA_URL`, `PROJECT` | Jira instance and service desk project key (e.g. `SUP`) |
| `QA_PROCESS_PAGE` | Wiki page with the process and criteria ("Quality assessment") |
| `CHECKLIST_PAGE` | Wiki page with checklists per request type |
| `QA_SHEET_ID` | Assessment spreadsheet |
| `FIELDS` | Custom field IDs: Types, SubTypes, Source, Suppliers; L3 label |
| `INTERNAL_REQUEST_TYPE` | Service desk request type for internal tasks (to log the assessment itself) |

## Sources

- **Process and criteria** — `QA_PROCESS_PAGE`.
- **Checklists** — `CHECKLIST_PAGE`. `h3` sections, each with: "Categories", "What a good solution looks like", "What to check", "Common mistakes", "How to deduct".
- **Spreadsheet** — tabs: "Assignment" (white cells = not assessed yet, green = done), one tab per employee, "Template", "Summary". Read via `.../gviz/tq?tqx=out:csv&sheet=<Name>`.

## Rules

- A human approves the assessment. Claude gives a pre-assessment and fills in the sheet only when asked. Never overwrite filled rows or other reviewers' comments.
- Read-only in Jira unless asked separately (e.g. to create an assessment task and log time).
- Deduct only for critical issues: wrong or unfinished solution, misconfiguration, the requester was not answered, a long pause without a status update, disrespectful tone. Empty Types / SubTypes / Source / Supplier and unlogged time — "Not deducted, but for the future: …".
- A score below 5 requires a comment: what was wrong and how it should have been done. At 5 — briefly note a strength or a "for the future" point.
- Comment tone: businesslike and friendly, in the team's working language.
- Don't adjust scores to hit the team's target average yourself. If the reviewer asks to reconsider minor deductions, keep the deductions for critical issues.

## Criteria (5 points)

- **L2:** speed 1 · classification / escalation 0.5 · tools 0.5 · communication 0.5 + 0.5 · technical accuracy 1 + 1. Reviewer comment — column L.
- **L3:** ticket fields 0.5 · escalation to development 0.5 (if not needed — 0.5 by default) · documentation 0.5 · tools 0.5 · communication 0.5 + 0.5 · technical accuracy 1 + 1. Comment — column M.
- **AltBook** (alternative booking process): deadlines 0.5 · documentation 0.5 · process followed 0.5 · tools 0.5 · communication 0.5 + 0.5 · technical accuracy 1 + 1. Comment — column M.

## Steps

1. **Who and which month.** Read "Assignment": white cells with the reviewer's name = to do. Ask the user who they are in the sheet if unclear.
2. **Sampling** (per `QA_PROCESS_PAGE`, example): 10% of an L2 manager's tickets for the month but at least 20; 10 random L3 tickets; 10% of an AltBook manager's tickets (at least 10). JQL: `project = PROJECT AND assignee = "<name>" AND resolutiondate >= "YYYY-MM-01" AND resolutiondate < "YYYY-MM+1-01"`, random choice without repeats; exclude already assessed tickets (links in the employee tab).
3. **Ticket data:** `/rest/api/2/issue/{KEY}` (custom fields from `FIELDS`, labels), `/rest/servicedeskapi/request/{KEY}/comment?limit=200` (the `public` field shows whether the requester saw it), `/rest/api/2/issue/{KEY}/worklog`. If needed — the chat thread from the ticket link, linked development tasks.
4. **Automatic checks:** fields filled in; time logged; time to first response; longest wait for our reply; a public outcome for the requester; closed by a robot without an outcome; a too-short final comment ("done", "(/)").
5. **Checklist review:** find the checklist section by SubType / Type and go through "What to check". Judge technical accuracy by facts (what was done, confirmed by logs / metrics, finished). When in doubt — don't deduct, flag for the reviewer.
6. **Show the reviewer** a table: ticket · category · score · what was deducted · comment. Wait for edits or "yes, fill it in".
7. **Filling in the sheet** (only after confirmation): in the employee tab, find empty rows in the month block. Paste TSV via clipboard: A:C (link, month, category from that tab's dropdown), leave D (score formula), then TRUE/FALSE checkboxes from E and the comment (L for L2, M for L3/AltBook). Use the Name box to jump to a cell; paste text via `navigator.clipboard.writeText` + Ctrl+V (typing loses the first character). Don't use Alt+Down (it switches sheets). If there are fewer tickets than rows, clear D in empty rows and write "no more tickets for <month>" in A so zeros don't drag the average down.
8. **After filling in:** verify rows and scores via gviz CSV. On request — mark the "Assignment" cell green, create an internal task for the assessment (`INTERNAL_REQUEST_TYPE`), move it to Done, log time and write a summary (number of tickets, averages per person, main remarks).

## Result for the user

Briefly: who and which month was assessed, number of tickets, average score per person, 2–3 main remarks and debatable cases that need the reviewer's eye.
