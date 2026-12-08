# Testing report

Run date: 7 December 2026. Command: `npm test` (Vitest 5). **Result: 127 of 127 tests passed** across 6 files (updated 8 December 2026 after adding IMAP/SMTP support, watched folders and website-lead routing).

| File | Tests | What it covers |
|---|---|---|
| `tests/core.test.ts` | 32 | Croydon Waste owner-supplied details, State machine, approval hashing, quotation engine, safety rules, loop guard, prompt-injection handling and redaction, draft validators, review categories, learning, follow-up timing, business register |
| `tests/workflow.test.ts` | 29 | End-to-end pipeline in sandbox, emergencies and high-risk mail, approval integrity, live-send idempotency and timeout reconciliation (fake provider), owner tools, follow-ups, audit trail, digest notifications |
| `tests/providers.test.ts` | 13 | MIME building and header-injection defence; Gmail and Microsoft Graph request and response handling with a mocked network |
| `tests/database.test.ts` | 17 | The **real SQL migrations** (all except Vault) run on embedded Postgres (PGlite): triggers, RLS isolation, immutability, live-sending authorisation, Croydon Waste's IMAP inbox row, IMAP server-setting guards, explicit privileges under Supabase's strict defaults |
| `tests/http.test.ts` | 11 | Webhook authentication (Gmail push token, Graph clientState), scheduler, owner API permissions and refusals, OAuth state signing and scope separation |
| `tests/imap.test.ts` | 21 | MIME parsing (encoded words, quoted-printable, charsets, attachments); IMAP reading against a fake server (start from "now", read-only commands only, UIDVALIDITY reset, oversize mail, wrong password); SMTP on port 465 (Bcc kept out of headers, dot-stuffing, Sent copy, failure classification); send engine never auto-resending an unconfirmed SMTP send, owner-only override; connect and send-permission API actions; watching extra folders such as `do7` |

Other checks:
- `npm run typecheck`: no errors.
- `npm run build`: dashboard and PWA build succeeded.
- `deno check` on all five Edge Functions: passed (including the `Deno.connectTls` connector for IMAP/SMTP).

## Brief requirements and the tests that cover them

| Requirement | Test(s) |
|---|---|
| Never send without approval | state machine "never allows a draft to go straight to sent"; owner API "returns 409 … No approval"; DB "rejects … approval/sending without records" |
| Approval covers the exact email; any change invalidates it | "invalidates approval when the draft is edited"; "refuses approval of a version the owner did not see"; "detects tampering with a stored version"; DB "only accepts approvals that match the current version's hash" |
| New customer message makes approval stale | "revokes an approval when the customer writes again before sending" |
| Never invent prices / VAT | "never invents a price for an unpriced item, unknown band, unknown service or unknown VAT"; "blocks a manipulated draft: invented price …" |
| Business separation | "refuses to use another business's pricing"; "finds another business's identifying details"; "refuses to send from another business's account"; DB "isolates businesses with row-level security" |
| Sandbox never contacts the provider | "approves and 'sends' in sandbox mode without contacting the provider" |
| Live sending only after owner authorisation | "refuses live sending until the owner authorises it"; DB "only lets the group owner switch on live sending" |
| No double sending; timeout handling | "sends exactly once and is idempotent on repeat"; "after a timeout, checks Sent items and does not resend"; "marks an unconfirmed send as failed … checks Sent before retrying"; IMAP "after a lost reply to DATA, never resends automatically" |
| Never marked sent without confirmation | "records provider rejections without marking the email sent"; DB "confirmed sends are final" |
| Deduplication and loop prevention | "does not create duplicate drafts"; "never calls the AI for auto-replies, bounces or our own outgoing mail"; DB "one row per provider message" |
| No historical import without approval | "ignores inactive businesses, unauthorised accounts and historical mail"; Gmail "starts from 'now' on first connection" |
| Emergencies | "marks a gas smell critical, includes official guidance and notifies without personal data"; "escalates gas, CO, electrical and leak emergencies" |
| Complaints, legal, bank changes | "treats complaints as high risk and never quotes them"; "flags bank detail changes, legal, DSAR and serious complaints" |
| Prompt injection | "detects injection attempts"; "strips quoted history and wraps content in an unforgeable boundary" |
| Read and send permissions separated | "requests read-only and send-only scopes separately"; Gmail "sends … using the send-only token" |
| Follow-ups need approval and stop on reply | "drafts follow-ups … which still need approval, and stops when the customer replies"; "lets the owner stop a follow-up sequence" |
| Learning only as suggestions | "records edit feedback as suggestions, never as rule changes"; "treating price and date changes as one-off" |
| AI pause and budget | "holds processing when the owner pauses AI or the budget is spent" |
| AI failure handling | "routes AI failures to the owner instead of guessing" |
| Audit | "records every state transition with actor"; DB "append-only audit log" |

