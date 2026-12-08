# Final implementation report — WhatsApp Business AI agent (Prompt L)

Date: 8 December 2026. Branch: `claude/whatsapp-business-ai-agent-w4mxk4`.

## Summary

A WhatsApp channel has been built into Mailroom, the existing email agent. It connects through Meta's official Cloud API only. It reads customer messages, batches them, understands and prices them from approved rules, drafts replies, and either waits for a person (mode 1, the default for every business) or sends routine messages automatically where the owner has switched that on. It handles opt-outs, requests for a person, owner takeovers from the WhatsApp Business app, emergencies, follow-ups, booking reminders and review requests, and has an emergency stop.

**Nothing is deployed or connected.** No Meta account, number, token, Supabase project or API key was available in the development environment. The system runs in sandbox, and the demo dashboard runs entirely in the browser.

## Status by area

| Area (prompt phases) | Status |
|---|---|
| Official Cloud API integration, webhook verification and parsing | Built and tested (parsing/signature); live calls built, not tested |
| Automation modes 1–3, default 1, owner authorisation | Built and tested |
| Webhook dedupe, out-of-order handling, retries | Built and tested |
| Batching (quiet period, maximum wait, supersede and rewrite) | Built and tested |
| Conversation memory, stages, tags, classification | Built and tested (with offline AI); Claude prompts not tested live |
| Trade-specific information gathering (waste, commercial waste, plumbing/heating, electrical, scrap vehicles, recovery, window/gutter cleaning, locksmiths) | Built (shared with email) and tested for waste |
| Photo analysis → load estimate → price | Mapping built and tested; Claude photo analysis not tested live; off by default |
| Voice notes | Built (Deepgram EU); not tested live; off by default |
| Deterministic pricing, no invented prices | Built and tested (shared engine) |
| Documents (waste transfer notes, invoices) | Send checks built and tested; **no document source connected** (WasteWise/Xero import proposed) |
| Calendar and availability | **Not integrated.** Bookings are confirmed by the owner in the dashboard; the AI cannot commit to times otherwise |
| Approval and notification engine | Built and tested |
| Human takeover, pauses, emergency stop | Built and tested (including coexistence echoes) |
| Follow-ups, reminders, review requests | Built and tested |
| Invoices and payments | **Proposed.** Stage "payment received" can be set by hand; no payment integration |
| Complaints, legal, refunds | Always held for a person; tested |
| Emergency escalation | Built and tested |
| Dashboard (mobile-first inbox, conversation, settings, templates, numbers) | Built; demo checked in a headless browser |
| Integration with the email agent | Shared data and engine built; cross-channel matching logic built, not in the UI |
| Sales approach without manipulation | In the drafting instructions (no false urgency or scarcity); not separately measurable |
| Controlled learning | Edits stored as suggestions for the owner; nothing changes automatically |
| Multilingual | The AI replies in the customer's language and gives the owner an English translation; uncertain translations are never automatic. Not tested live |
| Analytics | AI usage per business recorded; **WhatsApp-specific analytics (response times, conversion) proposed** |
| Security, prompt-injection defence | Built and tested |
| UK GDPR / PECR | Measures built; assessment written; privacy notices, processor terms and retention are owner actions |
| 24-hour window and template compliance | Built and tested |
| Template register | Proposed templates written; **none submitted to Meta** |
| Reliability and kill switch | Built and tested |
| Cost estimates | Written (100 / 500 / 1,000 / 5,000 conversations) |
| Staged roadmap | Below |

## What you need to provide

| Needed | For |
|---|---|
| Meta Business portfolio access (and verification if Meta asks) | Connecting numbers, display names, higher messaging limits |
| Decision per number: coexistence (keep the app) or new API-only number | Integration |
| System-user access token per WABA | Stored in Vault |
| Meta app secret and a verify token | Webhook security |
| Payment method on the WABA | Paid messages |
| Template submissions in WhatsApp Manager | Messages outside the 24-hour window |
| Anthropic API key (already needed for email) | Real AI instead of the offline demo |
| Optional Deepgram key | Voice notes |
| Supabase project (already needed for email) | Database and functions |
| Google review links per business | Review requests |
| Privacy notice updates, processor terms, retention period | UK GDPR |

## Known limitations

- Monitoring only exists once the webhook and scheduler are deployed; until then nothing is watched.
- "Sent" means Meta accepted the message; delivery is shown only when Meta reports it.
- No calendar, document store, invoicing or payment integration.
- No Embedded Signup inside the dashboard.
- Edge Functions were not type-checked under Deno here.
- No load testing.

## Roadmap

1. **Stage 1 — Sandbox (1–2 weeks):** deploy, connect one number per business with coexistence, mode 1, sandbox. Review drafts daily; adjust knowledge and pricing rules.
2. **Stage 2 — Live, mode 1 (2–4 weeks):** authorise live sending; every message still approved by you. Submit and get templates approved.
3. **Stage 3 — Mode 2 for routine replies** on one business, then others, once drafts need few edits.
4. **Stage 4 — Mode 3 for selected actions** (fixed prices with photos, reminders, follow-ups, reviews), one action at a time.
5. **Stage 5 — Integrations:** calendar availability, WasteWise/Xero documents and invoices, WhatsApp analytics, cross-channel customer view, retention job, Embedded Signup.

## Deliverables

All in `docs/whatsapp/`: system architecture, business integration guide, Meta Cloud API configuration, knowledge base guide, AI system instructions, automation permission register (CSV), pricing rules guide, human approval workflow, message template register (CSV), conversation management guide, database schema, security and access control, data protection assessment, deployment guide, testing report, estimated running costs, owner user guide, email and WhatsApp integration guide, and this report.
