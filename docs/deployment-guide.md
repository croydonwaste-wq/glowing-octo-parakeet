# Deployment guide

This guide takes the system from this repository to a working deployment **in sandbox mode**. Going live is a separate, deliberate step at the end.

**Nothing in this guide has been run against a real Supabase project yet.** No credentials were available while building. The steps use standard Supabase CLI commands. Expect to fix small issues on the first run, and do it with sandbox mode on.

## What you need

| Item | Used for | Who provides it |
|---|---|---|
| Supabase project (new, dedicated) | Database, auth, Edge Functions, Vault, cron | You. Create it at supabase.com. |
| Supabase CLI | Applying migrations and deploying functions | Installed on the administrator's computer |
| Anthropic API key | Real AI analysis and drafting. Without it, the system runs with the offline stand-in, which is **not** suitable for customers. | console.anthropic.com, under your account |
| Google Cloud project + OAuth client + Pub/Sub topic | Gmail / Google Workspace inboxes | See [email-integration-guide.md](email-integration-guide.md) |
| Microsoft Entra app registration | Microsoft 365 / Outlook inboxes | See [email-integration-guide.md](email-integration-guide.md) |
| Static hosting for the dashboard | The PWA (any static host: Supabase Storage, Netlify, Vercel, Cloudflare Pages) | You |
| Telegram bot + chat id (optional) | Instant alerts | @BotFather in Telegram |
| A domain you control for Message-IDs | Threading and send reconciliation | You (for example a subdomain of one of your sites) |

> **Deployed 8 December 2026** to Supabase project `kllgschedhqfmjtgjwcw` (eu-west-1) through the Management API: all migrations (including Vault), the 5 Edge Functions, the generated secrets, the 5-minute scheduler, and Auth settings (sign-ups off, 12-character passwords, two-factor available). The steps below are kept for reference and for a fresh project.
>
> Two things learned during that deployment:
> - **Newer Supabase projects do not grant table access to the API roles by default.** Migration `20261208000003_explicit_grants.sql` grants exactly what is needed, and the test suite now runs with the same strict defaults.
> - **Edge Functions need the shared import map**, set per function in `supabase/config.toml` (`import_map = "./functions/deno.json"`), or bundling fails on `@supabase/supabase-js`.

## 1. Database

```bash
supabase link --project-ref <PROJECT_REF>
supabase db push            # applies supabase/migrations/*
```

In the Supabase dashboard:
1. Under **Database → Extensions**, enable `pg_cron`, `pg_net` and `supabase_vault` (Vault is normally already enabled).
2. Under **Authentication → Providers → Email**, keep email enabled and **disable sign-ups**.
3. Under **Authentication → URL Configuration**, set the Site URL to your dashboard URL.

## 2. Users

Invite yourself under **Authentication → Users → Invite**. Then, in the SQL editor, make yourself group owner:

```sql
insert into public.business_members (user_id, business_id, role)
select id, null, 'owner' from auth.users where email = '<your sign-in email>';
```

Add other people per business with `role` set to `approver` or `viewer`, and `business_id` set from `select id from public.businesses where slug = '…'`.

## 3. Edge Functions

Generate the random values (each at least 32 characters, for example `openssl rand -hex 32`). Then:

```bash
node scripts/sync-functions.mjs     # copies src/{core,ai,providers,server} into the functions bundle
supabase secrets set \
  ANTHROPIC_API_KEY=... \
  OAUTH_STATE_SECRET=... CRON_SECRET=... GMAIL_PUSH_TOKEN=... GRAPH_CLIENT_STATE_KEY=... \
  GOOGLE_CLIENT_ID=... GOOGLE_CLIENT_SECRET=... GMAIL_PUBSUB_TOPIC=projects/<gcp>/topics/mailroom-gmail \
  MICROSOFT_CLIENT_ID=... MICROSOFT_CLIENT_SECRET=... MICROSOFT_TENANT=common \
  DASHBOARD_URL=https://<dashboard> DASHBOARD_ORIGIN=https://<dashboard> \
  MESSAGE_ID_DOMAIN=<domain you control> \
  TELEGRAM_BOT_TOKEN=... TELEGRAM_CHAT_ID=...
supabase functions deploy gmail-push graph-notify scheduler oauth-callback api
```

`supabase/config.toml` disables JWT checks for the four endpoints that authenticate themselves: the two webhooks, the scheduler and the OAuth callback. Merge it into your project config. The full list of secrets, with comments, is in `.env.example`.

## 4. Scheduler

1. In the SQL editor, store the cron secret in Vault: `select vault.create_secret('<CRON_SECRET>', 'mailroom_cron_secret');`
2. Run `supabase/sql/schedule-scheduler.sql`, with `<PROJECT_REF>` replaced.

Every 5 minutes the scheduler renews push subscriptions, polls inboxes, processes the queue, wakes snoozed emails and drafts due follow-ups.

## 5. Dashboard

```bash
cp .env.example .env.local      # set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY (public values only)
npm ci
npm run build                   # output in dist/
```

Upload `dist/` to your static host. Serve it over HTTPS, as required for PWA install. Without `VITE_SUPABASE_*` the build runs as the self-contained sandbox demo.

## 6. Configure businesses and inboxes

1. Sign in. Under **Businesses**, complete the profile, pricing and knowledge for **one** business first, then activate it.
2. Add its inbox row (SQL in [email-integration-guide.md](email-integration-guide.md#adding-an-inbox)). Then use **Settings → Connect (read only)**.
3. Send test emails from your own phone and review the drafts. Keep sandbox mode on.

## 7. Going live (only after review)

1. Grant send permission for the inbox (**Settings → Grant send permission**).
2. As group owner, type the authorisation phrase under **Settings → Sending mode**.
3. Send one approved reply to an address you control and check it.
4. To stop, use **Switch back to sandbox** (instant), **Pause AI**, or deactivate the business.

## Updating

Pull changes, then:
- run `npm test`;
- run `supabase db push` for new migrations;
- run `node scripts/sync-functions.mjs && supabase functions deploy …`;
- rebuild the dashboard.

## Monitoring

- **Dashboard banners**: disconnected inbox, AI paused, live mode.
- **Settings → Connected inboxes**: last checked and push expiry.
- **Supabase → Edge Functions → Logs**: the scheduler's JSON report on each run.
- **Audit log page.**
