# Deployment guide (WhatsApp)

Builds on `docs/deployment-guide.md` (the email deployment). Do that first.

**Status: not deployed.** Everything below has to be done with the owner's accounts.

## 1. Database

```bash
supabase db push        # applies 20261209000001_whatsapp.sql and 20261209000002_wa_vault.sql
```

## 2. Secrets

```bash
supabase secrets set WHATSAPP_APP_SECRET=… WHATSAPP_VERIFY_TOKEN=… META_GRAPH_VERSION=v26.0
# optional
supabase secrets set WA_DRAFT_MODEL=claude-sonnet-5-5 DEEPGRAM_API_KEY=…
```
`ANTHROPIC_API_KEY`, `CRON_SECRET`, `TELEGRAM_*`, `DASHBOARD_URL` are shared with email.

## 3. Edge Functions

```bash
node scripts/sync-functions.mjs
deno check supabase/functions/whatsapp-webhook/index.ts supabase/functions/wa-api/index.ts supabase/functions/scheduler/index.ts
supabase functions deploy whatsapp-webhook --no-verify-jwt
supabase functions deploy wa-api
supabase functions deploy scheduler --no-verify-jwt
```
`deno check` was **not** run in development (Deno unavailable); run it before deploying.

The scheduler already runs every 5 minutes for email; it now also processes WhatsApp batches and follow-ups when `WHATSAPP_APP_SECRET` is set.

## 4. Connect numbers

Follow `whatsapp-business-integration-guide.md`: store each token with `store_wa_token`, insert the `wa_numbers` row, configure the webhook in Meta, authorise reading and sending in the dashboard.

## 5. Dashboard

Rebuild and redeploy the static dashboard (`npm run build`). The WhatsApp tab appears for all signed-in users; they see only their businesses.

## 6. Verify in sandbox

1. Webhook handshake succeeds in Meta's dashboard.
2. Send a message from a test phone → it appears in WhatsApp → Needs you within ~15 seconds, with a draft.
3. Approve → shows "sandbox (not delivered)". Nothing arrives on the phone.
4. Send "STOP" → contact shows opted out.
5. Send "speak to a person" → takeover + alert.
6. Reply from the WhatsApp Business app (coexistence) → conversation shows "Handled by a person".
7. Press Emergency stop → new messages held.

## 7. Go live

Group owner: WhatsApp → Automation settings → type the live phrase. Send one approved reply to your own test phone and confirm delivered/read statuses come back. Keep every business in mode 1 until you have reviewed a few weeks of drafts.

## Rollback

Emergency stop (instant), or `update wa_settings set sending_mode='sandbox'` as the service role, or remove the webhook subscription in Meta.
