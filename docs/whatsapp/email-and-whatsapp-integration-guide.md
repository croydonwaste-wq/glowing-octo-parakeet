# Email and WhatsApp integration guide

The WhatsApp agent is built into Mailroom (the email agent, Prompt K), not alongside it.

## Shared

| Shared item | Effect |
|---|---|
| Businesses, profiles, knowledge base, pricing rules | One place to maintain; both channels quote identically |
| Safety rules and fixed safety texts | Same emergency detection and wording |
| Validators (unexplained money, cross-business leaks, unsafe content, appointment commitments) | Same checks on both channels |
| Users, roles and memberships | Same sign-in, same permissions per business |
| Notifications (dashboard, Telegram, digest) | One stream; WhatsApp items are labelled |
| Audit log | One append-only log |
| AI budget and usage | One monthly cap; usage recorded per business with purpose `wa_classify` / `wa_draft` |
| Scheduler | One cron tick runs email sync and WhatsApp batches/follow-ups |
| Dashboard | One app; the WhatsApp tab sits next to the email inbox |

## Separate

WhatsApp has its own tables (`wa_*`), state machine (turns rather than emails), send engine (Meta's rules: 24-hour window, templates, opt-out) and live-sending switch. Going live on email does not make WhatsApp live, and vice versa.

## Recognising the same customer on both channels

`src/core/wa/cross-channel.ts` suggests a possible match **only** on an exact phone number (normalised to UK international format) or exact email address, within the same business — never on a name. **Status:** logic built and tested; not yet shown in the dashboard, and it never merges records automatically. Proposed next step: show "also emailed us" on the conversation, with a person confirming the link.

## Moving a customer between channels

Not automated. If a customer asks to be emailed a quotation, the owner sends it from the email side. Documents sent by WhatsApp must pass the document checks (same business, same job, issued, the customer's own number).

## Bank details

Neither channel ever sends bank details or accepts changed bank details: both flag "our bank details have changed" messages as fraud risk for a person.
