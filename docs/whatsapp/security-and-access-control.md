# Security and access control (WhatsApp)

## Authentication of every entry point

| Entry point | How it is authenticated | Status |
|---|---|---|
| `whatsapp-webhook` (Meta) | HMAC-SHA256 `X-Hub-Signature-256` with the app secret, timing-safe; GET handshake with the verify token. Refuses everything if the secret is not configured. Body size limit 3 MB. | Built and tested |
| `wa-api` (dashboard) | Supabase user JWT, then a role check for the specific business on every action | Built and tested (handler); not deployed |
| `scheduler` | Shared `x-cron-secret`, timing-safe | Built and tested (handler) |
| Database | RLS per business; clients read only | Tested on embedded Postgres |

## Roles

| Role | Can |
|---|---|
| Viewer | Read conversations of their businesses |
| Approver | Approve, edit, reject, reply, take over, pause a customer or business, switch the emergency stop **on** |
| Business owner | All of the above, plus automation mode, permissions, templates, numbers, bookings settings |
| Group owner | All businesses, plus live sending, global settings, switching the emergency stop **off** |

## Secrets

- Meta access tokens: Supabase Vault, per number, service role only. Never logged, never in documentation.
- App secret, verify token, Anthropic and Deepgram keys: Edge Function secrets.
- The dashboard never receives any secret.

## Prompt injection and malicious customers

- Customer content is wrapped as untrusted, with a random nonce, and redacted before it reaches the model.
- Injection patterns are detected by code and flagged; flagged messages are never sent automatically.
- The model cannot change prices, bookings, stages beyond "quotation accepted", recipients or businesses: all of these are decided or checked by code and the database.
- Every outgoing message must go to the conversation's own customer from the conversation's own number (checked in code and by a database trigger).

## Business isolation

Contacts, conversations, messages, turns and drafts carry a business id that triggers check against the number. Drafts are checked for other businesses' names, phone numbers and prices. Tests confirm a Brighton customer gets Brighton's number and prices and that RLS hides other businesses' messages.

## Media and files

Media is downloaded only from Meta's CDN hosts, with size limits. Customer documents are scanned for dangerous types (executables, double extensions); blocked files are flagged. Documents we send are re-hashed before sending and must match the approved hash.

## Reliability and safety switches

Emergency stop, per-business and per-customer pause, takeover, hourly limit of automatic messages per conversation, number quality RED stops sending, unknown send outcomes never retried automatically, processing lease against double handling, de-duplication by wamid, idempotency keys on sends.

## Not yet done

- Penetration test or external security review.
- Rate limiting on `wa-api` beyond Supabase's defaults.
- Malware scanning of file contents (only type and name checks).
