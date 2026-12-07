# System architecture

Mailroom is one central system that watches several business inboxes, drafts replies with AI, and **sends nothing until a person approves the exact final email**.

## Components

```
 Gmail / Google Workspace ──push (Pub/Sub)──┐
 Microsoft 365 / Outlook ──Graph webhook────┤
                                            ▼
                        Supabase Edge Functions (Deno)
   gmail-push · graph-notify · scheduler (every 5 min) · api · oauth-callback
                                            │
             ┌──────────────────────────────┼─────────────────────────────┐
             ▼                              ▼                             ▼
      Pipeline (ingest →             Send engine                  Owner actions
      analyse → quote →        (approval re-checked,          (edit, approve, reject,
      draft → validate →        idempotent, sandbox/live)      regenerate, snooze …)
      review → notify)
             │                              │
             ▼                              ▼
     Claude API (classify:          Gmail API / Microsoft Graph
     Haiku 5.5; draft: Opus 5.5)    (send scope granted separately)
             │
             ▼
   Supabase Postgres (RLS, approval/send triggers, audit log, Vault for OAuth tokens)
             ▲
             │  reads under RLS; workflow actions via the `api` function
   Dashboard (React PWA, mobile-first) ── notifications (Telegram, no personal data)
```

| Layer | Where | Notes |
|---|---|---|
| Domain core | `src/core/` | Pure TypeScript: state machine, approval hashing, quotation engine, safety rules, loop guard, prompt-injection handling, validators, review checklist, follow-up rules, feedback analysis. Runs in browser, Node and Deno. |
| AI | `src/ai/` | `ClaudeLlm` (structured outputs with zod schemas, prompt caching), `OfflineLlm` (deterministic keyword stand-in for tests and the demo), cost table. The AI never outputs prices. |
| Providers | `src/providers/` | Gmail and Microsoft Graph clients, MIME builder (header-injection safe), push decoding. |
| Server | `src/server/` | Repository port (memory + Supabase), pipeline, send engine, owner actions, OAuth, sync, HTTP handlers, notifier. |
| Database | `supabase/migrations/` | Schema, RLS, triggers that re-enforce the approval and send rules inside Postgres. |
| Edge Functions | `supabase/functions/` | Thin `Deno.serve` wrappers around `src/server/http.ts`. `scripts/sync-functions.mjs` copies the engine into `_shared/app` before deploy. |
| Dashboard | `src/app/` | React 19 + Tailwind v4 PWA. Runs as a self-contained sandbox demo when no Supabase URL is configured. |

## Request flows

**Incoming email.** A provider push arrives at `gmail-push` or `graph-notify`. The caller is checked with a shared token or an HMAC clientState. Then `syncAccount` lists the new message ids since the stored cursor. For each message, `Pipeline.ingest` runs these checks:

1. The account must be authorised and the business active.
2. Own sent items and drafts are skipped.
3. Mail received before the inbox was connected is recorded but not drafted.
4. Duplicates are dropped, using a unique index on (account, provider message id).
5. Any approval elsewhere in the same thread is revoked, because a new customer message makes it stale.
6. The loop guard runs (auto-replies, bulk mail, our own addresses, rate per sender).

Messages that pass are queued. The cursor advances only after ingest succeeds. The 5-minute scheduler also polls as a safety net and renews push subscriptions.

**Processing** (`Pipeline.process`):

1. Check the AI-pause switch and the monthly budget.
2. Redact card numbers, bank details and passwords.
3. Strip quoted text and invisible characters.
4. Wrap the customer text as untrusted data.
5. Analyse with Claude (classification, priority, extracted fields, quote *inputs*).
6. Apply the deterministic safety rules, which can only raise priority.
7. Price with the deterministic quotation engine.
8. Draft with Claude.
9. Build the exact final email, including the signature.
10. Validate the draft: invented prices, details from another business, forbidden promises, mention of AI.
11. Build the review checklist and category.
12. Save an immutable draft version and notify the owner without personal data.

**Approval and sending.** The dashboard shows the exact final email. Approving records `{version id, SHA-256 of the canonical final email, thread fingerprint, expiry}`. Sending re-checks everything (`verifyApproval`) and then claims a unique send record per version (idempotency).

- **Sandbox mode** records `simulated` and never contacts a provider.
- **Live mode** sends with our own Message-ID. On a timeout, the sender's Sent folder is searched for that Message-ID before anything is retried. The email is marked `sent` only after the provider confirms it.

Postgres triggers enforce the same rules a second time:
- An email cannot reach `sent` without a confirmed send record.
- A send record cannot be created without an active approval whose hash matches.
- Live mode cannot be switched on without the owner's authorisation.

## Key design decisions

| Decision | Reason |
|---|---|
| Prices come only from owner-approved rules, never from the model | The brief forbids invented prices. The draft validator also blocks any money amount that does not match the calculated quote. |
| Approval bound to a content hash, not to a draft id | Any edit, regenerate or new inbound message invalidates it automatically. |
| One send record per draft version, plus our own Message-ID | Safe retries after timeouts without double-sending. |
| Read and send permissions granted separately | Monitoring can be connected without ever granting send rights. |
| Sandbox is the default and cannot be left from the dashboard alone | Live sending needs the group owner and a typed confirmation phrase. The change is audited. |
| Workflow writes only via the service role | Browser users can read under RLS but cannot change email state directly. |
| Offline AI stand-in | Tests and the demo run with no key and no cost. It is clearly labelled and not a substitute for Claude. |

## Known limitations

- Attachment *content* is not downloaded or analysed: the pipeline runs with `reader: undefined`. Attachments are scanned by name, type and size only. Image analysis exists behind `ANALYSE_IMAGES` but is untested against a real provider.
- There is no calendar integration, so availability is never stated unless the owner types it in.
- Outbound attachments: the send engine re-hashes attachment bytes against the approved hash, but no attachment store is wired into the deployment. A reply that lists an attachment is therefore **refused** at send time ("Attachment … is unavailable") rather than sent without it. Replies are text-only for now.
- There is one notification channel (Telegram). Email and SMS alerts are not built.
