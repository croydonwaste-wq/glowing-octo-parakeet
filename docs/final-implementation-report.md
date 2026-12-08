# Final implementation report

## Summary

A working multi-business email triage, drafting and **mandatory human-approval** system has been built, with tests. Its parts:

- **Domain engine** (TypeScript): state machine, exact-text approval, deterministic quotation engine, safety rules, loop prevention, prompt-injection defences, draft validators, review categories, follow-ups, learning suggestions.
- **Claude integration**: classification with Haiku 5.5, drafting with Opus 5.5. The output is structured and the AI never sets prices.
- **Gmail and Microsoft 365 integrations**: read and send permissions are separate. Push plus polling. Sending is idempotent and reconciles against Sent items.
- **IMAP/SMTP integration** for mailboxes on ordinary hosting such as A2 Hosting (Croydon Waste's `info@croydonwaste.co.uk`): read-only IMAP polling on port 993, SMTP on port 465. The password is stored in Vault. An uncertain send is never repeated automatically.
- **Supabase backend**:
  - schema with row-level security;
  - database triggers that independently enforce approval and send rules;
  - Vault token storage, an append-only audit log;
  - 5 Edge Functions and a cron scheduler.
- **Mobile-first dashboard (PWA)**: overview, inbox, approval workspace, businesses (profile, activation, pricing, knowledge), follow-ups, analytics, settings and audit log. It doubles as a self-contained sandbox demo.
- **Documentation**: the 14 documents in `docs/`.

**The system is in sandbox mode and cannot send customer email until you deploy it, connect inboxes, and authorise live sending yourself.**

## Completed and tested

123 automated tests pass. See [testing-report.md](testing-report.md) for the list and the mapping to the brief's requirements. A browser test of the built dashboard also passed on mobile and desktop.

| Area | Status |
|---|---|
| Multi-business profiles, all starting inactive, owner activation | Done, tested |
| Versioned knowledge base and pricing rules | Done, tested (DB triggers) |
| Classification, priority, critical safety cases with official guidance | Done, tested (offline AI + deterministic rules) |
| Quotation engine (12 rule types, VAT handling, estimates, previously agreed prices, no invention) | Done, tested |
| Draft validation (invented money, other businesses' details, forbidden commitments, AI mentions) | Done, tested |
| Review checklist and categories (no fake percentages) | Done, tested |
| Exact-text approval, invalidated by edits, new customer messages, expiry or revocation | Done, tested in code and in Postgres |
| Sandbox sending; live sending only after owner authorisation | Done, tested |
| Idempotent sending; Sent-folder check after a timeout; sent only when confirmed | Done, tested with a fake provider |
| IMAP/SMTP mailboxes (A2 Hosting) | Done, tested against a fake IMAP/SMTP server |
| Deduplication, loop prevention, no historical import | Done, tested |
| Attachment screening (block executables, macros, oversize, unknown types) | Done, tested |
| Follow-ups (need approval, stop on reply or owner action) | Done, tested |
| Learning from edits as suggestions only; one-off prices never become rules | Done, tested |
| Role-based access and business isolation (RLS) | Done, tested on embedded Postgres |
| Notifications without personal data (instant + hourly digest) | Done, tested with a mocked Telegram |
| AI pause switch and monthly budget | Done, tested |
| Audit log (append-only) | Done, tested |
| Dashboard (mobile PWA) | Done; browser-tested in demo mode |

## Built but NOT tested against the real services

These need credentials that were not available. **They should be treated as unproven until run.**

- Claude API calls (`src/ai/claude.ts`): the drafting quality and real cost are unknown.
- Gmail and Microsoft Graph: OAuth, push, polling and sending.
- IMAP/SMTP against the real A2 Hosting server: login, TLS certificate name, whether Supabase allows outbound port 465, polling and sending.
- Supabase deployment: the migrations against real Supabase, the Vault migration, Edge Functions, and pg_cron.
- Dashboard against Supabase (sign-in, reads under RLS, API calls).

## Not built (gaps against the brief)

| Item | Note |
|---|---|
| Calendar integration | Availability is never stated unless you type it in. Booking confirmations need your input. |
| Attachment content analysis and outbound attachments | Inbound attachments are screened by type and size only; content is not downloaded. Replies with attachments are refused at send time instead of being sent without them. |
| Antivirus scanning | None. Blocked types are never opened. |
| Retention and automatic deletion | You need to decide periods first. See [data-protection-assessment.md](data-protection-assessment.md). |
| Email or SMS alerts | Telegram only. |
| CRM pipeline screen | A `customers` table with stages exists, but there is no dashboard page for it yet. |
| Inbox creation from the dashboard | Inbox rows are added by SQL (one line per inbox); connecting is done from the dashboard. |
| User management screen | Users are invited in Supabase and given roles by SQL. |

## What you need to provide

### Accounts and subscriptions

1. **Supabase project.** A paid plan is advisable for production.
2. **Anthropic API account and key**, with a spending limit set in the Anthropic console.
3. **Google Cloud project**: OAuth client, Gmail API, Pub/Sub topic and push subscription. Needed only for Gmail/Workspace inboxes.
4. **Microsoft Entra app registration**. Needed only for Microsoft 365/Outlook inboxes.
5. **Static hosting** for the dashboard.
6. **Telegram bot** (optional).

### Credentials (set as Supabase secrets, never in files)

`ANTHROPIC_API_KEY`, `GOOGLE_CLIENT_ID`/`SECRET`, `MICROSOFT_CLIENT_ID`/`SECRET`, `GMAIL_PUBSUB_TOPIC`, plus generated random values for `OAUTH_STATE_SECRET`, `CRON_SECRET`, `GMAIL_PUSH_TOKEN` and `GRAPH_CLIENT_STATE_KEY`. Optionally `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID`. See `.env.example`.

### Information only you can confirm

1. **Which businesses are trading**, and which to activate first.
2. **For each inbox:** the address, and whether it is Google Workspace, personal Gmail, Microsoft 365/Outlook, or ordinary hosting with IMAP/SMTP (as Croydon Waste's A2 Hosting mailbox is).
3. **For each business:**
   - VAT status, rate and number;
   - registered name and company number;
   - waste carrier or other licence numbers;
   - insurance wording;
   - opening hours, service area, services offered and not offered;
   - payment, booking and cancellation policies;
   - signature.
4. **Prices** for each business, with VAT treatment.
5. **Who else** should have access, and with which role.
6. **The notification channel**, and who receives urgent alerts.
7. **The data controller(s)**, retention periods and privacy-notice wording.

### Manual configuration

Follow [deployment-guide.md](deployment-guide.md) in order. It covers the database, users, Edge Functions and secrets, the scheduler, the dashboard, then one business and one inbox in sandbox, then live.

## Owner approvals required

| Decision | Where |
|---|---|
| Activate each business | Businesses → Activate |
| Approve each pricing rule and knowledge entry | Businesses |
| Connect each inbox (read), and separately grant send permission | Settings → Connected inboxes |
| Allow processing of mail received before connection | Settings (off by default) |
| **Authorise live sending** (group owner, typed phrase) | Settings → Sending mode |
| Approve every individual reply, including follow-ups | Approval screen |
| Accept learning suggestions | Analytics (suggestions only; nothing applies automatically) |

## Deployment status (8 December 2026)

| Item | Status |
|---|---|
| Supabase project `kllgschedhqfmjtgjwcw` (Ireland) | Database migrated; Vault store/read checked with a rolled-back test value |
| Edge Functions `api`, `scheduler`, `gmail-push`, `graph-notify`, `oauth-callback` | Deployed, active |
| Scheduler (every 5 minutes) | Running; the first 28 scheduled runs all returned 200. A call with a wrong secret is refused (403) |
| Secrets | Anthropic key (added by the owner) and generated internal secrets set; values never displayed |
| Auth | Public sign-ups off, 12-character minimum password, two-factor available |
| Dashboard | Hosted on Netlify (`thriving-marigold-76ee0c.netlify.app`); set as the Auth site URL, allowed redirect and API origin. From outside it returned Netlify's login page (401), so check the site is claimed and its visitor access is as intended |
| Owner user | Created by the owner; given the group-owner role |
| Croydon Waste | Activated by the owner. Inbox info@croydonwaste.co.uk connected read-only over IMAP (verified with a real poll). Prices awaiting approval. Sending mode **sandbox** |

## Current blockers

1. Supabase is deployed (see above). Google/Microsoft app credentials are not provided; they are only needed for Gmail or Microsoft inboxes, not for Croydon Waste's A2 mailbox.
2. Business details, VAT status, licences and prices are not entered, so every business is inactive and unpriced, by design.
3. For personal @gmail.com inboxes, Google's restricted-scope verification may be needed before production use.

## Costs

Estimated AI cost: about **$0.023 per email** with Opus drafting, or about $0.012 with Sonnet drafting. For 1,000 emails a month that is roughly $23, or $12 with Sonnet. Infrastructure is mostly existing subscriptions plus a Supabase plan. Details and assumptions are in [estimated-running-costs.md](estimated-running-costs.md).

## Recommended rollout

1. **Week 0.** Try the sandbox demo (`npm run dev`). Fill in one business's profile and prices.
2. **Week 1.** Deploy to Supabase in sandbox. Connect one inbox read-only. Review real drafts daily and approve in sandbox. Check classification, prices and tone. Check AI cost on the Analytics page.
3. **Week 2.** Grant send permission. Authorise live sending. Send real replies for that one business only.
4. **Then** add the remaining businesses one at a time, each in the same order.
