---
name: unknown-errors-triage
description: "Triage of unknown supplier errors in a booking admin: export, classify into error codes with regexes following team conventions, validate, update the tracking sheet, clear the queue and log the work in Jira. Use for \"triage unknown errors\", \"unknown errors duty\", \"add error codes\"."
---

# Unknown supplier errors triage

You work in the user's browser (Claude in Chrome). The user needs VPN and access to the admin panel, the SQL tool, the tracking spreadsheet, the chat tool and Jira.

## Configuration

Fill these in for your environment before use:

| Placeholder | Meaning |
|---|---|
| `ADMIN_URL` | Admin panel with order logs and error codes (one per environment, e.g. `INT` and `REGIONAL`) |
| `PROCESS_DOC` | Wiki page describing the process ("Unknown errors and how to clear them") |
| `EXPORT_QUERY_ID` | Saved query in the SQL tool that exports unknown errors |
| `TRACKING_SHEET` | Spreadsheet with one tab per duty day (`DD.MM.YY <ENV>`) |
| `RELEASE_CHANNEL` | Chat channel where clearing the queue is announced |
| `JIRA_PARENT` | Parent Jira task for duty subtasks |
| `PLATFORM_MAP` | Mapping "supplier → platform" for suppliers connected via aggregator platforms |

## Hard rules

- Do NOT save codes without the user's explicit approval. Show the proposals first (in the sheet or as a list) and wait for "go ahead".
- CLEAR — only after a separate approval and strictly per `PROCESS_DOC`: first announce in `RELEASE_CHANNEL`, then press the button.
- Never edit existing codes, never re-enable disabled ones, never merge new patterns into them with `|`. Codes you created today may be edited.
- Take the error from the ORDER LOG referenced in the `max` column, not from the `error` column of the export (it may be truncated).
- Work in the default environment unless told otherwise; suppliers that belong to another environment are skipped and marked.

## Sources

- **Process doc** — re-read `PROCESS_DOC` before starting.
- **Export** — run `EXPORT_QUERY_ID`. Saved queries are immutable: editing creates a new run and a new ID. The result arrives as the response to the executor's POST request (convenient to intercept `fetch`).
- **Admin pages** — order log change page (`response_decompressed` + link to the raw response), error code list (paginated, thousands of codes), add / change / test pages (test = POST `order_log_id` + CSRF).
- **Sheet** — A–F: export (operation / status / provider / max / count / error). G: link to the code / "already exists: <link>" / skip reason; H code; I reg_exp; J group; K can ignore; L inconsistence; M comment.
- **Colors** — light green: new code; no fill: covered by an existing active code; light yellow: skipped; light gray: other environment.
- **Helper** — the `error-code-assistant` userscript from this repo suggests a code on the order log page if the user prefers to work manually.

## Process

1. **Export.** Run the query (or use a prepared tab). Compare with the previous tab by operation + provider + error: already handled rows are not added again, but check that the code still matches the current `max` order log — one export row can hide several different errors.
2. For each row open the `max` order log, take service, operation, response.
3. **Skips** (mark in G, yellow): empty response — "no body"; pending without an error; failed without error text; internal traceback — a bug in our system, not a regex case; other environment — gray.
4. **Coverage.** Run the response against the regexes of codes for the same service + operation, **only `is_active = true`**, excluding generic catch-all codes. Confirm the candidate with test. IMPORTANT: test does NOT check `is_active` — a disabled code also "matches". Local matching can give false positives; the admin test is the source of truth.
5. **Clustering.** Group uncovered errors by normalized text (no digits, IDs, hashes, prices). Frequent errors get their own code; the long tail gets "family" codes by meaning (`Unavailable`, `PriceOrTermsChanged`, `InvalidRequest`, `LimitOrFunds`, `SupplierTechnicalError`, `ConfirmFailed`). Never one catch-all code per supplier.
6. **Validation** of every proposal: the regex matches its own order log (also against the raw response); it doesn't catch other order logs of the same operation (unless intended); the name is unique per service — if taken, pick another name, don't touch the old code.
7. Show proposals → approval → create (add form, CSRF, "save and continue") → test on the order log. If it fails, check the raw response and fix your regex.
8. **Sheet.** Paste G–M (TSV via clipboard), color the rows, verify the sheet against the admin (code + regex).
9. **CLEAR** (after approval): announce in `RELEASE_CHANNEL`, then run the clear action. If several services / operations were handled — use any/any. The request is slow; if there's no success message, reload and press again.
10. **Jira.** Subtask under `JIRA_PARENT` assigned to the user: summary of the work, worklog, transition to Resolved (resolution Done, comment required).

## Code conventions

- **Name:** `<ABBR>_<Essence><Step>`. Steps: `Book`; `BookStatus` (book_error in a status call); `Status`; `Cancel`; `Prebook`; `RepriceAltbook`; `Rebook`; `Reprice`.
- **ABBR** = supplier ID; for suppliers connected through an aggregator platform — the platform ID (see `PLATFORM_MAP`).
- **Supplier gateway regex:** `failed.+<field>_error.+<key text>.+("XXX|"xxx)`. The quote before the abbreviation is mandatory. Key text without prices, IDs, numbers, feed names; variable parts → `.+`; escape brackets and special characters.
- Status other than failed (cancelled, pending, cancel_pending) — without `failed`.
- Truncated response without supplier ID — anchor on the prefix: `"XXX: Book…` / `"XXX:YYY: Status…`.
- **Prebook in the core service:** `error.+<text>.+("slug|"SLUG).+404 Not Found` (drop 404 if it's not in the response).
- **Internal core operations** (reprice, rebook…): `Core_<Essence><Step>`, without a supplier.
- Line breaks break `.` — test against the raw response; use `\s+` / `[\s\S]+` where needed.

## Group and flags

- `is_can_ignore_in_provider_book` = Yes (No — only for internal flows: loyalty, auto-cancel, anti-fraud).
- Status calls → Non-blocking, inconsistence No.
- Cancel calls → Non-blocking, inconsistence Yes, `is_auto_cancel_allowed` required: usually Yes, auth errors — No.
- Book calls: availability / price / sold out → Soldout, No; 5xx, timeouts, EOF, dropped connections, unexpected errors, duplicate booking → Supplier, Yes; 401/403/credentials → Supplier, No; errors in our request, our proxy DNS, session, limits / insufficient funds → Other, No; cards / VCC → Payment, No.
- Core prebook → Supplier or Soldout, No. Internal core operations → Non-blocking, No.

## Known pitfalls

- An older export query cut the error at the first quote, so hundreds of different errors collapsed into one row. Use the fixed query.
- Service / operation filters of the clear action may not be applied — check the admin module docs.
- The analytics warehouse may lag behind the admin in `error_code_id`.
- It's undefined which code wins when several match — minimize overlaps.
- Disabled supplier-wide codes exist; check history before creating family codes for such suppliers.

## Report to the user

Briefly: rows processed, codes created, what was covered / skipped, debatable group and flag decisions, what awaits approval (saving, CLEAR).
