# Mailroom — AI email drafting with mandatory human approval

Mailroom watches several business inboxes (Gmail / Google Workspace, Microsoft 365 / Outlook, and IMAP/SMTP mailboxes on ordinary hosting such as A2 Hosting). For each email it:

- classifies it and sets a priority;
- prices it from **owner-approved** rules (never from AI guesses);
- drafts a reply with Claude in British English;
- **waits for a person to approve the exact final email** before anything is sent.

It also has a **WhatsApp channel** built on Meta's official WhatsApp Cloud API. It batches customer messages, drafts and prices replies the same way, and defaults every business to mode 1, where a person approves every reply. Automatic replies (modes 2 and 3) are opt-in per business and per message type. See [docs/whatsapp/](docs/whatsapp/final-implementation-report.md).

It is sandbox by default. Live sending needs explicit owner authorisation, separately for email and for WhatsApp.

![Approval screen](docs/screenshots/approval-desktop.png)

## Try it (no accounts needed)

```bash
npm ci
npm run dev        # open the printed URL: a sandbox demo with sample businesses and emails
npm test           # 181 tests: email and WhatsApp engine, workflow, providers (incl. a fake IMAP/SMTP server), real SQL migrations on embedded Postgres, HTTP handlers
npm run build      # typecheck + production PWA build
```

Without `VITE_SUPABASE_URL` the dashboard runs entirely in the browser. It uses fictional businesses, synthetic emails and a clearly labelled offline stand-in for the AI. Nothing is sent.

## Layout

| Path | Contents |
|---|---|
| `src/core/` | Domain rules: state machine, approval hashing, quotation engine, safety, loop guard, injection defences, validators, review, follow-ups, learning |
| `src/ai/` | Claude client (structured outputs, caching), offline stand-in, prompts, cost table |
| `src/providers/` | Gmail, Microsoft Graph and IMAP/SMTP clients, MIME builder and parser |
| `src/server/` | Repository (memory / Supabase), pipeline, send engine, owner actions, OAuth, sync, HTTP handlers, notifications |
| `src/app/` | React dashboard (PWA) |
| `supabase/migrations/` | Schema, RLS, approval/send triggers, seed businesses (inactive), Vault functions |
| `src/core/wa/` | WhatsApp rules: turn state machine, batching, permissions/automation modes, compliance (24-hour window, opt-out, AI disclosure), documents, photo estimates |
| `supabase/functions/` | Edge Functions: `gmail-push`, `graph-notify`, `scheduler`, `api`, `oauth-callback`, `whatsapp-webhook`, `wa-api` |
| `docs/` | Architecture, setup, operating guides, testing report, costs, final report |
| `tests/` | Vitest suites |

## Documentation

Start with **[docs/final-implementation-report.md](docs/final-implementation-report.md)**, which says what is done, what is untested, and what you need to provide. Then:

- [Business owner user guide](docs/business-owner-user-guide.md)
- [Deployment guide](docs/deployment-guide.md) and [Email integration guide](docs/email-integration-guide.md)
- [Human approval workflow](docs/human-approval-workflow.md)
- [Quotation rules](docs/quotation-rules-guide.md) and [Business knowledge base](docs/business-knowledge-base-guide.md)
- [AI agent instructions](docs/ai-agent-system-instructions.md)
- [System architecture](docs/system-architecture.md) and [Database schema](docs/database-schema.md)
- [Security and access control](docs/security-and-access-control.md) and [Data protection assessment](docs/data-protection-assessment.md)
- [Testing report](docs/testing-report.md) and [Estimated running costs](docs/estimated-running-costs.md)
- **WhatsApp:** [final report](docs/whatsapp/final-implementation-report.md), [owner guide](docs/whatsapp/business-owner-user-guide.md), [Meta setup](docs/whatsapp/meta-cloud-api-configuration-guide.md), and the rest in [docs/whatsapp/](docs/whatsapp/)

## Status

The engine, database rules and dashboard are built and tested. **Claude, Gmail, Microsoft Graph, the A2 Hosting IMAP/SMTP mailbox, Meta's WhatsApp Cloud API and the Supabase deployment have not been exercised with real credentials.** See the final report.
