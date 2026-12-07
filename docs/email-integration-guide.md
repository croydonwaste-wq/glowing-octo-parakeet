# Email integration guide

**Status:** the Gmail and Microsoft Graph code is written and unit-tested against recorded API shapes with a mocked network. It has **not been run against a real Google or Microsoft account**, because no credentials were available. Treat the first connection of each provider as a test, and run it with sending in sandbox mode.

## Permissions requested

Read and send are granted in **separate** consent screens. An inbox can be monitored without send rights ever being granted.

| Provider | Read (monitoring) | Send (only after owner approval) |
|---|---|---|
| Gmail / Google Workspace | `https://www.googleapis.com/auth/gmail.readonly` | `https://www.googleapis.com/auth/gmail.send` |
| Microsoft 365 / Outlook | `offline_access User.Read Mail.Read` | `offline_access Mail.ReadWrite Mail.Send` |

Microsoft needs `Mail.ReadWrite` for sending because the system creates the reply as a draft, writes the exact approved text into it, then sends it. That keeps the reply in the customer's thread.

Refresh tokens are stored in Supabase Vault. The database only holds a pointer, in a table with no browser access.

## Google setup (one-off, by the administrator)

1. In Google Cloud Console, create a project and enable the **Gmail API** and **Cloud Pub/Sub API**.
2. Set up the OAuth consent screen:
   - For Google Workspace domains, use type *Internal*. No Google verification is needed.
   - For personal @gmail.com inboxes, use *External*. While the app is in "Testing", add each inbox as a test user. Note that **refresh tokens for apps in Testing expire after 7 days**. `gmail.readonly` is a *restricted* scope, so publishing an External app to production needs Google's verification and security assessment.
3. Create an OAuth client of type *Web application* with this redirect URI: `https://<PROJECT_REF>.supabase.co/functions/v1/oauth-callback`.
4. Pub/Sub:
   - Create topic `mailroom-gmail`.
   - Grant `gmail-api-push@system.gserviceaccount.com` the **Pub/Sub Publisher** role on it.
   - Create a **push** subscription to `https://<PROJECT_REF>.supabase.co/functions/v1/gmail-push?token=<GMAIL_PUSH_TOKEN>`.
5. Set these secrets: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GMAIL_PUBSUB_TOPIC=projects/<project>/topics/mailroom-gmail` and `GMAIL_PUSH_TOKEN`.

## Microsoft setup (one-off)

1. In Microsoft Entra admin centre, go to App registrations and create a new registration. Choose the account types to suit (`common` covers work and personal accounts).
2. Add the redirect URI (type Web): `https://<PROJECT_REF>.supabase.co/functions/v1/oauth-callback`.
3. Under API permissions, add the **delegated** Microsoft Graph permissions `Mail.Read`, `Mail.ReadWrite`, `Mail.Send`, `User.Read` and `offline_access`. For a work tenant, an admin may need to grant consent.
4. Create a client secret and note its expiry date. **It must be rotated before it expires.**
5. Set these secrets: `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET`, `MICROSOFT_TENANT` and `GRAPH_CLIENT_STATE_KEY`. Notifications go to `/functions/v1/graph-notify`. Graph validates that URL when the subscription is created.

## Adding an inbox

Inbox rows are created by the administrator, because no inboxes are connected automatically:

```sql
insert into public.email_accounts (business_id, provider, address, display_name)
select id, 'gmail', 'hello@guildfordrubbishremoval.co.uk', 'Guildford Rubbish Removal'
from public.businesses where slug = 'guildford-rubbish-removal';
```

Then the business owner signs in to the dashboard and goes to **Settings → Connected inboxes**:

- **Connect (read only)** starts the Google or Microsoft consent screen. The callback stores the token, marks the inbox connected and records `connected_at`.
- **Grant send permission** is a second consent, for the send scope. Do this only when you are ready to test sending.

Within 5 minutes the scheduler creates the push subscription and sets the starting cursor.

## How monitoring works

- **Push.** Gmail `users.watch` posts to Pub/Sub, which posts to `gmail-push`. Microsoft Graph subscriptions post to `graph-notify`, and each notification's `clientState` is an HMAC tied to the account. Renewal is automatic when less than 24 hours remain: Gmail watches last about 7 days, Graph mail subscriptions about 3 days.
- **Polling.** Every 5 minutes as a safety net (Gmail `history.list`, Graph delta query).
- **First connection.** Only the starting point is recorded. **Older mail is not imported.** Mail received before `connected_at` is recorded but not drafted, unless the owner switches on "Allow processing of emails received before an inbox was connected".
- **Duplicates** are ignored using a unique (account, message id) index.
- **Loop prevention.** The following are filtered:
  - auto-replies (`Auto-Submitted`, `X-Autoreply`, out-of-office subjects);
  - bulk or list mail (`List-Unsubscribe`, `Precedence: bulk`);
  - mail from our own addresses;
  - more than 8 messages from one sender per hour.

## How sending works

- The reply is built with our own `Message-ID` (domain from `MESSAGE_ID_DOMAIN`), plus `In-Reply-To` and `References` so it threads.
- **Gmail** sends the raw MIME with the `threadId`. **Graph** uses createReply, then PATCHes the exact approved content and an approval tag, then sends.
- **On a timeout**, the engine does not resend blindly. It looks for the message in Sent:
  - Gmail searches `rfc822msgid:`.
  - Graph filters by the approval tag.
  - If found, the email is marked sent. If not, the send is marked failed and can be retried. The idempotency key and our own Message-ID make a retry safe.
- **An expired or revoked token** sets the inbox status to `token_expired` and shows a red banner on the dashboard.

## Checklist before first live use (per inbox)

1. Connect read only. Wait for a real test email from your own phone and check it appears, is classified and is drafted.
2. Approve the reply in **sandbox** and check that nothing arrives.
3. Grant send permission.
4. The group owner authorises live sending (Settings), sends one reply to a test address you control, and checks threading and the signature.
5. Switch back to sandbox if anything is wrong.
