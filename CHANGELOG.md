# Changelog

## support-assist

- **0.4.1** — per-feed SR for feeds mentioned in the ticket and the busiest feeds from Grafana; data-freshness date for the Tableau source.
- **0.4.0** — Tableau supplier SR: weekly SR and error structure for the supplier, SR per feed; weekly low-SR feed reports in a collapsed block.
- **0.3.2** — fixed Grafana Explore link (PromQL escaping caused 422 invalid syntax).
- **0.3.1** — removed a Tableau view whose CSV export returned stale periods.
- **0.3.0** — Tableau block; similar tickets filtered by foreign supplier code; Tableau data added to LLM prompt and internal comment.

## ticket-qa

- **0.2.2** — for L3, a long pause without a status update lowers the communication score; missing hand-off to content team in AltBook is a "for the future" note.
- **0.2.1** — checks are recalculated when the scheme is switched manually; checklist is picked even without SubType.
- **0.2.0** — three weighted schemes (L2, L3, AltBook); wait time counted only when the requester was waiting for us; new checks (pings, public final answer, escalation, logs, content hand-off).

## error-code-assistant

- **1.0.0** — first version.
