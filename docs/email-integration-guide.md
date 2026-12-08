# Email integration guide

**Status:** the Gmail, Microsoft Graph and IMAP/SMTP code is written and tested: against recorded API shapes with a mocked network for Gmail and Graph, and against an in-memory fake IMAP/SMTP server for IMAP. It has **not been run against a real Google, Microsoft or A2 Hosting mailbox**, because no credentials were available. Treat the first connection of each provider as a test, and run it with sending in sandbox mode.

## Permissions requested

Read and send are granted in **separate** consent screens. An inbox can be monitored without send rights ever being granted.

| Provider | Read (monitoring) | Send (only after owner approval) |
|---|---|---|
| Gmail / Google Workspace | `https://www.googleapis.com/auth/gmail.readonly` | `https://www.googleapis.com/auth/gmail.send` |
| Microsoft 365 / Outlook | `offline_access User.Read Mail.Read` | `offline_access Mail.ReadWrite Mail.Send` |
| IMAP/SMTP (A2 Hosting, other cPanel hosts) | Mailbox password entered under "Connect (read only)" | Password entered again under "Grant send permission" |

Microsoft needs `Mail.ReadWrite` for sending because the system creates the reply as a draft, writes the exact approved text into it, then sends it. That keeps the reply in the customer's thread.

Refresh tokens and IMAP mailbox passwords are stored in Supabase Vault. The database only holds a pointer, in a table with no browser access.

An IMAP mailbox has one password for both reading and sending, so the separation is enforced by the system rather than by the provider. Sending is refused until the owner has separately granted send permission, which checks the SMTP login and records the grant in the audit log.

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

For an IMAP/SMTP mailbox, include the server details (never the password):

```sql
insert into public.email_accounts (business_id, provider, address, display_name, server)
select id, 'imap', 'info@example.co.uk', 'Example Ltd',
  '{"imapHost":"mail.example.co.uk","imapPort":993,"smtpHost":"mail.example.co.uk","smtpPort":465,"username":"info@example.co.uk"}'::jsonb
from public.businesses where slug = 'example';
```

Then the business owner signs in to the dashboard and goes to **Settings → Connected inboxes**:

- **Connect (read only)** starts the Google or Microsoft consent screen. The callback stores the token, marks the inbox connected and records `connected_at`.
- **Grant send permission** is a second consent, for the send scope. Do this only when you are ready to test sending.

Within 5 minutes the scheduler creates the push subscription and sets the starting cursor.

## IMAP/SMTP mailboxes (A2 Hosting)

Use this for mailboxes on ordinary web hosting, such as **info@croydonwaste.co.uk on A2 Hosting**. Croydon Waste's inbox row is already created by migration `20261208000002_imap_accounts.sql`, disconnected, with these settings:

| Setting | Value |
|---|---|
| Incoming (IMAP) | `mail.croydonwaste.co.uk`, port 993, SSL/TLS |
| Outgoing (SMTP) | `mail.croydonwaste.co.uk`, port 465, SSL/TLS |
| Username | `info@croydonwaste.co.uk` |
| Password | The mailbox password from cPanel → Email Accounts. Entered only in the dashboard. |

To connect it, go to **Settings → Connected inboxes → info@croydonwaste.co.uk**:

1. Check the two server names against cPanel → Email Accounts → *Connect Devices* → "Secure SSL/TLS Settings". If cPanel shows the server's own name (for example `nl1-ss108.a2hosting.com`) instead of `mail.croydonwaste.co.uk`, use that. The connection verifies the TLS certificate, so the name must match the certificate.
2. Enter the mailbox password and press **Check and connect (read only)**. The system logs in, opens the inbox read-only and records where "now" is. Nothing is stored if the login fails. Only mail arriving after this moment is processed.
3. When you are ready to test sending, enter the password again under **Grant send permission**. This checks the SMTP login. Nothing is sent.

Points to know:

