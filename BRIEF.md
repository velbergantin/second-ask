# Back-end brief: repeat-contact rules engine

Goal: a pure rules engine for a static, offline browser demo called **Second Ask**. It finds customers of a home-services business (plumbing/HVAC) who contacted the business more than once about the same unresolved problem, scores how close each one is to churning or leaving a bad review, and drafts a reply for the owner to approve.

Write `rules.js` and `rules.test.js` in this folder. Nothing else (the UI is written separately). No dependencies, no build step, no network. Do not read `.env` or credential files. Do not read outside this folder. Do not commit.

`rules.js` must load as a classic `<script>` from file:// (sets `globalThis.SecondAsk`) and via `require` in Node (`module.exports`). Take the smallest code that is correct. Use only plain functions and data; it must be deterministic (no `Date.now()`; time comes from the `now` argument).

## Input CSV
Header (order- and case-insensitive): `contact_id,received_at,channel,customer_name,email,phone,message,status`
- `received_at`: ISO 8601 with offset or `Z` (e.g. `2026-11-24T09:15:00-05:00`). Invalid date = row error.
- `channel`: one of `email, form, sms, call, review` (case-insensitive). Anything else = row error.
- `status`: one of `open, replied, resolved` (case-insensitive). Anything else = row error.
- `email` and `phone` may be empty, but a row with both empty = row error ("cannot identify customer").
- Handle quoted fields (commas, doubled quotes, newlines), CRLF, BOM, blank lines. Wrong column count = row error. Missing required header: one error with row 1, no contacts. `row` is the 1-based CSV record number (header = 1). Bad rows are reported in `errors` and excluded, never guessed.

## API
- `parseCSV(text)` -> `{ contacts, errors }`. Contact: `{ row, id, receivedAt (ms number), channel, name, email, phone, message, status }` with channel/status lower-cased, email trimmed and lower-cased, phone reduced to its last 10 digits ('' if fewer than 7 digits).
- `classifyTopic(message)` -> one of `no_show` (missed/late appointment, technician never came, reschedule), `repeat_repair` (same problem came back, still leaking, still not working, fixed last week), `billing` (charged, invoice, refund, overcharge, double charge), `quote` (estimate, quote, price, how much), `emergency` (leak flooding, burst pipe, no heat, no hot water, gas smell, sewage), else `general`. Case-insensitive keyword/regex lists; first match in this priority order: emergency, repeat_repair, no_show, billing, quote, general. Export the keyword lists as `TOPICS` so the UI can show them.
- `analyze(contacts, { now, windowDays = 14 })` -> `{ cases, summary }`.
  - Customer identity: two contacts belong to the same customer when they share a non-empty email OR a non-empty phone. This is transitive (union-find): email on A = B, phone on B = C, so A, B, C are one customer. Never match on name alone.
  - A **case** = one customer + one topic, using only contacts with `receivedAt` within `windowDays` before `now` (inclusive) and not after `now`. Contacts outside the window are ignored. A case exists only when it has 2 or more contacts, OR 1 contact that is `open` with topic `emergency` (emergencies count on first ask). A case whose latest contact is `resolved` is skipped.
  - Score 0-100 (cap 100). Each point source becomes a reason `{ code, points, text }` with plain-English text a busy owner understands, including counts and hours:
    - `REPEAT`: 2 contacts +30, 3 contacts +45, 4 or more +60.
    - `WAITING`: latest contact is `open`: +10 if waiting 4h or more, +20 if 24h or more, +30 if 72h or more (hours from the latest contact's `receivedAt` to `now`).
    - `CHANNEL_HOP`: contacts in 2 or more distinct channels +10.
    - `FRUSTRATION`: words like again, still, third time, nobody, no one, ignored, ridiculous, waiting, unacceptable, any message in the case: +5 per distinct word found, max +15.
    - `CHURN_THREAT`: cancel, refund, another company, competitor, review, yelp, google review, bbb, 1 star, one star, lawyer, any message: +20 (once). Any contact on channel `review` also triggers it.
    - `EMERGENCY`: topic emergency +25.
  - Level: `escalate` if score >= 60, `watch` if 30-59, `ok` below 30. Drop `ok` cases from output.
  - Case: `{ id, customer: { name (most recent non-empty name), email, phone }, topic, contacts: [contact, ascending by time], score, level, reasons, hoursWaiting (integer, 0 if latest is not open), channels: [distinct, in first-seen order], firstAt, lastAt, draft }`. `id` is stable: `case-` + row of the earliest contact.
  - `draft`: a short reply the owner can edit, from a template per topic. It uses the customer's first name, says sorry once, states how many times they had to reach out ("You've had to contact us 3 times about this"), and gives one concrete next step with a placeholder in square brackets, e.g. `[time window]`. No promises of refunds. Plain text, 60-110 words.
  - Sort cases by score desc, then lastAt desc.
  - `summary`: `{ contacts (count in window), customers (distinct customers in window), cases, escalate, watch, repeatContacts (contacts that belong to a case beyond its first contact), oldestWaitHours (max hoursWaiting over cases, 0 if none), revenueAtRisk }`. `revenueAtRisk` = number of escalate cases x `avgJobValue` option (default 450, whole dollars).
- `toReportCSV(cases, decisions)` -> CSV: `case_id,customer,email,phone,topic,contacts,score,level,hours_waiting,reasons,decision,owner_note`. `reasons` = codes joined by `; `. `decisions` is `{ [caseId]: { status: 'sent'|'called'|'dismissed', note } }`, default `pending`. Escape correctly and neutralise spreadsheet formula injection (cells starting with = + - @ tab or CR get a leading `'`).
- `SAMPLE_NOW` = `2026-11-30T17:00:00-05:00` (as ISO string).
- `SAMPLE_CSV`: about 24 contacts from fictional customers of a fictional company "Northvale Plumbing & Air", across all five channels, inside and outside the window. Use clearly fake emails (`@example.com`) and 555 phone numbers. Must produce: at least 2 `escalate` cases (one emergency no-heat case that hopped sms -> call -> form, one repeat_repair case with a churn threat), at least 2 `watch` cases, one customer linked only through phone across email and sms rows, one resolved case that is skipped, one old contact outside the window, several single clean contacts, and one row with an invalid channel so the error path shows in the demo. Messages should read like real customers (short, a bit messy).

## Verify
`node --test` passes. Cover: every topic, every reason code and its point tiers, the score cap, the window edges, union-find through phone, the resolved skip, the emergency single-contact rule, CSV edge cases (quotes, CRLF, BOM, bad rows), injection escaping, draft word count and placeholder, deterministic ordering, and the exact `summary` for `SAMPLE_CSV` with `SAMPLE_NOW`.
