# WhatsApp Business integration guide

How a business's WhatsApp number gets connected, and what is (and is not) done for you.

## Rules we follow

- Official Meta Cloud API only. No WhatsApp Web automation, no personal accounts, no unofficial libraries.
- Nothing is disconnected, migrated, deregistered or modified on an existing WhatsApp account without the owner's explicit approval.
- No access to past conversations is assumed. The Cloud API only delivers messages that arrive **after** the number is connected (and, with coexistence, Meta may offer limited history sync at onboarding — we have not built or tested history import).

## Choosing how to connect each number

| Option | What happens | Our recommendation |
|---|---|---|
| **Coexistence** (WhatsApp Business app + Cloud API on the same number) | You keep using the WhatsApp Business app on your phone. The API receives the same messages. Replies you type in the app reach us as "echoes", and the AI immediately stops replying in that conversation. | Recommended for numbers you already use in the app. Check Meta's current eligibility rules for your number and country first. |
| **New dedicated number on the Cloud API** | The number is used only through the API and the dashboard. | Good for new lines or high volume. |
| **Migrating an existing number off the app** | The app stops working on that number. | Only with your explicit approval. Not done by this system. |

## Steps (owner or administrator)

1. **Meta Business portfolio**: verified business (Meta Business Verification may be needed for higher messaging limits and display-name approval).
2. **Meta developer app** (type Business) with the WhatsApp product added.
3. **Connect the number** through Meta's Embedded Signup or WhatsApp Manager. For an app number, choose the coexistence option where offered. *Embedded Signup inside our dashboard is proposed, not built*; for now this step is done in Meta's own tools.
4. **System user + permanent access token** with `whatsapp_business_messaging` and `whatsapp_business_management`. Store it in Supabase Vault with `select store_wa_token('<number uuid>', '<token>');` run as the service role. The token never goes in environment variables, code or documentation.
5. **Add the number to Mailroom**: insert a row in `wa_numbers` (business, phone_number_id, waba_id, display phone, coexistence true/false). It starts unauthorised.
6. **Webhook**: in the Meta app, set the callback URL to `https://<project>.supabase.co/functions/v1/whatsapp-webhook`, the verify token to the value of `WHATSAPP_VERIFY_TOKEN`, and subscribe the WABA to: `messages`, `smb_message_echoes` (coexistence), `message_template_status_update`, `template_category_update`, `phone_number_quality_update`.
7. **Authorise in the dashboard** (WhatsApp → Automation settings → Numbers): *Authorise reading*, then separately *Allow sending*.
8. **Templates**: submit the templates from `message-template-register.csv` in WhatsApp Manager, then press *Refresh from Meta*. Only Meta's answer marks a template approved.
9. **Test in sandbox**: send yourself messages from another phone and check the drafts. Nothing reaches the customer in sandbox.
10. **Go live**: the group owner types the live-sending phrase. Every business is still in mode 1 until its owner changes it.

## Disconnecting

`select delete_wa_token('<number uuid>');` deletes the token from Vault and marks the number disconnected and unauthorised in Mailroom. It does not change anything on Meta's side; remove the webhook subscription or the number in WhatsApp Manager if you want that too.

## What needs you (blockers)

- Meta Business account access, verification and the phone numbers — only the owner can provide these.
- Each number's eligibility for coexistence (Meta decides).
- Template approvals (Meta decides, typically after review).
- Payment method on the WABA for paid messages.