## Browser test of the dashboard

A Playwright script drove the built dashboard in Chromium, in sandbox demo mode, on an iPhone 13 profile and on a 1280 px desktop:

- The 8 synthetic sample emails were processed and sorted by priority. Complaint and gas smell came first as **critical**.
- The quote email produced an **estimate** of £210 from the example rules (half load £180 + mattress £20 + one floor £10, VAT inclusive). Approve & send then confirm recorded **sent sandbox**.
- The gas email was critical and high risk, and the draft began with the National Gas Emergency Service guidance (0800 111 999).
- The prompt-injection email was flagged `possible_prompt_injection` and classed **high risk**. It was not priced at the £1 the email demanded.
- The executable attachment (`invoice.pdf.exe`) was **blocked**.
- Editing a draft hid the Approve button until the changes were saved. Saving created **version 2**, which then needed approval.
- No browser console errors.

Screenshots are in `docs/screenshots/`.

## NOT tested (needs real credentials or infrastructure)

| Area | Status |
|---|---|
| Real Claude API calls | **Not run.** No API key was available. Tests use the offline stand-in. The request code was written against the SDK documentation and type-checks against `@anthropic-ai/sdk`, but output quality, cost per email and refusal handling have not been observed. |
| Real Gmail / Google Workspace | **Not run.** Request and response shapes are tested with mocks only. OAuth consent, Pub/Sub push delivery, `history.list` and sending have not been exercised. |
| Real Microsoft 365 / Outlook | **Not run.** Same as Gmail. Subscription validation and the createReply → send sequence are untested against Graph. |
| Real A2 Hosting mailbox (IMAP/SMTP) | **Reading verified 8 Dec 2026:** from the deployed Supabase Edge Function, the owner connected info@croydonwaste.co.uk (TLS certificate on `mail.croydonwaste.co.uk`:993 accepted, login and read-only EXAMINE succeeded), and the 12:25 scheduled poll completed without errors. **Sending (SMTP 465) not yet tried.** Earlier status: Tested only against an in-memory fake server. The development container cannot open direct mail connections, so even the TLS certificate on `mail.croydonwaste.co.uk` was not checked. Supabase blocks outbound 25 and 587; 465 is not documented either way. The first connection from the dashboard is the real test. |
| Supabase deployment | **Not run.** Migrations 1–3 run on PGlite (Postgres-compatible) rather than a Supabase project. Migration 4 (Vault) has never been executed. Edge Functions have been type-checked but not deployed. pg_cron scheduling is untested. |
| Supabase data source in the dashboard | Type-checked only. The browser test used the demo data source. |
| Telegram notifications | Tested with a mocked network: urgent alerts and the hourly digest contain no customer data and link to the dashboard. Not sent to a real bot. |
| Load and volume | Not tested. |
| Accessibility audit | Not carried out beyond semantic HTML and labels. |

**Recommendation:** connect one business and one inbox in a staging Supabase project, in sandbox mode, and run real emails for at least a week before authorising live sending.
