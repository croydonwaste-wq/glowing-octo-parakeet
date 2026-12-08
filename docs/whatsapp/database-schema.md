# Database schema (WhatsApp)

Migrations: `supabase/migrations/20261209000001_whatsapp.sql` (tables, triggers, RLS, grants) and `20261209000002_wa_vault.sql` (token functions; needs Supabase Vault). Each table keeps the full record in `data` (jsonb) plus the columns the database needs to enforce the rules itself.

**Status:** built and tested on embedded Postgres (PGlite) by `tests/database.test.ts`, except the Vault functions, which need a real Supabase project.

| Table | Key columns | Purpose / guarantees |
|---|---|---|
| `wa_settings` (one row) | sending_mode, live_authorised_by/at, kill_switch | Sandbox by default. Check constraint: live needs an authoriser and time. Audited. |
| `wa_automation_settings` | business_id, mode, paused, mode_authorised_by/at | Mode 2/3 impossible without owner authorisation (check constraint). Audited. |
| `wa_numbers` | business_id, phone_number_id (unique), waba_id, authorised, send_enabled, status | Sending needs reading authorised (check). Audited. |
| `wa_number_secrets` | number_id, vault_secret_id | Pointer to the Vault secret. No client access at all. |
| `wa_contacts` | business_id, wa_id (unique per business), opted_out, ai_paused | One contact per business: the same phone at two businesses is two separate records. |
| `wa_conversations` | business_id, number_id, contact_id (unique pair), stage, priority, control, assigned_to | Trigger: number and contact must belong to the same business; identity can't change. |
| `wa_messages` | business_id, conversation_id, number_id, direction, author, wamid (unique per number), at | No duplicates. Trigger: business and number must match the conversation. |
| `wa_turn_transitions` | from_state, to_state | Mirrors `src/core/wa/state-machine.ts`; a test compares them. |
| `wa_turns` | business_id, conversation_id, kind, state, ready_at, lease_owner/until | Trigger enforces legal transitions and writes every state change to the audit log. Lease prevents double processing. |
| `wa_drafts` | turn_id (unique), conversation_id, business_id, current_version_id | Current version must belong to the draft (deferred constraint trigger). |
| `wa_draft_versions` | draft_id, version, author, final, content_hash, blocks | **Immutable** (no update/delete). Must be addressed to the conversation's customer from the conversation's number. |
| `wa_quotes` | business_id, turn_id | Quotation snapshot used for the draft. |
| `wa_approvals` | draft_version_id, content_hash, approved_by, expires_at, revoked_at | Only the current version, matching hash, no blocks, not expired; a person needs approver role for the business; `automation` needs owner-authorised mode 2/3 and no kill switch (except owner-approved safety text). One active approval per version. Only revocation allowed afterwards; no deletes. |
| `wa_send_records` | approval_id, draft_version_id (unique), idempotency_key (unique), status, wamid | Needs a live, matching approval; refuses opted-out customers and numbers without send permission; automatic sends refused under the kill switch; `accepted` needs a wamid and live mode, and is final; no deletes. |
| `wa_templates` | business_id, name, language (unique), category, meta_status | Name format checked. Audited. |
| `wa_follow_ups` | business_id, conversation_id, status, due_at | Business must match the conversation. |
| `wa_documents` | ref, business_id | Issued documents that may be sent (no importer built yet). |
| `wa_feedback` | business_id, draft_id, status | Edit suggestions; visible to owners only. |

Functions: `wa_save_draft(d, v)` (draft + first version in one transaction, service role only), `store_wa_token`, `get_wa_token`, `delete_wa_token` (service role only).

## Row-level security and grants

- Signed-in users can **read** WhatsApp rows only for businesses they are members of (`has_role(business_id, 'viewer')`); feedback is owner-only.
- Signed-in users have **no write access** to any WhatsApp table. All changes go through the `wa-api` Edge Function, which checks the user's role.
- `anon` has nothing. Nobody but the service role can touch `wa_number_secrets`.
