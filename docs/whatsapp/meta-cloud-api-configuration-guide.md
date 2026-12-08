# Meta Cloud API configuration guide

Technical settings for the administrator. No secret values appear in this document.

## Versions and endpoints used

- Graph API **v26.0** by default (`META_GRAPH_VERSION` overrides it).
- `POST /{phone-number-id}/messages` — text, template and document messages, with `context.message_id` for replies.
- `POST /{phone-number-id}/media` — upload a document before sending.
- `GET /{media-id}` then the returned CDN URL — download customer photos, voice notes and documents. Only Meta CDN hosts are fetched, with a size limit.
- `GET /{waba-id}/message_templates` (paginated) — template status and category.
- `GET /{phone-number-id}?fields=quality_rating,messaging_limit_tier,verified_name,…` — number health.

## Secrets (Supabase Edge Function secrets)

| Name | Purpose |
|---|---|
| `WHATSAPP_APP_SECRET` | Verifies `X-Hub-Signature-256` on every webhook POST. Without it the webhook refuses everything (503). |
| `WHATSAPP_VERIFY_TOKEN` | Your own random string, also entered in Meta's webhook settings for the GET handshake. |
| `META_GRAPH_VERSION` | Optional, default `v26.0`. |
| `ANTHROPIC_API_KEY`, `CLASSIFY_MODEL`, `WA_DRAFT_MODEL` | Claude. Without a key the clearly-labelled offline demo AI is used. Defaults: Haiku 5.5 classifies, Sonnet 5.5 drafts. |
| `DEEPGRAM_API_KEY` | Optional voice-note transcription (EU endpoint). Also needs the setting switched on. |
| `CRON_SECRET` | Shared with pg_cron for the scheduler. |

Per-number access tokens are stored in **Supabase Vault** (`store_wa_token`, `get_wa_token`, `delete_wa_token`), callable only by the service role.

## Webhook behaviour

- GET handshake: answers `hub.challenge` only if `hub.verify_token` matches.
- POST: body read raw, HMAC-SHA256 with the app secret, timing-safe comparison. Wrong or missing signature → 403, nothing parsed.
- Messages are stored before the 200 is returned. The quiet-period wait and AI work run after the response (`EdgeRuntime.waitUntil`). If that background work is cut short, the scheduler picks the batch up within 5 minutes.
- A 500 makes Meta retry. Retries are harmless: messages are unique per (number, wamid).
- Out-of-order deliveries are sorted by the customer's timestamp.
- Status updates never move backwards (read is not overwritten by a late delivered); a late "failed" never overrides a delivery.
- Template status and category updates are applied only to the matching template; a category change never marks a template approved.
- A quality FLAG or DOWNGRADE marks the number RED, which stops all sending from it, and alerts the owner.

## Error codes handled

| Code | Meaning | What we do |
|---|---|---|
| 131047 | Outside the 24-hour window | Refused; owner told to use an approved template |
| 130429, 131056, 80007, HTTP 429 | Rate limits | Marked failed, retryable by a person |
| 190, HTTP 401 | Token invalid | Number marked `token_expired`, owner alerted |
| 132xxx, 131026, 131051, 131053, 368, 131031 | Template or recipient problems, account restrictions | Marked failed, not retried automatically |
| Timeouts / network | Unknown whether Meta accepted it | Marked **unknown**, never resent automatically |

"Sent" in the dashboard means Meta **accepted** the message. "Delivered" and "read" appear only when Meta's status webhook says so.

## Edge Function config (`supabase/config.toml`)

`whatsapp-webhook` has `verify_jwt = false` (Meta cannot send a Supabase JWT; the HMAC signature authenticates it). `wa-api` has `verify_jwt = true`.

## Deployment checks that could not be done here

Deno type-checking of the Edge Functions, a real handshake with Meta, a real send, media download and template sync all need the deployed functions and real credentials.
