# Database schema

Postgres on Supabase. The migrations are in `supabase/migrations/` and are applied in filename order:

| File | Contents |
|---|---|
| `20261207000001_core_schema.sql` | Enums, all tables, triggers, RLS policies, `authorise_live_sending()` |
| `20261207000002_seed_businesses.sql` | The 19 businesses from the brief, all **inactive**, VAT status "unknown", no prices |
| `20261207000003_rpc.sql` | `create_draft_with_version()`, which creates a draft and its first version in one transaction (service role only) |
| `20261207000004_vault_tokens.sql` | `store_account_secret`, `get_account_secret` and `delete_account_secret`: OAuth refresh tokens in Supabase Vault (service role only) |

Migrations 1–3 are executed in the test suite against embedded Postgres (PGlite). Migration 4 needs the Vault extension, which PGlite lacks, so it has **not** been executed in testing.

## Tables

| Table | Purpose | Key rules |
|---|---|---|
| `app_settings` | Single row: sending mode, AI pause, monthly budget, approval lifetime, historical-import flag | A check constraint means `live` requires `live_sending_authorised_at/by`. Updatable only by the group owner. Live mode can only be set through `authorise_live_sending('I authorise live email sending')`. |
| `businesses`, `business_profile_versions` | Business profile (JSONB), vertical, `active`, identity markers | Each change is snapshotted to the versions table and audited. |
| `business_members` | user ↔ business ↔ role (`viewer` < `approver` < `owner`); a null business means group owner | Used by `has_role()` in every policy. |
| `knowledge_entries`, `knowledge_versions` | FAQs, policies, templates per business | Versioned by trigger. |
| `pricing_rules`, `pricing_rule_versions` | Owner-approved price rules | Versioned by trigger. Only `approved and active` rules are used. |
| `email_accounts` | Inbox per business, with provider, status, cursor, watch id/expiry and `connected_at` | |
| `email_account_secrets` | Pointers to Vault secrets, separate for `read` and `send` | No client policies, so there is no browser access at all. |
| `email_messages` | Inbound emails with classification, priority, state and risk flags | Unique (account, provider message id). A trigger checks the business matches the account. |
| `attachments` | Inbound attachment metadata and scan status | |
| `quotations` | Output of the rules engine (lines, VAT, status, rules used) | |
| `drafts`, `draft_versions` | Draft with review checklist; immutable versions holding the exact final email and its SHA-256 | Versions cannot be updated or deleted. The sending account is pinned to the email's account. |
| `approvals` | Approval of one version: hash, approver, expiry, thread fingerprint, revoked_at | A trigger requires the hash to match the version, the version to be current, no blocks, and approver role. Only one active approval per version. |
| `send_records` | One per draft version: idempotency key, our Message-ID, status | A trigger requires an active matching approval. `confirmed` is final. Rows cannot be deleted. |
| `outbound_messages` | What was actually sent, or simulated in sandbox | |
| `email_state_transitions` | The allowed state machine, mirrored from `src/core/state-machine.ts` (a test asserts they match) | The trigger on `email_messages` rejects any other transition. `approved`/`queued_for_sending` need an active approval; `sent` needs a confirmed send; `sent_sandbox` needs a simulated one. |
| `customers` | Lightweight CRM (stage, last contact) | |
| `follow_up_loops` | Open conversations awaiting the customer | |
| `notifications` | Alerts sent (text contains no personal data) | |
| `feedback_records` | Edits analysed into suggestions; the owner decides | |
| `ai_usage` | Tokens and cost per model call | |
| `integration_health` | Sync and push health per inbox | |
| `audit_log` | Append-only record of state changes, config changes, approvals and sends | Update and delete are blocked by trigger. |

## Email states

`received → queued_for_analysis → analysing → classified → draft_generated → awaiting_approval | owner_input_required → (editing) → approved → queued_for_sending → sending → sent`

Side states:
- `sent_sandbox`
- `sending_failed`, which can be retried
- `rejected`
- `snoozed`
- `no_reply_required`
- `closed`

The full transition table is in `src/core/state-machine.ts`.

## Access model (RLS)

- **Browser users** (`authenticated`) can read rows for businesses they are members of. Owners can edit profiles, knowledge, pricing rules, account status and settings (group owner only). They **cannot** write emails, drafts, approvals, send records or the audit log directly. Those writes go through the `api` Edge Function.
- **The service role** (Edge Functions only) performs workflow writes. The triggers above still apply to it, so a bug in application code cannot bypass approval.
- `anon` has no access.
