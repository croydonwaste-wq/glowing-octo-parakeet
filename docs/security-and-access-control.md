# Security and access control

## Users and roles

People sign in to the dashboard with a one-time email link (Supabase Auth). Open sign-up is disabled (`shouldCreateUser: false`), so users must be invited by the administrator.

| Role | Scope | Can |
|---|---|---|
| Group owner | All businesses (`business_members.business_id` null) | Everything, including activating businesses, settings, live-sending authorisation and the audit log |
| Owner | One business | Edit that business's profile, knowledge and pricing; connect its inboxes; approve and send |
| Approver | One business | Review, edit, approve and send that business's emails |
| Viewer | One business | Read only |

The roles are enforced twice:
- in application code (`canAct`), for every action;
- in Postgres row-level security (`has_role`), for every read.

Browser sessions cannot write emails, drafts, approvals, send records or the audit log at all.

## Secrets

| Secret | Where it lives |
|---|---|
| Claude API key, Google and Microsoft client secrets, webhook tokens, cron secret, Telegram token | Supabase Edge Function secrets (`supabase secrets set`). Never in the repository, the browser bundle or the docs. |
| OAuth refresh tokens, and IMAP mailbox passwords, per inbox and per purpose (read/send) | Supabase Vault. The `email_account_secrets` table has no client policies. A password is sent once from the dashboard to the `api` function over HTTPS, checked against the mail server, stored, and never returned or logged. |
| IMAP/SMTP server names | `email_accounts.server`. Not secret; a database check refuses a `password` key there. Only the `api` function, with the password re-entered, may change them, so a stored password cannot be redirected to another server. |
| Supabase service-role key | Edge Function environment only (provided by Supabase). |
| Dashboard | Only the public Supabase URL and anon key (`VITE_…`). |

`.env*` files are git-ignored. `.env.example` contains placeholders only.

## Inbound endpoints

| Endpoint | Authentication |
|---|---|
| `gmail-push` | Shared secret in the Pub/Sub push URL (`?token=`), compared in constant time |
| `graph-notify` | Per-account HMAC `clientState`. The subscription validation token is echoed only as text. |
| `scheduler` | `x-cron-secret` header, from the pg_cron job via Vault |
| `oauth-callback` | HMAC-signed, 10-minute `state` binding the account, purpose and user. The user must be the business owner. |
| `api` | Supabase JWT, verified with `auth.getUser`. Role checked per action. |

## Sending safeguards

- **Sandbox by default.** Going live requires all of the following:
  - the group owner;
  - typing `I authorise live email sending`;
  - the `authorise_live_sending` database function.
  A database constraint makes `live` impossible without that authorisation. The change is audited.
- **Send permission is a separate OAuth grant** from read permission.
- Exact-text approval with a hash, re-verified at send time and by a database trigger.
- One send record per version, plus our own Message-ID, gives idempotency.
- The email header builder rejects line breaks in addresses and subjects (header injection) and encodes non-ASCII safely.

## AI-specific risks

See [ai-agent-system-instructions.md](ai-agent-system-instructions.md#prompt-injection-defences-enforced-in-code-not-only-in-the-prompt). The model has no tools, and its output is validated text that a person must approve.

## Attachments

Inbound attachments are **blocked** if any of these apply:
- an executable or script type (`.exe`, `.js`, `.bat`, `.scr` and similar, including names like `invoice.pdf.exe`);
- a macro-enabled Office document (`.docm`, `.xlsm` …);
- larger than 25 MB;
- an unknown type.

Blocked attachments are never opened or passed to the AI, and they raise a `suspicious_attachment` flag. Attachment content is not downloaded in the current deployment. There is **no antivirus engine**. Treat attachments in the original mailbox with normal care.

## Audit

The audit log is append-only, enforced by a trigger. It records:
- every state change (with who and when);
- every approval and send;
- configuration changes to businesses, knowledge, pricing and settings;
- inbox connections.

## Known gaps

- No multi-factor authentication is enforced on dashboard sign-in. You can turn on MFA in Supabase Auth settings; it is recommended for the group owner.
- No rate limiting on the `api` function beyond Supabase defaults.
- No external penetration test has been carried out.
- IMAP/SMTP mailboxes use the mailbox password itself, not a limited token. Anyone with owner access can therefore cause the system to log in as that mailbox. Use a strong, unique mailbox password, and change it in cPanel if an owner account is ever compromised.