- **Ports.** Supabase Edge Functions block outbound ports 25 and 587, so only **993** (IMAP) and **465** (SMTP) are accepted. Supabase's documentation does not mention 465 either way, so the first real connection is also the test of that.
- **Read-only.** Folders are opened with `EXAMINE` and messages are fetched with `BODY.PEEK`, so mail is never marked as read, moved or deleted. Your own mail app is unaffected.
- **No push.** New mail is picked up by the scheduler's poll, every 5 minutes by default.
- **Other folders.** If a mail rule files enquiries into a folder (Croydon Waste uses one called `do7`), choose it under **Choose folders to check**. Each folder is read the same read-only way. Mail already in a folder when you add it is not imported. Sent, Drafts, Trash and Junk can never be chosen, so replies are never mistaken for enquiries. If a watched folder is later deleted, the Inbox keeps being read.
- **Large mail.** Messages over 15 MB are not downloaded. The owner is told to read them in the mailbox.
- **Threading.** IMAP has no conversation id, so a conversation is identified by its first `Message-ID`, taken from `References` or `In-Reply-To`. A customer whose mail program drops those headers starts a new thread in the dashboard.
- **Sent copies.** SMTP does not keep a copy, so after each send a copy is saved in the mailbox's Sent folder (found automatically; cPanel uses `INBOX.Sent`).
- **Uncertain sends.** If the connection drops after the whole message has been handed to the SMTP server, the system cannot know whether it was delivered, and the Sent folder is no proof either way. Such a reply is **never resent automatically**. The owner sees "Resend anyway" and should check first.
- **Changing server details** requires entering the password again. The database refuses a server change made any other way, so a stored password cannot be redirected to another server. If the details change, send permission must be granted again.

### SPF record for croydonwaste.co.uk

Checked on 8 December 2026 through public DNS:

- DNS is hosted by A2 Hosting (`ns1`–`ns4.a2hosting.com`).
- Mail goes to `mail.croydonwaste.co.uk` (85.187.142.72).
- A DKIM key (`default._domainkey`) and a DMARC record (`p=none`) exist.
- There was **no SPF record on `croydonwaste.co.uk` itself**. The owner added one on 8 December 2026 through cPanel's suggested record, and public DNS confirms it: `v=spf1 +mx +a +ip4:85.187.142.72 +include:spf.a2hosting.com ~all`. It is the only SPF record on the domain and needs 4 of the 10 allowed DNS lookups.
- The `send.croydonwaste.co.uk` subdomain has its own SPF record for another sending service. It is separate and should be left as it is.

To add the SPF record, preferably in cPanel → **Email → Email Deliverability**: find `croydonwaste.co.uk`, choose **Manage**, then **Install the suggested record** for SPF. cPanel works out the correct servers.

If that page is not available, use cPanel → **Domains → Zone Editor** → `croydonwaste.co.uk` → **Manage** → **Add Record** → TXT:

| Field | Value |
|---|---|
| Name | `croydonwaste.co.uk.` |
| TTL | 14400 |
| Type | TXT |
| Record | `v=spf1 +a +mx +ip4:85.187.142.72 ~all` |

A domain must have **only one** SPF record. If you later send from another service on the main domain (not `send.`), add its `include:` to this same record rather than creating a second one.

## Website leads for another business

Several websites send their quote forms to one mailbox (for example, Guildford Rubbish Removal leads arrive in Croydon Waste's do7 folder). Each form notification carries a `Page URL:` line. When that page belongs to a different business in the system (matched against each business's identity markers, i.e. its website domains), the system:

- does **not** draft a reply in the receiving business's name;
- flags the email `other_business_lead`, sets it to "needs your input" and adds a dashboard notification "Lead for <business>";
- refuses approval of any reply to a flagged email from that mailbox, including drafts written before the rule existed.

Only the form's own `Page URL:` line is trusted; a link a customer pastes into their message is ignored. Replying as the website's business needs that business to be active with its own connected inbox that is allowed to send. Until then, deal with these leads by hand.

## How monitoring works

- **Push.** Gmail `users.watch` posts to Pub/Sub, which posts to `gmail-push`. Microsoft Graph subscriptions post to `graph-notify`, and each notification's `clientState` is an HMAC tied to the account. Renewal is automatic when less than 24 hours remain: Gmail watches last about 7 days, Graph mail subscriptions about 3 days.
- **Polling.** Every 5 minutes as a safety net (Gmail `history.list`, Graph delta query). For IMAP mailboxes this is the only route: `UID SEARCH` for UIDs above the last one seen.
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
  - IMAP/SMTP searches the Sent folder for our `Message-ID`.
  - If found, the email is marked sent. If not, the send is marked failed and can be retried. The idempotency key and our own Message-ID make a retry safe.
  - **Exception for IMAP/SMTP:** the Sent copy is saved after sending, so its absence proves nothing. An uncertain send is held for the owner, as described above.
- **SMTP errors before the end of the message** (refused login, refused recipient, connection lost before `DATA` completes) mean nothing was sent. They are reported as failures and can be retried safely.
- **An expired or revoked token** sets the inbox status to `token_expired` and shows a red banner on the dashboard.

## Checklist before first live use (per inbox)

1. Connect read only. Wait for a real test email from your own phone and check it appears, is classified and is drafted.
2. Approve the reply in **sandbox** and check that nothing arrives.
3. Grant send permission.
4. The group owner authorises live sending (Settings), sends one reply to a test address you control, and checks threading and the signature.
5. Switch back to sandbox if anything is wrong.
