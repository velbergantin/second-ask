# Second Ask

**Catch every customer who has to ask twice.**

A portfolio demo for plumbing, HVAC and other home-service businesses. It links one customer's emails, texts, call notes, web-form fills and reviews, finds the jobs they had to ask about more than once, scores how close they are to leaving, and drafts a reply the owner approves.

**Live demo:** https://velbergantin.github.io/second-ask/ · All customers, messages and numbers are fictional.

![Second Ask demo](portfolio/02_demo_desktop.png)

## Why this exists
Most AI support triage reads one message at a time. The third "still no heat" looks like the first. Industry estimates put roughly 20-30% of contacts as a repeat of an unresolved issue (vendor figures, not small-business data), and a repeat contact is one of the earliest signs a customer is about to leave. Second Ask joins the channels by customer first, then decides.

## What the demo shows
- **Message by message vs Second Ask:** the same 22 messages as a normal inbox, then grouped into 4 cases.
- **Readable score:** every point comes from a named reason (asked again, still waiting, changed channel, frustration, threat to leave, emergency).
- **Owner approval:** edit the draft, then mark it sent, called or dismissed. Export the decisions as CSV.
- **Bring your own data:** load a CSV with `contact_id,received_at,channel,customer_name,email,phone,message,status`.

## How it runs in production
[`n8n/second-ask-workflow.json`](n8n/second-ask-workflow.json) is a 12-node n8n workflow, validated with n8n-mcp:

1. Gmail trigger and a webhook (web form, SMS tool, call notes) feed one Google Sheet.
2. A Code node links contacts that share an email or phone, groups them by problem inside 14 days, and scores them.
3. 60+ gets a Gemini draft, a Slack alert with the full history, and a row in the cases sheet. 30-59 goes to a watch list.

Import it, then replace every `REPLACE_ME` credential and `REPLACE_WITH_SHEET_ID`. Nothing is sent to a customer without a person approving it.

## Files
- `index.html` — the page and demo UI, no build step.
- `rules.js` — the rules engine (parse, link, score, draft, CSV export). Works in the browser and in Node.
- `rules.test.js` — `node --test` (13 tests).
- `n8n/second-ask-workflow.json` — the importable workflow.

## Sources
- [Kustomer: repeat contact rate](https://www.kustomer.com/glossary/repeat-contact-rate/)
- [Kustomer: customer retention starts in the support queue](https://www.kustomer.com/resources/blog/customer-retention-customer-service/)
- [Umbrex: repeat contact rate windows](https://umbrex.com/resources/company-analysis/customer-service-support/repeat-contact-rate/)
