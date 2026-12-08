# WhatsApp agent — system architecture

**Status key** used throughout these documents:
- **Built and tested**: code exists and is covered by the automated tests (in-memory engine, plus the real SQL migrations on embedded Postgres).
- **Built, not tested live**: code exists but has not been run against the real external service (Meta, Supabase hosted, Anthropic, Deepgram), because no credentials were available in the development environment.
- **Proposed**: designed and documented only.

## What it is

The WhatsApp channel is part of Mailroom (the Prompt K email agent). It is not a separate product. Both channels share one set of businesses, pricing rules, knowledge, safety rules, memberships, notifications, audit log and AI budget. WhatsApp-specific records live in their own tables (`wa_*`) behind a separate repository interface (`WaRepository`), so none of the email guarantees changed.

It connects only through Meta's official **WhatsApp Business Cloud API** (Graph API v26.0). It does not scrape WhatsApp Web, use a personal account or use any unofficial library.

## Flow of one customer message

```
Meta Cloud API ──webhook (signed)──▶ whatsapp-webhook Edge Function
   1. verify X-Hub-Signature-256 (app secret)            ── refuse if wrong
   2. parse: messages, statuses, echoes, template/quality events
   3. ingest each message (oldest first):
        - number authorised? business active?            ── else ignore
        - coexistence echo (owner typed in the app)?     ── take-over, AI stops
        - store once per (number, wamid)                 ── duplicates ignored
        - STOP / opt-out?                                ── opt out, cancel follow-ups
        - emergency wording?                             ── critical + immediate alert (+ owner-approved safety text)
        - "speak to a person"?                           ── take-over + immediate alert
        - put into a batch (turn) and wait for the customer to finish
   4. reply 200 to Meta; keep working in the background (EdgeRuntime.waitUntil)
   5. after the quiet period: process the batch
        analyse (Claude Haiku) ─▶ facts / stage / tags (grounded in the customer's words)
        price (code, approved rules only) ─▶ draft (Claude Sonnet) ─▶ checks
        ─▶ permission engine ─▶ automatic send (mode 2/3, if allowed) or approval queue
scheduler Edge Function (pg_cron, every 5 min): safety net for batches, follow-ups, reminders, review requests
wa-api Edge Function: every owner action, re-checking the user's role server-side
```

## Components

| Component | File | Status |
|---|---|---|
| Webhook signature, handshake, parser, Graph client (send, media, templates, health) | `src/providers/whatsapp-cloud.ts` | Parser/signature: built and tested. Graph calls: built, not tested live |
| Voice-note transcription (Deepgram EU, nova-3, en-GB) | `src/providers/transcription.ts` | Built, not tested live; off by default |
| Turn state machine (20 states) | `src/core/wa/state-machine.ts` + `wa_turn_transitions` table | Built and tested (TS and SQL compared by a test) |
| Batching | `src/core/wa/batching.ts` | Built and tested |
| 24-hour window and template compliance, opt-out / human / AI-question detection | `src/core/wa/compliance.ts` | Built and tested |
| Permission engine (modes 1–3, per-action switches, never-automatic list) | `src/core/wa/permissions.ts` | Built and tested |
| Conversation memory (grounded facts, stages, tags) | `src/core/wa/memory.ts` | Built and tested |
| Photo estimate → price band | `src/core/wa/photo-estimate.ts` | Built and tested (mapping). Photo analysis by Claude: built, not tested live; off by default |
| Approval hashing and verification | `src/core/wa/approval.ts` | Built and tested |
| Document send checks | `src/core/wa/documents.ts` | Built and tested (no document source connected yet) |
| Email ↔ WhatsApp customer matching | `src/core/wa/cross-channel.ts` | Built and tested (logic only; not shown in the UI yet) |
| AI prompts and schemas (no price field) | `src/ai/wa-llm.ts`, `src/ai/wa-schemas.ts` | Built, not tested live; offline stand-in tested |
| Pipeline (ingest, process, emergencies, system messages) | `src/server/wa-pipeline.ts` | Built and tested |
| Send engine (re-checks everything, sandbox by default) | `src/server/wa-send-engine.ts` | Built and tested (sandbox and fake provider) |
| Owner actions and scheduler housekeeping | `src/server/wa-actions.ts` | Built and tested |
| HTTP handlers | `src/server/wa-http.ts` | Built and tested |
| Memory and Supabase repositories | `src/server/wa-repository.ts`, `src/server/supabase-wa-repository.ts` | Memory: tested. Supabase: built, not tested against a hosted project |
| Database (tables, RLS, triggers, Vault token functions) | `supabase/migrations/20261209000001_whatsapp.sql`, `…02_wa_vault.sql` | Built and tested on embedded Postgres (Vault part not testable there) |
| Edge Functions | `supabase/functions/whatsapp-webhook`, `wa-api`, `scheduler` | Built, not deployed; not type-checked with Deno (Deno was not available) |
| Dashboard (inbox, conversation, settings) | `src/app/pages/whatsapp.tsx`, `src/app/wa-data.ts` | Built; demo flow checked in a headless browser |

## Key design decisions

1. **Turns, not single messages.** A turn is one batch of customer messages (or one business-initiated message). Approvals, drafts and sends hang off a turn. A new customer message supersedes a pending reply and the AI rewrites it with everything said.
2. **Automatic sending is an approval too.** In modes 2 and 3 the system creates an approval with `approved_by = 'automation'`. The same send engine and database triggers then apply, so nothing bypasses the checks.
3. **Code decides money and dates.** The AI schema has no price field. Prices come from `calculateQuote` on approved rules, or from a price the owner types. Booking wording is blocked unless the owner confirmed the booking or entered availability.
4. **Defence in depth.** The permission engine decides; the send engine re-checks at the last moment (kill switch, takeover, pauses, opt-out, window, template status, mode); the database refuses invalid approvals and sends.
5. **Sandbox first.** Nothing is sent to Meta until the group owner types the live-sending phrase. Every business starts in mode 1 (draft and approve).

## Continuous monitoring — what exists

Monitoring depends on infrastructure that is **not yet deployed**: Meta's webhook calling the `whatsapp-webhook` Edge Function, and pg_cron calling `scheduler` every 5 minutes. Until those are deployed and the number is connected, nothing is being monitored.
